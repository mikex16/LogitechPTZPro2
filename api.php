<?php
declare(strict_types=1);

/**
 * Logitech PTZ Pro 2 — REST API Controller
 * Supports GET query params, POST form data, and POST JSON bodies.
 * CORS enabled for LAN Web UI, Mirabox/HotSpot Stream Dock, Desktop Tray, and Bitfocus Companion.
 */

require_once __DIR__ . '/lib/network.php';
require_once __DIR__ . '/lib/config.php';
require_once __DIR__ . '/lib/camera.php';

// ── CORS & Common Headers ────────────────────────────────────────────────────
header('Access-Control-Allow-Origin: *');
header('Access-Control-Allow-Headers: Content-Type, X-API-Key, X-Web-Token, X-PTZ-Source, Authorization');
header('Access-Control-Allow-Methods: GET, POST, OPTIONS');
header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');

if (strtoupper((string) ($_SERVER['REQUEST_METHOD'] ?? 'GET')) === 'OPTIONS') {
    http_response_code(204);
    exit;
}

header('Content-Type: application/json; charset=utf-8');

// ── Helpers ──────────────────────────────────────────────────────────────────

function ptz_json_out(array $payload, int $status = 200): never
{
    http_response_code($status);
    echo json_encode($payload, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    exit;
}

/**
 * Merge GET, POST, and JSON body inputs (JSON body > POST > GET).
 *
 * @return array<string, mixed>
 */
function ptz_read_params(): array
{
    $params = [];
    if (is_array($_GET)) {
        $params = array_merge($params, $_GET);
    }
    if (is_array($_POST)) {
        $params = array_merge($params, $_POST);
    }

    $rawBody = file_get_contents('php://input');
    if (is_string($rawBody)) {
        $trimmed = trim($rawBody);
        if ($trimmed !== '' && ($trimmed[0] === '{' || $trimmed[0] === '[')) {
            $json = json_decode($trimmed, true);
            if (is_array($json)) {
                $params = array_merge($params, $json);
            }
        }
    }

    return $params;
}

function ptz_get_header(string $name): string
{
    $serverKey = 'HTTP_' . strtoupper(str_replace('-', '_', $name));
    if (isset($_SERVER[$serverKey]) && is_string($_SERVER[$serverKey])) {
        return trim($_SERVER[$serverKey]);
    }
    if (function_exists('getallheaders')) {
        $headers = getallheaders();
        if (is_array($headers)) {
            $lowerTarget = strtolower($name);
            foreach ($headers as $k => $v) {
                if (strtolower((string) $k) === $lowerTarget && is_string($v)) {
                    return trim($v);
                }
            }
        }
    }
    return '';
}

function ptz_extract_api_key(array $params): string
{
    $fromHeader = ptz_get_header('X-API-Key');
    if ($fromHeader !== '') {
        return $fromHeader;
    }

    $authHeader = ptz_get_header('Authorization');
    if ($authHeader !== '' && preg_match('/^Bearer\s+(\S+)$/i', $authHeader, $m)) {
        return trim($m[1]);
    }

    if (isset($params['api_key']) && is_string($params['api_key'])) {
        return trim($params['api_key']);
    }
    if (isset($params['key']) && is_string($params['key'])) {
        return trim($params['key']);
    }
    return '';
}

function ptz_extract_web_token(array $params): string
{
    $fromHeader = ptz_get_header('X-Web-Token');
    if ($fromHeader !== '') {
        return $fromHeader;
    }
    if (isset($params['web_token']) && is_string($params['web_token'])) {
        return trim($params['web_token']);
    }
    return '';
}

function ptz_detect_source(array $params, string $authMethod): string
{
    $explicit = ptz_get_header('X-PTZ-Source');
    if ($explicit === '' && isset($params['source']) && is_string($params['source'])) {
        $explicit = trim($params['source']);
    }
    if ($explicit !== '') {
        return strtolower(substr(preg_replace('/[^a-zA-Z0-9_-]/', '', $explicit) ?: 'api', 0, 20));
    }

    $ua = strtolower((string) ($_SERVER['HTTP_USER_AGENT'] ?? ''));
    if (str_contains($ua, 'ptz-desktop') || str_contains($ua, 'ptzpro2-desktop')) {
        return 'desktop';
    }
    if (str_contains($ua, 'streamdock') || str_contains($ua, 'streamdeck') || str_contains($ua, 'qtwebengine')) {
        return 'streamdock';
    }
    if ($authMethod === 'web_token') {
        return 'web';
    }
    return 'api';
}

/**
 * Parse pan/tilt vectors from numeric `pan`/`tilt` or named `dir`/`direction`.
 *
 * @return array{pan:int,tilt:int}
 */
function ptz_parse_pan_tilt(array $params): array
{
    $dirMap = [
        'pan_left'   => [-1,  0],
        'left'       => [-1,  0],
        'pan_right'  => [ 1,  0],
        'right'      => [ 1,  0],
        'tilt_up'    => [ 0,  1],
        'up'         => [ 0,  1],
        'tilt_down'  => [ 0, -1],
        'down'       => [ 0, -1],
        'up_left'    => [-1,  1],
        'up_right'   => [ 1,  1],
        'down_left'  => [-1, -1],
        'down_right' => [ 1, -1],
        'stop'       => [ 0,  0],
    ];

    $hasNumeric = (isset($params['pan']) && is_numeric($params['pan']))
        || (isset($params['tilt']) && is_numeric($params['tilt']));

    if ($hasNumeric) {
        $pan  = isset($params['pan']) && is_numeric($params['pan']) ? (int) $params['pan'] : 0;
        $tilt = isset($params['tilt']) && is_numeric($params['tilt']) ? (int) $params['tilt'] : 0;
        return [
            'pan'  => max(-1, min(1, $pan)),
            'tilt' => max(-1, min(1, $tilt)),
        ];
    }

    $dir = strtolower(trim((string) ($params['dir'] ?? ($params['direction'] ?? ''))));
    if ($dir !== '' && isset($dirMap[$dir])) {
        return ['pan' => $dirMap[$dir][0], 'tilt' => $dirMap[$dir][1]];
    }

    return ['pan' => 0, 'tilt' => 0];
}

function ptz_find_preset(array $presets, int $slot): ?array
{
    foreach ($presets as $p) {
        if (is_array($p) && ((int) ($p['slot'] ?? 0)) === $slot) {
            return $p;
        }
    }
    return null;
}

/**
 * Shared preset recall helper used by `preset`, `preset_cycle`, and `park`.
 *
 * @return array<string, mixed>
 */
function ptz_execute_preset_recall(int $slot, array $config, string $source, string $logAction = 'preset'): array
{
    $t0  = hrtime(true);
    $res = ptz_camera_preset_recall($slot);
    if (empty($res['ok'])) {
        $ms = (int) round((hrtime(true) - $t0) / 1e6);
        ptz_activity_log($source, $logAction, "Recall Preset {$slot} failed: " . ($res['error'] ?? 'error'), false, $ms);
        return $res;
    }

    $preset       = ptz_find_preset($config['presets'], $slot);
    $imageApplied = false;
    $imageResult  = null;

    if ($preset !== null && !empty($preset['apply_image']) && is_array($preset['image']) && !empty($preset['image'])) {
        $imageResult  = ptz_camera_apply_image_props($preset['image']);
        $imageApplied = !empty($imageResult['applied']);
    }

    $updated = ptz_config_update(static function (array $cfg) use ($slot): array {
        $cfg['active_preset'] = $slot;
        return $cfg;
    });

    $preset = ptz_find_preset($updated['presets'], $slot) ?? $preset;
    $name   = $preset['name'] ?? "Preset {$slot}";
    $ms     = (int) round((hrtime(true) - $t0) / 1e6);

    $detail = "Recalled P{$slot}: {$name}" . ($imageApplied ? ' (+image)' : '');
    ptz_activity_log($source, $logAction, $detail, true, $ms);

    return [
        'ok'            => true,
        'slot'          => $slot,
        'preset'        => $preset,
        'active_preset' => $slot,
        'image_applied' => $imageApplied,
        'image_result'  => $imageResult,
        'ms'            => $ms,
    ];
}

// ── Request Bootstrap & Auth ─────────────────────────────────────────────────

$params = ptz_read_params();
$action = strtolower(trim((string) ($params['action'] ?? '')));
if ($action === '') {
    $action = 'ping';
}

$config = ptz_config_load();

$apiKeyInput   = ptz_extract_api_key($params);
$webTokenInput = ptz_extract_web_token($params);

$hasValidApiKey = ($apiKeyInput !== '' && hash_equals((string) $config['api_key'], $apiKeyInput));
$webTokenAllowed = empty($config['settings']['require_web_key']);
$hasValidWebToken = ($webTokenAllowed && $webTokenInput !== '' && hash_equals((string) $config['web_token'], $webTokenInput));

$authenticated = $hasValidApiKey || $hasValidWebToken;
$authMethod    = $hasValidApiKey ? 'api_key' : ($hasValidWebToken ? 'web_token' : 'none');
$source        = ptz_detect_source($params, $authMethod);

// ── Public Discovery Endpoints (NEVER leak api_key or web_token) ─────────────

if ($action === 'network') {
    ptz_json_out([
        'ok'      => true,
        'network' => ptz_detect_network(),
    ]);
}

if ($action === 'ping') {
    $camStatus = ptz_camera_status();
    $connected = !empty($camStatus['ok']) && !empty($camStatus['connected']);
    $camName   = is_array($camStatus['device'] ?? null) ? ($camStatus['device']['name'] ?? null) : null;
    $xuReady   = is_array($camStatus['device'] ?? null) ? !empty($camStatus['device']['xu_peripheral']) : false;

    ptz_json_out([
        'ok'               => true,
        'service'          => 'Logitech PTZ Pro 2 Control API',
        'version'          => '1.0.0',
        'authenticated'    => $authenticated,
        'key_supplied'     => ($apiKeyInput !== '' || $webTokenInput !== ''),
        'auth_method'      => $authMethod,
        'require_web_key'  => !empty($config['settings']['require_web_key']),
        'camera_connected' => $connected,
        'camera_name'      => $camName,
        'xu_peripheral'    => $xuReady,
        'network'          => ptz_detect_network(),
        'server_time'      => gmdate('c'),
    ]);
}

// ── Auth Gate for All Control, State & Mutation Endpoints ────────────────────

if (!$authenticated) {
    ptz_json_out([
        'ok'    => false,
        'error' => 'Invalid or missing API key',
        'code'  => 'UNAUTHORIZED',
    ], 401);
}

// ── Authenticated Endpoint Router ────────────────────────────────────────────

switch ($action) {
    case 'state': {
        $camStatus = ptz_camera_status();
        $connected = !empty($camStatus['ok']) && !empty($camStatus['connected']);
        ptz_json_out([
            'ok'             => true,
            'connected'      => $connected,
            'status'         => $camStatus,
            'presets'        => $config['presets'],
            'active_preset'  => (int) $config['active_preset'],
            'network'        => ptz_detect_network(),
            'settings'       => $config['settings'],
            'image_profiles' => $config['image_profiles'],
            'activity'       => ptz_activity_list(),
            'api_key'        => $config['api_key'],
            'auth_method'    => $authMethod,
            'server_time'    => gmdate('c'),
        ]);
    }

    case 'status': {
        $camStatus = ptz_camera_status();
        $camStatus['active_preset'] = (int) $config['active_preset'];
        $camStatus['invert_pt']     = !empty($config['settings']['invert_pt']);
        ptz_json_out($camStatus, !empty($camStatus['ok']) ? 200 : 503);
    }

    case 'devices': {
        $res = ptz_camera_devices();
        ptz_json_out($res, !empty($res['ok']) ? 200 : 503);
    }

    case 'move_start': {
        $vec = ptz_parse_pan_tilt($params);
        $pan  = $vec['pan'];
        $tilt = $vec['tilt'];
        $raw  = ptz_to_bool($params['raw'] ?? false, false);

        if (!$raw && !empty($config['settings']['invert_pt'])) {
            $pan  = -$pan;
            $tilt = -$tilt;
        }

        $res = ptz_camera_move_start($pan, $tilt);
        if (!empty($res['ok']) && ($pan !== 0 || $tilt !== 0)) {
            ptz_config_update(static function (array $cfg): array {
                $cfg['active_preset'] = 0;
                return $cfg;
            });
        }
        $detail = "Pan={$pan}, Tilt={$tilt}" . ($raw ? ' (raw)' : '');
        ptz_activity_log($source, 'move_start', $detail, !empty($res['ok']), $res['ms'] ?? 0);
        $res['pan']  = $pan;
        $res['tilt'] = $tilt;
        $res['active_preset'] = ($pan !== 0 || $tilt !== 0) ? 0 : (int) $config['active_preset'];
        ptz_json_out($res, !empty($res['ok']) ? 200 : 503);
    }

    case 'stop': {
        $res = ptz_camera_stop();
        ptz_activity_log($source, 'stop', 'Motors stopped', !empty($res['ok']), $res['ms'] ?? 0);
        ptz_json_out($res, !empty($res['ok']) ? 200 : 503);
    }

    case 'move_step': {
        $vec  = ptz_parse_pan_tilt($params);
        $pan  = $vec['pan'];
        $tilt = $vec['tilt'];
        $raw  = ptz_to_bool($params['raw'] ?? false, false);
        $ms   = isset($params['ms']) && is_numeric($params['ms'])
            ? ptz_clamp_int((int) $params['ms'], 40, 1500)
            : (int) ($config['settings']['step_ms'] ?? 120);

        if (!$raw && !empty($config['settings']['invert_pt'])) {
            $pan  = -$pan;
            $tilt = -$tilt;
        }

        $res = ptz_camera_move_step($pan, $tilt, $ms);
        if (!empty($res['ok']) && ($pan !== 0 || $tilt !== 0)) {
            ptz_config_update(static function (array $cfg): array {
                $cfg['active_preset'] = 0;
                return $cfg;
            });
        }
        $detail = "Step Pan={$pan}, Tilt={$tilt} ({$ms}ms)";
        ptz_activity_log($source, 'move_step', $detail, !empty($res['ok']), $res['ms'] ?? 0);
        $res['pan']     = $pan;
        $res['tilt']    = $tilt;
        $res['step_ms'] = $ms;
        $res['active_preset'] = ($pan !== 0 || $tilt !== 0) ? 0 : (int) $config['active_preset'];
        ptz_json_out($res, !empty($res['ok']) ? 200 : 503);
    }

    case 'zoom': {
        if (isset($params['value']) && is_numeric($params['value'])) {
            $val = ptz_clamp_int((int) $params['value'], 100, 1000);
            $res = ptz_camera_zoom_set($val);
            $mag = number_format($val / 100, 2);
            ptz_activity_log($source, 'zoom', "Zoom set to {$val} ({$mag}x)", !empty($res['ok']), $res['ms'] ?? 0);
            ptz_json_out($res, !empty($res['ok']) ? 200 : 503);
        }

        $delta = null;
        if (isset($params['delta']) && is_numeric($params['delta'])) {
            $delta = ptz_clamp_int((int) $params['delta'], -500, 500);
        } elseif (isset($params['dir']) || isset($params['direction'])) {
            $dir = strtolower(trim((string) ($params['dir'] ?? $params['direction'])));
            $step = (int) ($config['settings']['zoom_step'] ?? 45);
            if ($dir === 'in' || $dir === 'zoom_in' || $dir === '+') {
                $delta = $step;
            } elseif ($dir === 'out' || $dir === 'zoom_out' || $dir === '-') {
                $delta = -$step;
            }
        }

        if ($delta === null) {
            ptz_json_out(['ok' => false, 'error' => 'Provide zoom value (100..1000) or delta (-500..500)', 'code' => 'INVALID_PARAMS'], 400);
        }

        $res  = ptz_camera_zoom_step($delta);
        $sign = $delta >= 0 ? "+{$delta}" : (string) $delta;
        ptz_activity_log($source, 'zoom', "Zoom step {$sign}", !empty($res['ok']), $res['ms'] ?? 0);
        ptz_json_out($res, !empty($res['ok']) ? 200 : 503);
    }

    case 'home': {
        $res = ptz_camera_home();
        if (!empty($res['ok'])) {
            ptz_config_update(static function (array $cfg): array {
                $cfg['active_preset'] = 0;
                return $cfg;
            });
        }
        ptz_activity_log($source, 'home', 'Goto Home position', !empty($res['ok']), $res['ms'] ?? 0);
        $res['active_preset'] = 0;
        ptz_json_out($res, !empty($res['ok']) ? 200 : 503);
    }

    case 'preset': {
        $rawSlot = $params['slot'] ?? ($params['id'] ?? null);
        if (is_string($rawSlot) && strtolower(trim($rawSlot)) === 'home') {
            $res = ptz_camera_home();
            if (!empty($res['ok'])) {
                ptz_config_update(static function (array $cfg): array {
                    $cfg['active_preset'] = 0;
                    return $cfg;
                });
            }
            ptz_activity_log($source, 'home', 'Goto Home (via preset)', !empty($res['ok']), $res['ms'] ?? 0);
            $res['active_preset'] = 0;
            ptz_json_out($res, !empty($res['ok']) ? 200 : 503);
        }

        $slot = is_numeric($rawSlot) ? (int) $rawSlot : 0;
        if ($slot < 1 || $slot > 8) {
            ptz_json_out(['ok' => false, 'error' => 'Preset slot must be 1..8', 'code' => 'INVALID_SLOT'], 400);
        }

        $result = ptz_execute_preset_recall($slot, $config, $source, 'preset');
        ptz_json_out($result, !empty($result['ok']) ? 200 : 503);
    }

    case 'preset_save': {
        $rawSlot = $params['slot'] ?? ($params['id'] ?? null);
        $slot    = is_numeric($rawSlot) ? (int) $rawSlot : 0;
        if ($slot < 1 || $slot > 8) {
            ptz_json_out(['ok' => false, 'error' => 'Preset slot must be 1..8', 'code' => 'INVALID_SLOT'], 400);
        }

        $t0  = hrtime(true);
        $res = ptz_camera_preset_save($slot);
        if (empty($res['ok'])) {
            $ms = (int) round((hrtime(true) - $t0) / 1e6);
            ptz_activity_log($source, 'preset_save', "Save Preset {$slot} failed: " . ($res['error'] ?? 'error'), false, $ms);
            ptz_json_out($res, 503);
        }

        // Capture live zoom & image properties into preset metadata
        $camStatus     = ptz_camera_status();
        $zoomVal       = null;
        $imageSnapshot = null;
        if (!empty($camStatus['ok'])) {
            if (isset($camStatus['camera']['zoom']['value']) && is_numeric($camStatus['camera']['zoom']['value'])) {
                $zoomVal = ptz_clamp_int((int) $camStatus['camera']['zoom']['value'], 100, 1000);
            }
            $snap = ptz_camera_extract_image_snapshot($camStatus);
            if (!empty($snap)) {
                $imageSnapshot = $snap;
            }
        }

        $savedAt = gmdate('c');
        $updated = ptz_config_update(static function (array $cfg) use ($slot, $savedAt, $zoomVal, $imageSnapshot): array {
            foreach ($cfg['presets'] as &$p) {
                if ((int) ($p['slot'] ?? 0) === $slot) {
                    $p['saved']    = true;
                    $p['saved_at'] = $savedAt;
                    if ($zoomVal !== null) {
                        $p['zoom'] = $zoomVal;
                    }
                    if ($imageSnapshot !== null) {
                        $p['image'] = $imageSnapshot;
                    }
                    break;
                }
            }
            unset($p);
            $cfg['active_preset'] = $slot;
            return $cfg;
        });

        $preset = ptz_find_preset($updated['presets'], $slot);
        $name   = $preset['name'] ?? "Preset {$slot}";
        $ms     = (int) round((hrtime(true) - $t0) / 1e6);
        ptz_activity_log($source, 'preset_save', "Saved P{$slot}: {$name}", true, $ms);

        ptz_json_out([
            'ok'            => true,
            'slot'          => $slot,
            'preset'        => $preset,
            'presets'       => $updated['presets'],
            'active_preset' => $slot,
            'ms'            => $ms,
        ]);
    }

    case 'preset_meta': {
        $rawSlot = $params['slot'] ?? ($params['id'] ?? null);
        $slot    = is_numeric($rawSlot) ? (int) $rawSlot : 0;
        if ($slot < 1 || $slot > 8) {
            ptz_json_out(['ok' => false, 'error' => 'Preset slot must be 1..8', 'code' => 'INVALID_SLOT'], 400);
        }

        $hasThumb = array_key_exists('thumbnail', $params);
        $thumbVal = null;
        if ($hasThumb) {
            $thumbCheck = ptz_validate_thumbnail($params['thumbnail']);
            if (!$thumbCheck['ok']) {
                ptz_json_out(['ok' => false, 'error' => $thumbCheck['error'], 'code' => 'INVALID_THUMBNAIL'], 400);
            }
            $thumbVal = $thumbCheck['value'];
        }

        $updated = ptz_config_update(static function (array $cfg) use ($slot, $params, $hasThumb, $thumbVal): array {
            foreach ($cfg['presets'] as &$p) {
                if ((int) ($p['slot'] ?? 0) !== $slot) {
                    continue;
                }
                if (array_key_exists('name', $params) && is_string($params['name'])) {
                    $trimmed = trim($params['name']);
                    $p['name'] = $trimmed !== '' ? mb_substr($trimmed, 0, 40) : "Preset {$slot}";
                }
                if (array_key_exists('color', $params) && is_string($params['color'])) {
                    $c = trim($params['color']);
                    if (preg_match('/^#[0-9a-fA-F]{6}$/', $c)) {
                        $p['color'] = strtolower($c);
                    }
                }
                if (array_key_exists('hotkey', $params) && is_string($params['hotkey'])) {
                    $hk = trim($params['hotkey']);
                    $p['hotkey'] = $hk !== '' ? substr($hk, 0, 8) : (string) $slot;
                }
                if (array_key_exists('apply_image', $params)) {
                    $p['apply_image'] = ptz_to_bool($params['apply_image'], (bool) $p['apply_image']);
                }
                if ($hasThumb) {
                    $p['thumbnail'] = $thumbVal;
                }
                break;
            }
            unset($p);
            return $cfg;
        });

        $preset = ptz_find_preset($updated['presets'], $slot);
        ptz_activity_log($source, 'preset_meta', "Updated P{$slot}: " . ($preset['name'] ?? "Preset {$slot}"), true, 0);

        ptz_json_out([
            'ok'      => true,
            'slot'    => $slot,
            'preset'  => $preset,
            'presets' => $updated['presets'],
        ]);
    }

    case 'preset_cycle': {
        $dir = strtolower(trim((string) ($params['dir'] ?? ($params['direction'] ?? 'next'))));
        if (!in_array($dir, ['next', 'prev'], true)) {
            ptz_json_out(['ok' => false, 'error' => 'dir must be "next" or "prev"', 'code' => 'INVALID_DIR'], 400);
        }

        $savedOnly = ptz_to_bool($params['saved_only'] ?? false, false);
        $slots = [];
        if ($savedOnly) {
            foreach ($config['presets'] as $p) {
                if (!empty($p['saved'])) {
                    $slots[] = (int) $p['slot'];
                }
            }
        }
        if (empty($slots)) {
            $slots = [1, 2, 3, 4, 5, 6, 7, 8];
        }

        $cur = (int) $config['active_preset'];
        $idx = array_search($cur, $slots, true);
        if ($idx === false) {
            $targetSlot = ($dir === 'next') ? $slots[0] : $slots[count($slots) - 1];
        } else {
            $count      = count($slots);
            $nextIdx    = ($dir === 'next') ? (($idx + 1) % $count) : (($idx - 1 + $count) % $count);
            $targetSlot = $slots[$nextIdx];
        }

        $result        = ptz_execute_preset_recall($targetSlot, $config, $source, 'preset_cycle');
        $result['dir'] = $dir;
        ptz_json_out($result, !empty($result['ok']) ? 200 : 503);
    }

    case 'prop': {
        $name = (string) ($params['name'] ?? '');
        $canonical = ptz_camera_normalize_prop_name($name);
        if ($canonical === null) {
            ptz_json_out(['ok' => false, 'error' => "Invalid or unsupported property: {$name}", 'code' => 'INVALID_PROP'], 400);
        }

        $auto = null;
        if (array_key_exists('auto', $params) && $params['auto'] !== '' && $params['auto'] !== null) {
            $auto = ptz_to_bool($params['auto'], false) ? 1 : 0;
        }

        $value = null;
        if (isset($params['value']) && is_numeric($params['value'])) {
            $value = (int) $params['value'];
        } elseif ($auto !== null) {
            // Allow setting auto mode without passing value by keeping current hardware value
            $st  = ptz_camera_status();
            $src = $st['camera'][$canonical] ?? ($st['image'][$canonical] ?? null);
            $value = (is_array($src) && isset($src['value']) && is_numeric($src['value']))
                ? (int) $src['value']
                : 0;
        } else {
            ptz_json_out(['ok' => false, 'error' => 'Provide numeric value or auto=0|1', 'code' => 'INVALID_PARAMS'], 400);
        }

        $res = ptz_camera_set_prop($canonical, $value, $auto);
        $detail = "{$canonical}={$value}" . ($auto !== null ? " (auto={$auto})" : '');
        ptz_activity_log($source, 'prop', $detail, !empty($res['ok']), $res['ms'] ?? 0);
        ptz_json_out($res, !empty($res['ok']) ? 200 : 503);
    }

    case 'toggle': {
        $rawFeature = strtolower(trim((string) ($params['feature'] ?? ($params['name'] ?? ''))));
        $featureMap = [
            'autofocus'      => 'autofocus',
            'auto_focus'     => 'autofocus',
            'af'             => 'autofocus',
            'autoexposure'   => 'autoexposure',
            'auto_exposure'  => 'autoexposure',
            'ae'             => 'autoexposure',
            'autowb'         => 'autowb',
            'auto_wb'        => 'autowb',
            'awb'            => 'autowb',
            'white_balance'  => 'autowb',
            'backlight'      => 'backlight',
            'backlight_comp' => 'backlight',
            'blc'            => 'backlight',
            'low_light'      => 'low_light',
            'lowlight'       => 'low_light',
            'invert_pt'      => 'invert_pt',
            'invert'         => 'invert_pt',
        ];
        $feature = $featureMap[$rawFeature] ?? null;
        if ($feature === null) {
            ptz_json_out([
                'ok'    => false,
                'error' => 'Unsupported toggle feature. Use: autofocus, autoexposure, autowb, backlight, low_light, invert_pt',
                'code'  => 'INVALID_FEATURE',
            ], 400);
        }

        $t0 = hrtime(true);

        if ($feature === 'invert_pt') {
            $newVal  = false;
            $updated = ptz_config_update(static function (array $cfg) use (&$newVal): array {
                $newVal = empty($cfg['settings']['invert_pt']);
                $cfg['settings']['invert_pt'] = $newVal;
                return $cfg;
            });
            $ms = (int) round((hrtime(true) - $t0) / 1e6);
            ptz_activity_log($source, 'toggle', 'Ceiling Invert ' . ($newVal ? 'ON' : 'OFF'), true, $ms);
            ptz_json_out([
                'ok'       => true,
                'feature'  => 'invert_pt',
                'enabled'  => $newVal,
                'value'    => $newVal ? 1 : 0,
                'settings' => $updated['settings'],
                'ms'       => $ms,
            ]);
        }

        // Hardware toggles: query live camera status first and invert
        $st = ptz_camera_status();
        if (empty($st['ok']) || empty($st['connected'])) {
            $ms = (int) round((hrtime(true) - $t0) / 1e6);
            ptz_activity_log($source, 'toggle', "Toggle {$feature} failed: camera offline", false, $ms);
            ptz_json_out([
                'ok'    => false,
                'error' => $st['error'] ?? 'Camera not connected',
                'code'  => $st['code'] ?? 'CAMERA_OFFLINE',
                'ms'    => $ms,
            ], 503);
        }

        $propName   = '';
        $setValue   = 0;
        $setAuto    = null;
        $newEnabled = false;

        switch ($feature) {
            case 'autofocus': {
                $cur        = $st['camera']['focus'] ?? [];
                $newEnabled = empty($cur['auto']);
                $propName   = 'focus';
                $setValue   = (int) ($cur['value'] ?? ($cur['default'] ?? 0));
                $setAuto    = $newEnabled ? 1 : 0;
                break;
            }
            case 'autoexposure': {
                $cur        = $st['camera']['exposure'] ?? [];
                $newEnabled = empty($cur['auto']);
                $propName   = 'exposure';
                $setValue   = (int) ($cur['value'] ?? ($cur['default'] ?? -5));
                $setAuto    = $newEnabled ? 1 : 0;
                break;
            }
            case 'autowb': {
                $cur        = $st['image']['white_balance'] ?? [];
                $newEnabled = empty($cur['auto']);
                $propName   = 'white_balance';
                $setValue   = (int) ($cur['value'] ?? ($cur['default'] ?? 4000));
                $setAuto    = $newEnabled ? 1 : 0;
                break;
            }
            case 'backlight': {
                $cur        = $st['image']['backlight_comp'] ?? [];
                $newEnabled = ((int) ($cur['value'] ?? 0)) === 0;
                $propName   = 'backlight_comp';
                $setValue   = $newEnabled ? 1 : 0;
                $setAuto    = null;
                break;
            }
            case 'low_light': {
                $cur        = $st['camera']['low_light'] ?? [];
                $newEnabled = ((int) ($cur['value'] ?? 0)) === 0;
                $propName   = 'low_light';
                $setValue   = $newEnabled ? 1 : 0;
                $setAuto    = null;
                break;
            }
        }

        $res = ptz_camera_set_prop($propName, $setValue, $setAuto);
        $ms  = (int) round((hrtime(true) - $t0) / 1e6);
        ptz_activity_log($source, 'toggle', "{$feature} " . ($newEnabled ? 'ON' : 'OFF'), !empty($res['ok']), $ms);

        if (empty($res['ok'])) {
            $res['ms'] = $ms;
            ptz_json_out($res, 503);
        }

        ptz_json_out([
            'ok'      => true,
            'feature' => $feature,
            'prop'    => $propName,
            'enabled' => $newEnabled,
            'value'   => $setValue,
            'auto'    => $setAuto === null ? null : ($setAuto === 1),
            'ms'      => $ms,
        ]);
    }

    case 'reset_image': {
        $t0  = hrtime(true);
        $res = ptz_camera_reset_image();
        $ms  = (int) round((hrtime(true) - $t0) / 1e6);
        ptz_activity_log($source, 'reset_image', 'Reset image & optics to defaults', !empty($res['ok']), $ms);
        if (!empty($res['ok'])) {
            $res['status'] = ptz_camera_status();
        }
        $res['ms'] = $ms;
        ptz_json_out($res, !empty($res['ok']) ? 200 : 503);
    }

    case 'park': {
        $parkSlot = (int) ($config['settings']['park_preset'] ?? 0);
        if ($parkSlot >= 1 && $parkSlot <= 8) {
            $result         = ptz_execute_preset_recall($parkSlot, $config, $source, 'park');
            $result['mode'] = 'preset';
            ptz_json_out($result, !empty($result['ok']) ? 200 : 503);
        }

        $t0   = hrtime(true);
        $home = ptz_camera_home();
        $zoom = null;
        if (!empty($home['ok'])) {
            $zoom = ptz_camera_zoom_set(100);
            ptz_config_update(static function (array $cfg): array {
                $cfg['active_preset'] = 0;
                return $cfg;
            });
        }
        $ms = (int) round((hrtime(true) - $t0) / 1e6);
        ptz_activity_log($source, 'park', 'Privacy Park (Home + 1.0x)', !empty($home['ok']), $ms);

        if (empty($home['ok'])) {
            $home['ms'] = $ms;
            ptz_json_out($home, 503);
        }

        ptz_json_out([
            'ok'            => true,
            'mode'          => 'home',
            'active_preset' => 0,
            'zoom_reset'    => !empty($zoom['ok']),
            'ms'            => $ms,
        ]);
    }

    case 'profile_apply': {
        $id = trim((string) ($params['id'] ?? ''));
        if ($id === '') {
            ptz_json_out(['ok' => false, 'error' => 'Profile id is required', 'code' => 'INVALID_PARAMS'], 400);
        }

        $found = null;
        foreach ($config['image_profiles'] as $prof) {
            if (($prof['id'] ?? '') === $id) {
                $found = $prof;
                break;
            }
        }
        if ($found === null) {
            ptz_json_out(['ok' => false, 'error' => 'Image profile not found', 'code' => 'NOT_FOUND'], 404);
        }

        $t0      = hrtime(true);
        $applied = ptz_camera_apply_image_props(is_array($found['props'] ?? null) ? $found['props'] : []);
        $status  = ptz_camera_status();
        $ms      = (int) round((hrtime(true) - $t0) / 1e6);
        $errors  = is_array($applied['errors'] ?? null) ? $applied['errors'] : [];
        $ok      = !empty($applied['applied']) && empty($errors);

        $errorMsg = null;
        if (!$ok) {
            if (!empty($errors)) {
                $parts = [];
                foreach (array_slice($errors, 0, 3, true) as $propName => $msg) {
                    $parts[] = "{$propName} ({$msg})";
                }
                $extra = count($errors) > 3 ? ' +' . (count($errors) - 3) . ' more' : '';
                $prefix = !empty($applied['applied'])
                    ? "Partially applied profile \"{$found['name']}\"; failed: "
                    : "Failed to apply profile \"{$found['name']}\": ";
                $errorMsg = $prefix . implode(', ', $parts) . $extra;
            } else {
                $errorMsg = "Profile \"{$found['name']}\" has no applicable camera properties";
            }
        }

        ptz_activity_log(
            $source,
            'profile_apply',
            $ok ? "Applied profile: {$found['name']}" : ($errorMsg ?? "Failed profile: {$found['name']}"),
            $ok,
            $ms
        );

        $resp = [
            'ok'      => $ok,
            'profile' => $found,
            'applied' => $applied['applied'],
            'errors'  => $errors,
            'status'  => $status,
            'ms'      => $ms,
        ];
        if (!$ok && $errorMsg !== null) {
            $resp['error'] = $errorMsg;
            $resp['code']  = 'PROFILE_APPLY_FAILED';
        }

        ptz_json_out($resp, $ok ? 200 : 503);
    }

    case 'profile_save': {
        $name = trim((string) ($params['name'] ?? ''));
        if ($name === '') {
            ptz_json_out(['ok' => false, 'error' => 'Profile name is required', 'code' => 'INVALID_PARAMS'], 400);
        }
        $name = mb_substr($name, 0, 40);

        $props = null;
        if (isset($params['props']) && is_array($params['props'])) {
            $props = $params['props'];
        } else {
            $camStatus = ptz_camera_status();
            if (empty($camStatus['ok']) || empty($camStatus['connected'])) {
                ptz_json_out([
                    'ok'    => false,
                    'error' => $camStatus['error'] ?? 'Cannot snapshot profile while camera is offline',
                    'code'  => 'CAMERA_OFFLINE',
                ], 503);
            }
            $props = ptz_camera_extract_image_snapshot($camStatus);
        }

        if (empty($props)) {
            ptz_json_out(['ok' => false, 'error' => 'No camera image properties available to save', 'code' => 'EMPTY_PROPS'], 400);
        }

        $newProfile = [
            'id'         => 'custom_' . bin2hex(random_bytes(4)),
            'name'       => $name,
            'builtin'    => false,
            'created_at' => gmdate('c'),
            'props'      => $props,
        ];

        $updated = ptz_config_update(static function (array $cfg) use ($newProfile): array {
            $cfg['image_profiles'][] = $newProfile;
            return $cfg;
        });

        ptz_activity_log($source, 'profile_save', "Saved profile: {$name}", true, 0);
        ptz_json_out([
            'ok'             => true,
            'profile'        => $newProfile,
            'image_profiles' => $updated['image_profiles'],
        ]);
    }

    case 'profile_delete': {
        $id = trim((string) ($params['id'] ?? ''));
        if ($id === '') {
            ptz_json_out(['ok' => false, 'error' => 'Profile id is required', 'code' => 'INVALID_PARAMS'], 400);
        }

        $found = null;
        foreach ($config['image_profiles'] as $prof) {
            if (($prof['id'] ?? '') === $id) {
                $found = $prof;
                break;
            }
        }
        if ($found === null) {
            ptz_json_out(['ok' => false, 'error' => 'Profile not found', 'code' => 'NOT_FOUND'], 404);
        }
        if (!empty($found['builtin'])) {
            ptz_json_out(['ok' => false, 'error' => 'Built-in profiles cannot be deleted', 'code' => 'BUILTIN_PROTECTED'], 400);
        }

        $updated = ptz_config_update(static function (array $cfg) use ($id): array {
            $cfg['image_profiles'] = array_values(array_filter(
                $cfg['image_profiles'],
                static fn(array $p): bool => ($p['id'] ?? '') !== $id
            ));
            return $cfg;
        });

        ptz_activity_log($source, 'profile_delete', "Deleted profile: {$found['name']}", true, 0);
        ptz_json_out([
            'ok'             => true,
            'id'             => $id,
            'image_profiles' => $updated['image_profiles'],
        ]);
    }

    case 'settings_save': {
        $incoming = (isset($params['settings']) && is_array($params['settings']))
            ? $params['settings']
            : $params;

        $updated = ptz_config_update(static function (array $cfg) use ($incoming): array {
            $cfg['settings'] = ptz_sanitize_settings($cfg['settings'], $incoming);
            return $cfg;
        });

        ptz_activity_log($source, 'settings_save', 'Saved controller settings', true, 0);
        ptz_json_out([
            'ok'       => true,
            'settings' => $updated['settings'],
        ]);
    }

    case 'key_regenerate': {
        $newApiKey  = ptz_generate_hex_secret(16);
        $regenWeb   = ptz_to_bool($params['regenerate_web_token'] ?? false, false);
        $newWebTok  = $regenWeb ? ptz_generate_hex_secret(16) : null;

        ptz_config_update(static function (array $cfg) use ($newApiKey, $newWebTok): array {
            $cfg['api_key'] = $newApiKey;
            if ($newWebTok !== null) {
                $cfg['web_token'] = $newWebTok;
            }
            return $cfg;
        });

        ptz_activity_log($source, 'key_regenerate', 'Regenerated API key', true, 0);
        ptz_json_out([
            'ok'      => true,
            'api_key' => $newApiKey,
        ]);
    }

    case 'activity': {
        if (ptz_to_bool($params['clear'] ?? false, false)) {
            ptz_activity_clear();
            ptz_json_out([
                'ok'       => true,
                'cleared'  => true,
                'activity' => [],
            ]);
        }
        ptz_json_out([
            'ok'       => true,
            'activity' => ptz_activity_list(),
        ]);
    }

    case 'export': {
        $safe = ptz_config_export_safe($config);
        $inline = ptz_to_bool($params['inline'] ?? false, false);
        if (!$inline) {
            header('Content-Disposition: attachment; filename="ptz-pro2-config.json"');
        }
        http_response_code(200);
        echo json_encode($safe, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE) . "\n";
        exit;
    }

    case 'import': {
        $payload = null;
        if (isset($params['config']) && is_array($params['config'])) {
            $payload = $params['config'];
        } elseif (isset($params['data']) && is_array($params['data'])) {
            $payload = $params['data'];
        } elseif (isset($params['payload']) && is_string($params['payload'])) {
            $decoded = json_decode($params['payload'], true);
            if (is_array($decoded)) {
                $payload = $decoded;
            }
        } else {
            $payload = $params;
        }

        if (!is_array($payload) || (
            !isset($payload['presets']) && !isset($payload['settings']) && !isset($payload['image_profiles'])
        )) {
            ptz_json_out([
                'ok'    => false,
                'error' => 'Invalid import JSON: expected presets, settings, or image_profiles',
                'code'  => 'INVALID_IMPORT',
            ], 400);
        }

        // Validate preset thumbnails upfront so bad data is rejected cleanly
        if (isset($payload['presets']) && is_array($payload['presets'])) {
            foreach ($payload['presets'] as $p) {
                if (is_array($p) && array_key_exists('thumbnail', $p)) {
                    $chk = ptz_validate_thumbnail($p['thumbnail']);
                    if (!$chk['ok']) {
                        ptz_json_out(['ok' => false, 'error' => $chk['error'], 'code' => 'INVALID_THUMBNAIL'], 400);
                    }
                }
            }
        }

        $updated = ptz_config_update(static function (array $cfg) use ($payload): array {
            // NEVER overwrite secrets from an imported config!
            $merged = [
                'version'        => PTZ_CONFIG_VERSION,
                'api_key'        => $cfg['api_key'],
                'web_token'      => $cfg['web_token'],
                'active_preset'  => $cfg['active_preset'],
                'settings'       => isset($payload['settings']) && is_array($payload['settings'])
                    ? ptz_sanitize_settings($cfg['settings'], $payload['settings'])
                    : $cfg['settings'],
                'presets'        => isset($payload['presets']) && is_array($payload['presets'])
                    ? $payload['presets']
                    : $cfg['presets'],
                'image_profiles' => isset($payload['image_profiles']) && is_array($payload['image_profiles'])
                    ? $payload['image_profiles']
                    : $cfg['image_profiles'],
            ];
            return ptz_normalize_config($merged);
        });

        ptz_activity_log($source, 'import', 'Imported configuration backup', true, 0);
        ptz_json_out([
            'ok'             => true,
            'presets'        => $updated['presets'],
            'settings'       => $updated['settings'],
            'image_profiles' => $updated['image_profiles'],
            'active_preset'  => $updated['active_preset'],
        ]);
    }

    default: {
        ptz_json_out([
            'ok'    => false,
            'error' => "Unknown action: {$action}",
            'code'  => 'UNKNOWN_ACTION',
        ], 400);
    }
}
