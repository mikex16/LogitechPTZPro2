<?php
declare(strict_types=1);

/**
 * Logitech PTZ Pro 2 — Safe PHP wrapper for bin/ptz-cli.exe.
 * Uses proc_open() with argument arrays (bypass_shell=true) and strict parameter validation.
 */

if (!defined('PTZ_ALLOWED_PROPS')) {
    define('PTZ_ALLOWED_PROPS', [
        'zoom',
        'exposure',
        'focus',
        'low_light',
        'brightness',
        'contrast',
        'saturation',
        'sharpness',
        'white_balance',
        'backlight_comp',
        'gain',
    ]);

    define('PTZ_IMAGE_SNAPSHOT_PROPS', [
        'exposure',
        'focus',
        'low_light',
        'brightness',
        'contrast',
        'saturation',
        'sharpness',
        'white_balance',
        'backlight_comp',
        'gain',
    ]);
}

if (!function_exists('ptz_camera_cli_path')) {

    function ptz_camera_cli_path(): string
    {
        return dirname(__DIR__) . DIRECTORY_SEPARATOR . 'bin' . DIRECTORY_SEPARATOR . 'ptz-cli.exe';
    }

    function ptz_camera_normalize_prop_name(string $name): ?string
    {
        $clean = strtolower(trim($name));
        $aliases = [
            'wb'            => 'white_balance',
            'whitebalance'  => 'white_balance',
            'white-balance' => 'white_balance',
            'backlight'     => 'backlight_comp',
            'blc'           => 'backlight_comp',
            'lowlight'      => 'low_light',
            'low-light'     => 'low_light',
        ];
        if (isset($aliases[$clean])) {
            $clean = $aliases[$clean];
        }
        return in_array($clean, PTZ_ALLOWED_PROPS, true) ? $clean : null;
    }

    /**
     * Execute bin/ptz-cli.exe with strictly validated string arguments (zero shell interpolation).
     *
     * @param array<int, string> $args
     * @return array<string, mixed>
     */
    function ptz_camera_exec(array $args): array
    {
        $t0  = hrtime(true);
        $exe = ptz_camera_cli_path();

        if (!is_file($exe)) {
            return [
                'ok'        => false,
                'connected' => false,
                'error'     => 'ptz-cli.exe not found in bin/. Ensure hardware CLI is compiled.',
                'code'      => 'CLI_MISSING',
                'ms'        => 0,
            ];
        }

        $cmd = array_merge([$exe], array_map('strval', $args));

        $descriptors = [
            0 => ['pipe', 'r'],
            1 => ['pipe', 'w'],
            2 => ['pipe', 'w'],
        ];

        $proc = @proc_open($cmd, $descriptors, $pipes, dirname($exe), null, ['bypass_shell' => true]);
        if (!is_resource($proc)) {
            $ms = (int) round((hrtime(true) - $t0) / 1e6);
            return [
                'ok'        => false,
                'connected' => false,
                'error'     => 'Failed to launch ptz-cli.exe process.',
                'code'      => 'CLI_LAUNCH_FAILED',
                'ms'        => $ms,
            ];
        }

        @fclose($pipes[0]);
        $stdout = (string) @stream_get_contents($pipes[1]);
        $stderr = (string) @stream_get_contents($pipes[2]);
        @fclose($pipes[1]);
        @fclose($pipes[2]);
        $exitCode = @proc_close($proc);

        $ms = (int) round((hrtime(true) - $t0) / 1e6);

        $decoded = null;
        $trimmed = trim($stdout);
        if ($trimmed !== '') {
            $try = json_decode($trimmed, true);
            if (is_array($try)) {
                $decoded = $try;
            } else {
                // Scan lines from bottom in case of multi-line output
                $lines = preg_split('/\r\n|\r|\n/', $trimmed) ?: [];
                for ($i = count($lines) - 1; $i >= 0; $i--) {
                    $line = trim($lines[$i]);
                    if ($line !== '' && $line[0] === '{') {
                        $tryLine = json_decode($line, true);
                        if (is_array($tryLine)) {
                            $decoded = $tryLine;
                            break;
                        }
                    }
                }
            }
        }

        if (is_array($decoded)) {
            if (!isset($decoded['ok'])) {
                $decoded['ok'] = ($exitCode === 0);
            }
            $decoded['ms'] = $ms;
            return $decoded;
        }

        $errMsg = trim($stderr) !== '' ? trim($stderr) : ($trimmed !== '' ? $trimmed : "ptz-cli.exe exited with code {$exitCode}");
        return [
            'ok'        => false,
            'connected' => false,
            'error'     => mb_substr($errMsg, 0, 300),
            'code'      => 'CLI_INVALID_OUTPUT',
            'exit_code' => $exitCode,
            'ms'        => $ms,
        ];
    }

    function ptz_camera_devices(): array
    {
        return ptz_camera_exec(['devices']);
    }

    function ptz_camera_status(): array
    {
        return ptz_camera_exec(['status']);
    }

    function ptz_camera_move_start(int $pan, int $tilt): array
    {
        $pan  = max(-1, min(1, $pan));
        $tilt = max(-1, min(1, $tilt));
        return ptz_camera_exec(['move_start', (string) $pan, (string) $tilt]);
    }

    function ptz_camera_stop(): array
    {
        return ptz_camera_exec(['stop']);
    }

    function ptz_camera_move_step(int $pan, int $tilt, int $ms = 120): array
    {
        $pan  = max(-1, min(1, $pan));
        $tilt = max(-1, min(1, $tilt));
        $ms   = max(40, min(1500, $ms));
        return ptz_camera_exec(['move_step', (string) $pan, (string) $tilt, (string) $ms]);
    }

    function ptz_camera_zoom_set(int $value): array
    {
        $value = max(100, min(1000, $value));
        return ptz_camera_exec(['zoom_set', (string) $value]);
    }

    function ptz_camera_zoom_step(int $delta): array
    {
        $delta = max(-500, min(500, $delta));
        return ptz_camera_exec(['zoom_step', (string) $delta]);
    }

    function ptz_camera_home(): array
    {
        return ptz_camera_exec(['home']);
    }

    function ptz_camera_preset_save(int $slot): array
    {
        if ($slot < 1 || $slot > 8) {
            return ['ok' => false, 'error' => 'Preset slot must be between 1 and 8', 'code' => 'INVALID_SLOT', 'ms' => 0];
        }
        return ptz_camera_exec(['preset_save', (string) $slot]);
    }

    function ptz_camera_preset_recall(int $slot): array
    {
        if ($slot < 1 || $slot > 8) {
            return ['ok' => false, 'error' => 'Preset slot must be between 1 and 8', 'code' => 'INVALID_SLOT', 'ms' => 0];
        }
        return ptz_camera_exec(['preset_recall', (string) $slot]);
    }

    function ptz_camera_set_prop(string $name, int $value, ?int $auto = null): array
    {
        $canonical = ptz_camera_normalize_prop_name($name);
        if ($canonical === null) {
            return ['ok' => false, 'error' => "Unsupported camera property: {$name}", 'code' => 'INVALID_PROP', 'ms' => 0];
        }

        // Strict safe bounds per verified Logitech PTZ Pro 2 ranges
        $bounds = [
            'zoom'           => [100, 1000],
            'exposure'       => [-15, 5],
            'focus'          => [0, 255],
            'low_light'      => [0, 1],
            'brightness'     => [0, 255],
            'contrast'       => [0, 255],
            'saturation'     => [0, 255],
            'sharpness'      => [0, 255],
            'white_balance'  => [2000, 7500],
            'backlight_comp' => [0, 1],
            'gain'           => [0, 255],
        ];
        if (isset($bounds[$canonical])) {
            $value = max($bounds[$canonical][0], min($bounds[$canonical][1], $value));
        }

        $args = ['set_prop', $canonical, (string) $value];
        if ($auto !== null) {
            $args[] = $auto ? '1' : '0';
        }
        return ptz_camera_exec($args);
    }

    function ptz_camera_reset_image(): array
    {
        return ptz_camera_exec(['reset_image']);
    }

    /**
     * Extract normalized camera/image settings snapshot from a `ptz_camera_status()` response.
     *
     * @param array<string, mixed> $status
     * @return array<string, array{value:int,auto:bool}>
     */
    function ptz_camera_extract_image_snapshot(array $status): array
    {
        $snapshot = [];
        $camera   = is_array($status['camera'] ?? null) ? $status['camera'] : [];
        $image    = is_array($status['image'] ?? null) ? $status['image'] : [];

        foreach (PTZ_IMAGE_SNAPSHOT_PROPS as $prop) {
            $src = $camera[$prop] ?? ($image[$prop] ?? null);
            if (is_array($src) && isset($src['value']) && is_numeric($src['value'])) {
                $snapshot[$prop] = [
                    'value' => (int) $src['value'],
                    'auto'  => !empty($src['auto']),
                ];
            }
        }
        return $snapshot;
    }

    /**
     * Apply a dictionary of image/optics properties (`prop => {value, auto}` or `prop => int`).
     *
     * @param array<string, mixed> $props
     * @return array{ok:bool,applied:array<string,mixed>,errors:array<string,string>,ms:int}
     */
    function ptz_camera_apply_image_props(array $props): array
    {
        $t0      = hrtime(true);
        $applied = [];
        $errors  = [];

        foreach ($props as $propName => $spec) {
            if (!is_string($propName)) {
                continue;
            }
            $canonical = ptz_camera_normalize_prop_name($propName);
            if ($canonical === null || $canonical === 'zoom') {
                continue;
            }

            $value = null;
            $auto  = null;
            if (is_array($spec)) {
                if (isset($spec['value']) && is_numeric($spec['value'])) {
                    $value = (int) $spec['value'];
                }
                if (array_key_exists('auto', $spec) && $spec['auto'] !== null) {
                    $auto = !empty($spec['auto']) ? 1 : 0;
                }
            } elseif (is_numeric($spec)) {
                $value = (int) $spec;
            }

            if ($value === null) {
                continue;
            }

            $res = ptz_camera_set_prop($canonical, $value, $auto);
            if (!empty($res['ok'])) {
                $applied[$canonical] = ['value' => $value, 'auto' => ($auto === 1)];
            } else {
                $errors[$canonical] = (string) ($res['error'] ?? 'Failed to apply property');
            }
        }

        $ms = (int) round((hrtime(true) - $t0) / 1e6);
        return [
            'ok'      => count($errors) === 0,
            'applied' => $applied,
            'errors'  => $errors,
            'ms'      => $ms,
        ];
    }
}
