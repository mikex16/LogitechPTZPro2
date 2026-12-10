<?php
declare(strict_types=1);

/**
 * Logitech PTZ Pro 2 — Configuration & Activity Log storage layer.
 * Manages data/config.json and data/activity.json with file-locked atomic writes.
 */

if (!defined('PTZ_CONFIG_VERSION')) {
    define('PTZ_CONFIG_VERSION', 1);
    define('PTZ_ACTIVITY_MAX', 50);
    define('PTZ_THUMBNAIL_MAX_LEN', 153600); // 150 KB max data URL length
}

if (!function_exists('ptz_data_dir')) {

    function ptz_data_dir(): string
    {
        $dir = dirname(__DIR__) . DIRECTORY_SEPARATOR . 'data';
        if (!is_dir($dir)) {
            @mkdir($dir, 0775, true);
        }
        $htaccess = $dir . DIRECTORY_SEPARATOR . '.htaccess';
        if (!is_file($htaccess)) {
            @file_put_contents(
                $htaccess,
                "<IfModule mod_authz_core.c>\n    Require all denied\n</IfModule>\n<IfModule !mod_authz_core.c>\n    Order allow,deny\n    Deny from all\n</IfModule>\n"
            );
        }
        return $dir;
    }

    function ptz_config_path(): string
    {
        return ptz_data_dir() . DIRECTORY_SEPARATOR . 'config.json';
    }

    function ptz_activity_path(): string
    {
        return ptz_data_dir() . DIRECTORY_SEPARATOR . 'activity.json';
    }

    function ptz_generate_hex_secret(int $bytes = 16): string
    {
        return bin2hex(random_bytes($bytes));
    }

    /**
     * @return array<int, array<string, mixed>>
     */
    function ptz_default_presets(): array
    {
        $palette = [
            '#06b6d4', // 1 Cyan
            '#10b981', // 2 Emerald
            '#3b82f6', // 3 Blue
            '#8b5cf6', // 4 Violet
            '#f59e0b', // 5 Amber
            '#ec4899', // 6 Pink
            '#14b8a6', // 7 Teal
            '#f97316', // 8 Orange
        ];

        $presets = [];
        for ($slot = 1; $slot <= 8; $slot++) {
            $presets[] = [
                'slot'        => $slot,
                'name'        => "Preset {$slot}",
                'color'       => $palette[$slot - 1],
                'hotkey'      => (string) $slot,
                'apply_image' => false,
                'saved'       => false,
                'saved_at'    => null,
                'zoom'        => null,
                'image'       => null,
                'thumbnail'   => null,
            ];
        }
        return $presets;
    }

    /**
     * @return array<int, array<string, mixed>>
     */
    function ptz_default_image_profiles(): array
    {
        return [
            [
                'id'      => 'studio_balanced',
                'name'    => 'Studio Balanced',
                'builtin' => true,
                'props'   => [
                    'exposure'       => ['value' => -5, 'auto' => true],
                    'focus'          => ['value' => 0, 'auto' => true],
                    'low_light'      => ['value' => 1, 'auto' => false],
                    'brightness'     => ['value' => 128, 'auto' => false],
                    'contrast'       => ['value' => 128, 'auto' => false],
                    'saturation'     => ['value' => 128, 'auto' => false],
                    'sharpness'      => ['value' => 128, 'auto' => false],
                    'white_balance'  => ['value' => 4500, 'auto' => true],
                    'backlight_comp' => ['value' => 0, 'auto' => false],
                    'gain'           => ['value' => 0, 'auto' => false],
                ],
            ],
            [
                'id'      => 'bright_daylight',
                'name'    => 'Bright Daylight',
                'builtin' => true,
                'props'   => [
                    'exposure'       => ['value' => -7, 'auto' => true],
                    'focus'          => ['value' => 0, 'auto' => true],
                    'low_light'      => ['value' => 0, 'auto' => false],
                    'brightness'     => ['value' => 120, 'auto' => false],
                    'contrast'       => ['value' => 136, 'auto' => false],
                    'saturation'     => ['value' => 132, 'auto' => false],
                    'sharpness'      => ['value' => 140, 'auto' => false],
                    'white_balance'  => ['value' => 5600, 'auto' => false],
                    'backlight_comp' => ['value' => 1, 'auto' => false],
                    'gain'           => ['value' => 0, 'auto' => false],
                ],
            ],
            [
                'id'      => 'low_light_arena',
                'name'    => 'Low-Light Arena',
                'builtin' => true,
                'props'   => [
                    'exposure'       => ['value' => -4, 'auto' => true],
                    'focus'          => ['value' => 0, 'auto' => true],
                    'low_light'      => ['value' => 1, 'auto' => false],
                    'brightness'     => ['value' => 144, 'auto' => false],
                    'contrast'       => ['value' => 132, 'auto' => false],
                    'saturation'     => ['value' => 124, 'auto' => false],
                    'sharpness'      => ['value' => 118, 'auto' => false],
                    'white_balance'  => ['value' => 4000, 'auto' => true],
                    'backlight_comp' => ['value' => 1, 'auto' => false],
                    'gain'           => ['value' => 96, 'auto' => false],
                ],
            ],
        ];
    }

    /**
     * @return array<string, mixed>
     */
    function ptz_default_settings(): array
    {
        return [
            'invert_pt'       => false,
            'step_ms'         => 120,
            'zoom_step'       => 45,
            'require_web_key' => false,
            'park_preset'     => 0,
            'patrol'          => [
                'enabled'   => false,
                'slots'     => [1, 2, 3],
                'dwell_sec' => 8,
                'loop'      => true,
            ],
            'hotkeys'         => [
                'home'        => 'h',
                'stop'        => 'Space',
                'autofocus'   => 'f',
                'prev_preset' => '[',
                'next_preset' => ']',
                'park'        => 'p',
                'zoom_in'     => 'e',
                'zoom_out'    => 'q',
            ],
        ];
    }

    /**
     * @return array<string, mixed>
     */
    function ptz_default_config(): array
    {
        return [
            'version'        => PTZ_CONFIG_VERSION,
            'api_key'        => ptz_generate_hex_secret(16),
            'web_token'      => ptz_generate_hex_secret(16),
            'active_preset'  => 0,
            'settings'       => ptz_default_settings(),
            'presets'        => ptz_default_presets(),
            'image_profiles' => ptz_default_image_profiles(),
        ];
    }

    function ptz_clamp_int(int $val, int $min, int $max): int
    {
        return max($min, min($max, $val));
    }

    function ptz_to_bool(mixed $value, bool $default = false): bool
    {
        if (is_bool($value)) {
            return $value;
        }
        if (is_int($value) || is_float($value)) {
            return ((int) $value) !== 0;
        }
        if (is_string($value)) {
            $lower = strtolower(trim($value));
            if (in_array($lower, ['1', 'true', 'yes', 'on'], true)) {
                return true;
            }
            if (in_array($lower, ['0', 'false', 'no', 'off', ''], true)) {
                return false;
            }
        }
        return $default;
    }

    /**
     * @return array{ok:bool,value:?string,error:?string}
     */
    function ptz_validate_thumbnail(mixed $thumbnail): array
    {
        if ($thumbnail === null || $thumbnail === '') {
            return ['ok' => true, 'value' => null, 'error' => null];
        }
        if (!is_string($thumbnail)) {
            return ['ok' => false, 'value' => null, 'error' => 'Thumbnail must be a base64 data URL string or null'];
        }
        if (strlen($thumbnail) > PTZ_THUMBNAIL_MAX_LEN) {
            return ['ok' => false, 'value' => null, 'error' => 'Thumbnail exceeds 150 KB maximum size'];
        }
        if (!preg_match('#^data:image/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=\r\n]+$#i', $thumbnail)) {
            return ['ok' => false, 'value' => null, 'error' => 'Thumbnail must be a valid PNG/JPEG/WebP base64 data URL'];
        }
        return ['ok' => true, 'value' => $thumbnail, 'error' => null];
    }

    /**
     * @param array<string, mixed> $current
     * @param array<string, mixed> $incoming
     * @return array<string, mixed>
     */
    function ptz_sanitize_settings(array $current, array $incoming): array
    {
        $defaults = ptz_default_settings();
        $out = array_merge($defaults, $current);

        if (array_key_exists('invert_pt', $incoming)) {
            $out['invert_pt'] = ptz_to_bool($incoming['invert_pt'], (bool) $out['invert_pt']);
        }
        if (array_key_exists('step_ms', $incoming) && is_numeric($incoming['step_ms'])) {
            $out['step_ms'] = ptz_clamp_int((int) $incoming['step_ms'], 40, 1500);
        }
        if (array_key_exists('zoom_step', $incoming) && is_numeric($incoming['zoom_step'])) {
            $out['zoom_step'] = ptz_clamp_int((int) $incoming['zoom_step'], 5, 300);
        }
        if (array_key_exists('require_web_key', $incoming)) {
            $out['require_web_key'] = ptz_to_bool($incoming['require_web_key'], (bool) $out['require_web_key']);
        }
        if (array_key_exists('park_preset', $incoming) && is_numeric($incoming['park_preset'])) {
            $out['park_preset'] = ptz_clamp_int((int) $incoming['park_preset'], 0, 8);
        }

        if (isset($incoming['patrol']) && is_array($incoming['patrol'])) {
            $curPatrol = is_array($out['patrol'] ?? null) ? $out['patrol'] : $defaults['patrol'];
            $inPatrol  = $incoming['patrol'];
            $patrol = array_merge($defaults['patrol'], $curPatrol);

            if (array_key_exists('enabled', $inPatrol)) {
                $patrol['enabled'] = ptz_to_bool($inPatrol['enabled'], (bool) $patrol['enabled']);
            }
            if (array_key_exists('loop', $inPatrol)) {
                $patrol['loop'] = ptz_to_bool($inPatrol['loop'], (bool) $patrol['loop']);
            }
            if (array_key_exists('dwell_sec', $inPatrol) && is_numeric($inPatrol['dwell_sec'])) {
                $patrol['dwell_sec'] = ptz_clamp_int((int) $inPatrol['dwell_sec'], 2, 300);
            }
            if (isset($inPatrol['slots']) && is_array($inPatrol['slots'])) {
                $slots = [];
                foreach ($inPatrol['slots'] as $s) {
                    if (is_numeric($s)) {
                        $si = (int) $s;
                        if ($si >= 1 && $si <= 8 && !in_array($si, $slots, true)) {
                            $slots[] = $si;
                        }
                    }
                }
                $patrol['slots'] = $slots;
            }
            $out['patrol'] = $patrol;
        }

        if (isset($incoming['hotkeys']) && is_array($incoming['hotkeys'])) {
            $curHotkeys = is_array($out['hotkeys'] ?? null) ? $out['hotkeys'] : $defaults['hotkeys'];
            $hotkeys = array_merge($defaults['hotkeys'], $curHotkeys);
            foreach ($incoming['hotkeys'] as $k => $v) {
                if (!is_string($k) || !preg_match('/^[a-z0-9_]{1,24}$/i', $k)) {
                    continue;
                }
                if (is_string($v)) {
                    $hotkeys[$k] = substr(trim($v), 0, 16);
                }
            }
            $out['hotkeys'] = $hotkeys;
        }

        return $out;
    }

    /**
     * Normalize & heal any loaded or imported config structure.
     *
     * @param array<string, mixed> $raw
     * @return array<string, mixed>
     */
    function ptz_normalize_config(array $raw): array
    {
        $defaults = ptz_default_config();

        $apiKey = (isset($raw['api_key']) && is_string($raw['api_key']) && strlen($raw['api_key']) >= 16)
            ? $raw['api_key']
            : $defaults['api_key'];

        $webToken = (isset($raw['web_token']) && is_string($raw['web_token']) && strlen($raw['web_token']) >= 16)
            ? $raw['web_token']
            : $defaults['web_token'];

        $activePreset = isset($raw['active_preset']) && is_numeric($raw['active_preset'])
            ? ptz_clamp_int((int) $raw['active_preset'], 0, 8)
            : 0;

        $settings = ptz_sanitize_settings(
            $defaults['settings'],
            is_array($raw['settings'] ?? null) ? $raw['settings'] : []
        );

        // Normalize 8 presets indexed by slot 1..8
        $defaultPresets = ptz_default_presets();
        $incomingBySlot = [];
        if (isset($raw['presets']) && is_array($raw['presets'])) {
            foreach ($raw['presets'] as $idx => $p) {
                if (!is_array($p)) {
                    continue;
                }
                $slot = isset($p['slot']) && is_numeric($p['slot']) ? (int) $p['slot'] : ((int) $idx + 1);
                if ($slot >= 1 && $slot <= 8) {
                    $incomingBySlot[$slot] = $p;
                }
            }
        }

        $presets = [];
        foreach ($defaultPresets as $dp) {
            $slot = $dp['slot'];
            $in   = $incomingBySlot[$slot] ?? [];
            $name = isset($in['name']) && is_string($in['name']) && trim($in['name']) !== ''
                ? mb_substr(trim($in['name']), 0, 40)
                : $dp['name'];
            $color = isset($in['color']) && is_string($in['color']) && preg_match('/^#[0-9a-fA-F]{6}$/', trim($in['color']))
                ? strtolower(trim($in['color']))
                : $dp['color'];
            $hotkey = isset($in['hotkey']) && is_string($in['hotkey'])
                ? substr(trim($in['hotkey']), 0, 8)
                : $dp['hotkey'];

            $thumbCheck = ptz_validate_thumbnail($in['thumbnail'] ?? null);

            $presets[] = [
                'slot'        => $slot,
                'name'        => $name,
                'color'       => $color,
                'hotkey'      => $hotkey !== '' ? $hotkey : (string) $slot,
                'apply_image' => ptz_to_bool($in['apply_image'] ?? false, false),
                'saved'       => ptz_to_bool($in['saved'] ?? false, false),
                'saved_at'    => (isset($in['saved_at']) && is_string($in['saved_at'])) ? $in['saved_at'] : null,
                'zoom'        => (isset($in['zoom']) && is_numeric($in['zoom'])) ? ptz_clamp_int((int) $in['zoom'], 100, 1000) : null,
                'image'       => is_array($in['image'] ?? null) ? $in['image'] : null,
                'thumbnail'   => $thumbCheck['ok'] ? $thumbCheck['value'] : null,
            ];
        }

        // Normalize image profiles: always keep the 3 built-in profiles + valid custom profiles
        $builtinProfiles = ptz_default_image_profiles();
        $builtinIds = array_column($builtinProfiles, 'id');
        $profiles = $builtinProfiles;

        if (isset($raw['image_profiles']) && is_array($raw['image_profiles'])) {
            $seenIds = array_flip($builtinIds);
            foreach ($raw['image_profiles'] as $prof) {
                if (!is_array($prof)) {
                    continue;
                }
                $pid = isset($prof['id']) && is_string($prof['id']) ? trim($prof['id']) : '';
                if ($pid === '' || isset($seenIds[$pid])) {
                    continue;
                }
                if (!preg_match('/^[a-zA-Z0-9_-]{1,48}$/', $pid)) {
                    continue;
                }
                $pname = isset($prof['name']) && is_string($prof['name']) && trim($prof['name']) !== ''
                    ? mb_substr(trim($prof['name']), 0, 40)
                    : $pid;
                if (!isset($prof['props']) || !is_array($prof['props'])) {
                    continue;
                }
                $seenIds[$pid] = true;
                $profiles[] = [
                    'id'         => $pid,
                    'name'       => $pname,
                    'builtin'    => false,
                    'created_at' => isset($prof['created_at']) && is_string($prof['created_at']) ? $prof['created_at'] : gmdate('c'),
                    'props'      => $prof['props'],
                ];
            }
        }

        return [
            'version'        => PTZ_CONFIG_VERSION,
            'api_key'        => $apiKey,
            'web_token'      => $webToken,
            'active_preset'  => $activePreset,
            'settings'       => $settings,
            'presets'        => $presets,
            'image_profiles' => $profiles,
        ];
    }

    /**
     * Write JSON file atomically using temp file + rename (with Windows-safe retry).
     */
    function ptz_atomic_write_json(string $targetPath, mixed $data): bool
    {
        $dir = dirname($targetPath);
        if (!is_dir($dir)) {
            @mkdir($dir, 0775, true);
        }

        $json = json_encode($data, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
        if ($json === false) {
            return false;
        }
        $json .= "\n";

        $tmpPath = $targetPath . '.tmp.' . getmypid() . '.' . bin2hex(random_bytes(4));
        $fp = @fopen($tmpPath, 'wb');
        if ($fp === false) {
            return false;
        }
        $written = fwrite($fp, $json);
        fflush($fp);
        fclose($fp);

        if ($written === false || $written !== strlen($json)) {
            @unlink($tmpPath);
            return false;
        }

        // On Windows, rename() atomically replaces on NTFS unless a reader briefly holds the file
        for ($attempt = 0; $attempt < 5; $attempt++) {
            if (@rename($tmpPath, $targetPath)) {
                return true;
            }
            usleep(15000);
        }

        // Fallback: copy directly into target and unlink temp
        $copied = @copy($tmpPath, $targetPath);
        @unlink($tmpPath);
        return $copied;
    }

    /**
     * Acquire an exclusive lock file, run callback, and release lock cleanly.
     *
     * @template T
     * @param callable(): T $callback
     * @return T
     */
    function ptz_with_file_lock(string $lockName, callable $callback): mixed
    {
        $lockPath = ptz_data_dir() . DIRECTORY_SEPARATOR . $lockName;
        $lockFp = @fopen($lockPath, 'c+b');
        if ($lockFp === false) {
            return $callback();
        }
        @flock($lockFp, LOCK_EX);
        try {
            return $callback();
        } finally {
            @flock($lockFp, LOCK_UN);
            @fclose($lockFp);
        }
    }

    /**
     * Load config from data/config.json, initializing defaults automatically if absent.
     *
     * @return array<string, mixed>
     */
    function ptz_config_load(): array
    {
        $path = ptz_config_path();
        if (is_file($path)) {
            $raw = @file_get_contents($path);
            if (is_string($raw) && $raw !== '') {
                $decoded = json_decode($raw, true);
                if (is_array($decoded)) {
                    $normalized = ptz_normalize_config($decoded);
                    // Persist newly healed secrets if missing
                    if (!isset($decoded['api_key']) || !isset($decoded['web_token'])) {
                        ptz_with_file_lock('.config.lock', static function () use ($path, $normalized): void {
                            ptz_atomic_write_json($path, $normalized);
                        });
                    }
                    return $normalized;
                }
            }
        }

        return ptz_with_file_lock('.config.lock', static function () use ($path): array {
            if (is_file($path)) {
                $raw = @file_get_contents($path);
                if (is_string($raw) && $raw !== '') {
                    $decoded = json_decode($raw, true);
                    if (is_array($decoded)) {
                        return ptz_normalize_config($decoded);
                    }
                }
            }
            $defaults = ptz_default_config();
            ptz_atomic_write_json($path, $defaults);
            return $defaults;
        });
    }

    /**
     * Save full config atomically under exclusive lock.
     *
     * @param array<string, mixed> $cfg
     */
    function ptz_config_save(array $cfg): bool
    {
        $normalized = ptz_normalize_config($cfg);
        return ptz_with_file_lock('.config.lock', static function () use ($normalized): bool {
            return ptz_atomic_write_json(ptz_config_path(), $normalized);
        });
    }

    /**
     * Atomically read-modify-write config.json under a single exclusive lock.
     *
     * @param callable(array<string, mixed>): array<string, mixed> $mutator
     * @return array<string, mixed>
     */
    function ptz_config_update(callable $mutator): array
    {
        return ptz_with_file_lock('.config.lock', static function () use ($mutator): array {
            $path = ptz_config_path();
            $current = null;
            if (is_file($path)) {
                $raw = @file_get_contents($path);
                if (is_string($raw) && $raw !== '') {
                    $decoded = json_decode($raw, true);
                    if (is_array($decoded)) {
                        $current = ptz_normalize_config($decoded);
                    }
                }
            }
            if ($current === null) {
                $current = ptz_default_config();
            }

            $updated    = $mutator($current);
            $normalized = ptz_normalize_config($updated);
            ptz_atomic_write_json($path, $normalized);
            return $normalized;
        });
    }

    /**
     * Return a downloadable/shareable snapshot of config WITHOUT api_key or web_token.
     *
     * @param array<string, mixed> $cfg
     * @return array<string, mixed>
     */
    function ptz_config_export_safe(array $cfg): array
    {
        return [
            'exported_at'    => gmdate('c'),
            'version'        => $cfg['version'] ?? PTZ_CONFIG_VERSION,
            'active_preset'  => $cfg['active_preset'] ?? 0,
            'settings'       => $cfg['settings'] ?? ptz_default_settings(),
            'presets'        => $cfg['presets'] ?? ptz_default_presets(),
            'image_profiles' => $cfg['image_profiles'] ?? ptz_default_image_profiles(),
        ];
    }

    /**
     * Return recent activity log entries (newest first, up to 50 entries).
     *
     * @return array<int, array<string, mixed>>
     */
    function ptz_activity_list(): array
    {
        $path = ptz_activity_path();
        if (!is_file($path)) {
            return [];
        }
        $raw = @file_get_contents($path);
        if (!is_string($raw) || $raw === '') {
            return [];
        }
        $decoded = json_decode($raw, true);
        if (!is_array($decoded)) {
            return [];
        }
        return array_slice(array_values($decoded), 0, PTZ_ACTIVITY_MAX);
    }

    /**
     * Append a command event to the 50-item ring buffer atomically.
     *
     * @return array<string, mixed>
     */
    function ptz_activity_log(string $source, string $action, string $detail, bool $ok, int|float $ms = 0): array
    {
        $entry = [
            'ts'     => gmdate('c'),
            'source' => substr(preg_replace('/[^a-zA-Z0-9_-]/', '', $source) ?: 'api', 0, 20),
            'action' => substr($action, 0, 40),
            'detail' => mb_substr($detail, 0, 140),
            'ok'     => $ok,
            'ms'     => (int) round((float) $ms),
        ];

        ptz_with_file_lock('.activity.lock', static function () use ($entry): void {
            $list = ptz_activity_list();
            array_unshift($list, $entry);
            if (count($list) > PTZ_ACTIVITY_MAX) {
                $list = array_slice($list, 0, PTZ_ACTIVITY_MAX);
            }
            ptz_atomic_write_json(ptz_activity_path(), $list);
        });

        return $entry;
    }

    function ptz_activity_clear(): bool
    {
        return ptz_with_file_lock('.activity.lock', static function (): bool {
            return ptz_atomic_write_json(ptz_activity_path(), []);
        });
    }
}
