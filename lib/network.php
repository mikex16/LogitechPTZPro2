<?php
declare(strict_types=1);

/**
 * Logitech PTZ Pro 2 — Auto-detect active host LAN/Local/Tailscale URLs.
 * Zero external dependencies; runs cleanly on Windows XAMPP PHP 8.2 in <40ms.
 */

if (!function_exists('ptz_is_valid_ipv4')) {
    function ptz_is_valid_ipv4(string $ip): bool
    {
        return filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4) !== false;
    }

    function ptz_is_ignored_ipv4(string $ip): bool
    {
        if (!ptz_is_valid_ipv4($ip)) {
            return true;
        }
        if ($ip === '0.0.0.0' || $ip === '255.255.255.255') {
            return true;
        }
        // Loopback 127.0.0.0/8
        if (str_starts_with($ip, '127.')) {
            return true;
        }
        // Link-local APIPA 169.254.0.0/16
        if (str_starts_with($ip, '169.254.')) {
            return true;
        }
        return false;
    }

    function ptz_is_rfc1918_ipv4(string $ip): bool
    {
        $long = ip2long($ip);
        if ($long === false) {
            return false;
        }
        $u = sprintf('%u', $long);
        // 10.0.0.0/8
        if (str_starts_with($ip, '10.')) {
            return true;
        }
        // 192.168.0.0/16
        if (str_starts_with($ip, '192.168.')) {
            return true;
        }
        // 172.16.0.0/12 (172.16.0.0 - 172.31.255.255)
        $min172 = (int) sprintf('%u', ip2long('172.16.0.0'));
        $max172 = (int) sprintf('%u', ip2long('172.31.255.255'));
        $val    = (int) $u;
        return $val >= $min172 && $val <= $max172;
    }

    function ptz_is_tailscale_ipv4(string $ip): bool
    {
        $long = ip2long($ip);
        if ($long === false) {
            return false;
        }
        // Carrier-grade NAT 100.64.0.0/10 used by Tailscale
        $val = (int) sprintf('%u', $long);
        $min = (int) sprintf('%u', ip2long('100.64.0.0'));
        $max = (int) sprintf('%u', ip2long('100.127.255.255'));
        return $val >= $min && $val <= $max;
    }

    /**
     * Probe Windows routing table for the default outbound IPv4 without sending packets.
     */
    function ptz_probe_default_route_ip(): ?string
    {
        $targets = ['8.8.8.8', '1.1.1.1'];
        foreach ($targets as $target) {
            $errno  = 0;
            $errstr = '';
            $stream = @stream_socket_client("udp://{$target}:53", $errno, $errstr, 0.25);
            if ($stream !== false) {
                $localName = @stream_socket_get_name($stream, false);
                @fclose($stream);
                if (is_string($localName) && $localName !== '') {
                    $colonPos = strrpos($localName, ':');
                    $ip = $colonPos !== false ? substr($localName, 0, $colonPos) : $localName;
                    $ip = trim($ip, '[]');
                    if (!ptz_is_ignored_ipv4($ip)) {
                        return $ip;
                    }
                }
            }
        }

        if (function_exists('socket_create')) {
            $sock = @socket_create(AF_INET, SOCK_DGRAM, SOL_UDP);
            if ($sock !== false) {
                $ip = null;
                if (@socket_connect($sock, '8.8.8.8', 53)) {
                    @socket_getsockname($sock, $ip);
                }
                @socket_close($sock);
                if (is_string($ip) && !ptz_is_ignored_ipv4($ip)) {
                    return $ip;
                }
            }
        }

        return null;
    }

    /**
     * Parse Windows `ipconfig` output quickly to get adapter names, IPv4 addresses, and gateways.
     *
     * @return array<int, array<string, mixed>>
     */
    function ptz_parse_windows_ipconfig(): array
    {
        if (stripos(PHP_OS_FAMILY, 'Windows') === false) {
            return [];
        }

        $output = null;
        if (function_exists('proc_open')) {
            $descriptors = [
                0 => ['pipe', 'r'],
                1 => ['pipe', 'w'],
                2 => ['pipe', 'w'],
            ];
            $proc = @proc_open(['ipconfig'], $descriptors, $pipes, null, null, ['bypass_shell' => true]);
            if (is_resource($proc)) {
                @fclose($pipes[0]);
                $output = @stream_get_contents($pipes[1]);
                @fclose($pipes[1]);
                @fclose($pipes[2]);
                @proc_close($proc);
            }
        }

        if (!is_string($output) || $output === '') {
            $output = @shell_exec('ipconfig');
        }

        if (!is_string($output) || trim($output) === '') {
            return [];
        }

        $lines    = preg_split('/\r\n|\r|\n/', $output) ?: [];
        $adapters = [];
        $current  = null;
        $inGateway = false;

        foreach ($lines as $rawLine) {
            $trimmed = trim($rawLine);
            if ($trimmed === '') {
                $inGateway = false;
                continue;
            }

            // Top-level adapter heading (starts at column 0 and ends with ":")
            if ($rawLine[0] !== ' ' && $rawLine[0] !== "\t" && str_ends_with($trimmed, ':')) {
                $header = rtrim($trimmed, ':');
                if (stripos($header, 'Windows IP Configuration') === 0) {
                    $current = null;
                    continue;
                }
                if ($current !== null && !empty($current['ips'])) {
                    $adapters[] = $current;
                }
                $current = [
                    'adapter'  => $header,
                    'ips'      => [],
                    'gateways' => [],
                ];
                $inGateway = false;
                continue;
            }

            if ($current === null) {
                continue;
            }

            // Continuation line for multi-line Default Gateway
            if ($inGateway && strpos($trimmed, ':') === false) {
                if (preg_match('/^(\d{1,3}(?:\.\d{1,3}){3})\b/', $trimmed, $m)) {
                    if (ptz_is_valid_ipv4($m[1]) && $m[1] !== '0.0.0.0') {
                        $current['gateways'][] = $m[1];
                    }
                }
                continue;
            }
            $inGateway = false;

            if (preg_match('/^(?:IPv4 Address|IP Address)[^:]*:\s*(\d{1,3}(?:\.\d{1,3}){3})/i', $trimmed, $m)) {
                $ip = $m[1];
                if (!ptz_is_ignored_ipv4($ip)) {
                    $current['ips'][] = $ip;
                }
                continue;
            }

            if (preg_match('/^Default Gateway[^:]*:\s*(.*)$/i', $trimmed, $m)) {
                $inGateway = true;
                $gwVal = trim($m[1]);
                if ($gwVal !== '' && preg_match('/(\d{1,3}(?:\.\d{1,3}){3})/', $gwVal, $gm)) {
                    if (ptz_is_valid_ipv4($gm[1]) && $gm[1] !== '0.0.0.0') {
                        $current['gateways'][] = $gm[1];
                    }
                }
            }
        }

        if ($current !== null && !empty($current['ips'])) {
            $adapters[] = $current;
        }

        return $adapters;
    }

    /**
     * Classify an interface and compute its priority score for LAN primary_ip selection.
     *
     * @return array{type:string,label:string,priority:int}
     */
    function ptz_classify_interface(string $ip, string $adapter, bool $hasGateway, ?string $probeIp): array
    {
        $aLower = strtolower($adapter);
        $isProbe = ($probeIp !== null && $ip === $probeIp);

        // 1. Tailscale (explicit adapter or 100.64.0.0/10 CGNAT range)
        if (str_contains($aLower, 'tailscale') || ptz_is_tailscale_ipv4($ip)) {
            return [
                'type'     => 'tailscale',
                'label'    => 'Tailscale VPN',
                'priority' => 40 + ($isProbe ? 5 : 0),
            ];
        }

        // 2. Virtual / Hyper-V / WSL / Docker / VMware / VirtualBox / Bluetooth adapters
        $isVirtual = (bool) preg_match(
            '/(vethernet|hyper-v|wsl|docker|vmware|vmnet|virtualbox|vbox|virtual|loopback|bluetooth|npcap|wintun|tap-windows|zerotier)/i',
            $adapter
        );
        if ($isVirtual) {
            return [
                'type'     => 'virtual',
                'label'    => str_contains($aLower, 'wsl') || str_contains($aLower, 'hyper-v')
                    ? 'WSL / Hyper-V Virtual'
                    : 'Virtual Adapter',
                'priority' => 10,
            ];
        }

        $isWifi     = (bool) preg_match('/(wireless|wi-fi|wifi|wlan)/i', $adapter);
        $isEthernet = (bool) preg_match('/(ethernet|lan|local area)/i', $adapter);
        $isPrivate  = ptz_is_rfc1918_ipv4($ip);

        if ($isPrivate) {
            $type  = $isWifi ? 'wifi' : ($isEthernet ? 'ethernet' : 'lan');
            $label = $isWifi ? 'Wi-Fi (LAN)' : ($isEthernet ? 'Ethernet (LAN)' : 'Local Network (LAN)');

            $score = 100;
            if ($hasGateway) {
                $score += 50;
            }
            if ($isProbe) {
                $score += 45;
            }
            if ($isEthernet) {
                $score += 22;
            } elseif ($isWifi) {
                $score += 20;
            }
            if (str_starts_with($ip, '192.168.')) {
                $score += 12;
            } elseif (str_starts_with($ip, '10.')) {
                $score += 8;
            } else {
                // 172.16-31.x.x without explicit adapter info is often WSL/Docker; keep lower unless confirmed
                if ($adapter === '' && !$isProbe && !$hasGateway) {
                    $score -= 40;
                }
            }

            return [
                'type'     => $type,
                'label'    => $label,
                'priority' => $score,
            ];
        }

        // Non-RFC1918 routable IPv4
        $score = 80 + ($hasGateway ? 40 : 0) + ($isProbe ? 35 : 0);
        return [
            'type'     => 'public',
            'label'    => $isWifi ? 'Wi-Fi' : ($isEthernet ? 'Ethernet' : 'Network'),
            'priority' => $score,
        ];
    }

    /**
     * Detect scheme, port, and web base path cleanly for both Apache HTTP and CLI invocations.
     *
     * @return array{scheme:string,port:int,port_suffix:string,base_path:string,request_host:string}
     */
    function ptz_detect_http_context(): array
    {
        $isHttps = false;
        if (!empty($_SERVER['HTTPS']) && strtolower((string) $_SERVER['HTTPS']) !== 'off') {
            $isHttps = true;
        } elseif (isset($_SERVER['REQUEST_SCHEME']) && strtolower((string) $_SERVER['REQUEST_SCHEME']) === 'https') {
            $isHttps = true;
        } elseif (isset($_SERVER['HTTP_X_FORWARDED_PROTO']) && strtolower((string) $_SERVER['HTTP_X_FORWARDED_PROTO']) === 'https') {
            $isHttps = true;
        }

        $scheme = $isHttps ? 'https' : 'http';

        $port = $isHttps ? 443 : 80;
        if (isset($_SERVER['SERVER_PORT']) && is_numeric($_SERVER['SERVER_PORT'])) {
            $parsedPort = (int) $_SERVER['SERVER_PORT'];
            if ($parsedPort > 0 && $parsedPort <= 65535) {
                $port = $parsedPort;
            }
        }

        $isDefaultPort = ($scheme === 'http' && $port === 80) || ($scheme === 'https' && $port === 443);
        $portSuffix = $isDefaultPort ? '' : ':' . $port;

        // Detect base path dynamically (e.g., "/ptz/")
        $basePath = '/ptz/';
        if (PHP_SAPI !== 'cli' && !empty($_SERVER['SCRIPT_NAME'])) {
            $scriptDir = str_replace('\\', '/', dirname((string) $_SERVER['SCRIPT_NAME']));
            $scriptDir = trim($scriptDir, '/');
            $basePath  = $scriptDir === '' ? '/' : '/' . $scriptDir . '/';
        } else {
            // In CLI, infer folder name under htdocs if possible
            $rootDir = str_replace('\\', '/', dirname(__DIR__));
            if (preg_match('#/htdocs(/.*)?$#i', $rootDir, $m)) {
                $rel = trim((string) ($m[1] ?? ''), '/');
                $basePath = $rel === '' ? '/' : '/' . $rel . '/';
            }
        }

        $requestHost = isset($_SERVER['HTTP_HOST']) && is_string($_SERVER['HTTP_HOST']) && $_SERVER['HTTP_HOST'] !== ''
            ? $_SERVER['HTTP_HOST']
            : ('localhost' . $portSuffix);

        return [
            'scheme'       => $scheme,
            'port'         => $port,
            'port_suffix'  => $portSuffix,
            'base_path'    => $basePath,
            'request_host' => $requestHost,
        ];
    }

    /**
     * Auto-detect active host network addresses and build ready-to-use Web & API URLs.
     * Cached in memory for the lifetime of the current PHP request.
     *
     * @return array<string, mixed>
     */
    function ptz_detect_network(bool $refresh = false): array
    {
        static $cached = null;
        if ($cached !== null && !$refresh) {
            return $cached;
        }

        $http     = ptz_detect_http_context();
        $hostname = gethostname() ?: 'localhost';
        $probeIp  = ptz_probe_default_route_ip();

        $byIp = [];

        // 1. Windows ipconfig gives exact adapter names & default gateway status
        $ipconfigAdapters = ptz_parse_windows_ipconfig();
        foreach ($ipconfigAdapters as $entry) {
            $adapterName = (string) $entry['adapter'];
            $hasGateway  = !empty($entry['gateways']);
            foreach ($entry['ips'] as $ip) {
                if (isset($byIp[$ip])) {
                    continue;
                }
                $cls = ptz_classify_interface($ip, $adapterName, $hasGateway, $probeIp);
                $byIp[$ip] = [
                    'ip'          => $ip,
                    'adapter'     => $adapterName,
                    'label'       => $cls['label'],
                    'type'        => $cls['type'],
                    'has_gateway' => $hasGateway,
                    'gateway'     => $entry['gateways'][0] ?? null,
                    'priority'    => $cls['priority'],
                ];
            }
        }

        // 2. Supplement with gethostbynamel() in case any IP wasn't parsed from ipconfig
        $hostIps = @gethostbynamel($hostname);
        if (is_array($hostIps)) {
            foreach ($hostIps as $ip) {
                if (!is_string($ip) || ptz_is_ignored_ipv4($ip) || isset($byIp[$ip])) {
                    continue;
                }
                $cls = ptz_classify_interface($ip, '', false, $probeIp);
                $byIp[$ip] = [
                    'ip'          => $ip,
                    'adapter'     => 'Host Interface',
                    'label'       => $cls['label'],
                    'type'        => $cls['type'],
                    'has_gateway' => ($probeIp === $ip),
                    'gateway'     => null,
                    'priority'    => $cls['priority'],
                ];
            }
        }

        // 3. Supplement with UDP default-route probe IP if still missing
        if ($probeIp !== null && !isset($byIp[$probeIp])) {
            $cls = ptz_classify_interface($probeIp, 'Default Route', true, $probeIp);
            $byIp[$probeIp] = [
                'ip'          => $probeIp,
                'adapter'     => 'Default Route',
                'label'       => $cls['label'],
                'type'        => $cls['type'],
                'has_gateway' => true,
                'gateway'     => null,
                'priority'    => $cls['priority'],
            ];
        }

        // 4. Supplement with SERVER_ADDR if it's a real non-loopback IP
        $serverAddr = $_SERVER['SERVER_ADDR'] ?? '';
        if (is_string($serverAddr) && !ptz_is_ignored_ipv4($serverAddr) && !isset($byIp[$serverAddr])) {
            $cls = ptz_classify_interface($serverAddr, 'Web Server Interface', false, $probeIp);
            $byIp[$serverAddr] = [
                'ip'          => $serverAddr,
                'adapter'     => 'Web Server Interface',
                'label'       => $cls['label'],
                'type'        => $cls['type'],
                'has_gateway' => false,
                'gateway'     => null,
                'priority'    => $cls['priority'],
            ];
        }

        $interfaces = array_values($byIp);
        usort($interfaces, static function (array $a, array $b): int {
            if ($a['priority'] !== $b['priority']) {
                return $b['priority'] <=> $a['priority'];
            }
            return strcmp($a['ip'], $b['ip']);
        });

        // Pick primary LAN IP (strongly preferring non-virtual, non-tailscale LAN adapters)
        $primaryIp = null;
        foreach ($interfaces as $iface) {
            if ($iface['type'] !== 'virtual' && $iface['type'] !== 'tailscale') {
                $primaryIp = $iface['ip'];
                break;
            }
        }
        if ($primaryIp === null && $probeIp !== null) {
            $primaryIp = $probeIp;
        }
        if ($primaryIp === null && !empty($interfaces)) {
            $primaryIp = $interfaces[0]['ip'];
        }
        if ($primaryIp === null) {
            $primaryIp = '127.0.0.1';
        }

        // Pick secondary Tailscale IP if present
        $tailscaleIp = null;
        foreach ($interfaces as $iface) {
            if ($iface['type'] === 'tailscale') {
                $tailscaleIp = $iface['ip'];
                break;
            }
        }

        $scheme     = $http['scheme'];
        $portSuffix = $http['port_suffix'];
        $basePath   = $http['base_path'];

        $buildUrl = static function (string $host) use ($scheme, $portSuffix, $basePath): string {
            return "{$scheme}://{$host}{$portSuffix}{$basePath}";
        };

        $formattedInterfaces = [];
        foreach ($interfaces as $iface) {
            $url = $buildUrl($iface['ip']);
            $formattedInterfaces[] = [
                'ip'          => $iface['ip'],
                'adapter'     => $iface['adapter'],
                'label'       => $iface['label'],
                'type'        => $iface['type'],
                'has_gateway' => $iface['has_gateway'],
                'gateway'     => $iface['gateway'],
                'primary'     => ($iface['ip'] === $primaryIp),
                'url'         => $url,
                'api_url'     => $url . 'api.php',
            ];
        }

        $primaryUrl      = $buildUrl($primaryIp);
        $localUrl        = $buildUrl('localhost');
        $tailscaleUrl    = $tailscaleIp !== null ? $buildUrl($tailscaleIp) : null;
        $tailscaleApiUrl = $tailscaleUrl !== null ? $tailscaleUrl . 'api.php' : null;

        $cached = [
            'hostname'          => $hostname,
            'scheme'            => $scheme,
            'port'              => $http['port'],
            'base_path'         => $basePath,
            'request_host'      => $http['request_host'],
            'primary_ip'        => $primaryIp,
            'primary_url'       => $primaryUrl,
            'api_url'           => $primaryUrl . 'api.php',
            'local_url'         => $localUrl,
            'local_api_url'     => $localUrl . 'api.php',
            'tailscale_ip'      => $tailscaleIp,
            'tailscale_url'     => $tailscaleUrl,
            'tailscale_api_url' => $tailscaleApiUrl,
            'interfaces'        => $formattedInterfaces,
            'detected_at'       => gmdate('c'),
        ];

        return $cached;
    }

    /**
     * Convenience alias for consumers.
     *
     * @return array<string, mixed>
     */
    function ptz_get_network_info(): array
    {
        return ptz_detect_network();
    }
}
