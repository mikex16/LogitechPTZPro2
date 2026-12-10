<?php
declare(strict_types=1);

/**
 * Logitech PTZ Pro 2 — Broadcast Studio Web Control Panel
 * 100% Offline LAN Control Surface (Zero External CDNs)
 */

$cfg = [];
$network = null;

// Safely load backend helpers if present
if (is_file(__DIR__ . '/lib/config.php')) {
    try {
        require_once __DIR__ . '/lib/config.php';
        if (function_exists('ptz_config_load')) {
            $cfg = ptz_config_load();
        } elseif (function_exists('ptz_load_config')) {
            $cfg = ptz_load_config();
        } elseif (function_exists('load_config')) {
            $cfg = load_config();
        }
    } catch (Throwable $e) {
        $cfg = [];
    }
}

if (is_file(__DIR__ . '/lib/network.php')) {
    try {
        require_once __DIR__ . '/lib/network.php';
        if (function_exists('ptz_detect_network')) {
            $network = ptz_detect_network();
        } elseif (function_exists('detect_network')) {
            $network = detect_network();
        } elseif (function_exists('get_network_info')) {
            $network = get_network_info();
        }
    } catch (Throwable $e) {
        $network = null;
    }
}

// Fallback network discovery if lib/network.php is still being written
if (!is_array($network) || empty($network['primary_url'])) {
    $scheme = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off') ? 'https' : 'http';
    $port = (int)($_SERVER['SERVER_PORT'] ?? 80);
    $portPart = (($scheme === 'http' && $port !== 80) || ($scheme === 'https' && $port !== 443)) ? (':' . $port) : '';
    $scriptDir = rtrim(str_replace('\\', '/', dirname($_SERVER['SCRIPT_NAME'] ?? '/ptz/index.php')), '/');
    $basePath = ($scriptDir === '' ? '' : $scriptDir) . '/';
    $host = $_SERVER['HTTP_HOST'] ?? ('localhost' . $portPart);
    $hostNoPort = preg_replace('/:\d+$/', '', $host);

    $network = [
        'primary_ip' => $hostNoPort ?: '127.0.0.1',
        'primary_url' => $scheme . '://' . $host . $basePath,
        'api_url' => $scheme . '://' . $host . $basePath . 'api.php',
        'local_url' => $scheme . '://localhost' . $portPart . $basePath,
        'local_api_url' => $scheme . '://localhost' . $portPart . $basePath . 'api.php',
        'interfaces' => [
            [
                'name' => 'Current Host',
                'type' => 'lan',
                'ip' => $hostNoPort ?: '127.0.0.1',
                'url' => $scheme . '://' . $host . $basePath,
                'api_url' => $scheme . '://' . $host . $basePath . 'api.php',
            ],
            [
                'name' => 'Localhost',
                'type' => 'local',
                'ip' => '127.0.0.1',
                'url' => $scheme . '://localhost' . $portPart . $basePath,
                'api_url' => $scheme . '://localhost' . $portPart . $basePath . 'api.php',
            ],
        ],
    ];
}

// Inject ONLY non-secret bootstrap data (NEVER leak api_key into HTML!)
$requireWebKey = !empty($cfg['settings']['require_web_key']);
$webToken = (!$requireWebKey && !empty($cfg['web_token']) && is_string($cfg['web_token']))
    ? $cfg['web_token']
    : null;

$bootstrap = [
    'apiUrl' => './api.php',
    'webToken' => $webToken,
    'requireWebKey' => $requireWebKey,
    'network' => $network,
];

$cssVer = @filemtime(__DIR__ . '/assets/css/style.css') ?: time();
$qrVer  = @filemtime(__DIR__ . '/assets/js/qr.js') ?: time();
$appVer = @filemtime(__DIR__ . '/assets/js/app.js') ?: time();

$primaryUrl = (string)($network['primary_url'] ?? 'http://localhost/ptz/');
$primaryApiUrl = (string)($network['api_url'] ?? 'http://localhost/ptz/api.php');
$localApiUrl = (string)($network['local_api_url'] ?? 'http://localhost/ptz/api.php');
?>
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no">
    <meta name="theme-color" content="#0b0f14">
    <title>Logitech PTZ Pro 2 — Studio Control Surface</title>
    <link rel="stylesheet" href="./assets/css/style.css?v=<?= (int)$cssVer ?>">
</head>
<body>
    <!-- =====================================================================
         TOP STUDIO HEADER
         ===================================================================== -->
    <header class="studio-header">
        <div class="header-brand">
            <div class="brand-mark" aria-hidden="true">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/>
                    <circle cx="12" cy="13" r="4"/>
                </svg>
            </div>
            <div class="brand-title-wrap">
                <h1 class="brand-title">Logitech PTZ Pro 2</h1>
                <div class="brand-badges">
                    <span id="connTally" class="tally-pill">
                        <span class="tally-dot"></span>
                        <span id="connTallyText">CONNECTING...</span>
                    </span>
                    <span id="xuBadge" class="tally-pill xu-active hidden" title="Logitech UVC Extension Unit Hardware Presets Active">
                        XU HW Presets Active
                    </span>
                </div>
            </div>
        </div>

        <div class="header-network" title="Auto-detected LAN address for phones, tablets, and Stream Dock">
            <span class="net-label">LAN</span>
            <a id="lanUrlLink" class="net-url mono" href="<?= htmlspecialchars($primaryUrl, ENT_QUOTES, 'UTF-8') ?>" target="_blank" rel="noopener">
                <?= htmlspecialchars($primaryUrl, ENT_QUOTES, 'UTF-8') ?>
            </a>
            <button type="button" id="btnCopyLanUrl" class="btn btn-sm btn-pill" title="Copy LAN URL">Copy</button>
            <button type="button" id="btnOpenQr" class="btn btn-sm btn-cyan btn-pill" title="Open QR Code &amp; All Network IPs">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
                    <rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/>
                    <rect x="3" y="14" width="7" height="7"/><path d="M14 14h3v3h-3zM17 17h4v4h-4zM14 20h3"/>
                </svg>
                QR
            </button>
        </div>

        <div class="header-actions">
            <div class="active-tally-readout" title="Active Preset / Position Tally">
                <span class="tally-dot"></span>
                <span class="tally-tag">PGM</span>
                <span id="activeTallyName" class="tally-name mono">HOME</span>
            </div>
            <button type="button" id="btnOpenShortcuts" class="btn btn-sm" title="Keyboard Shortcuts (?)">
                <span class="kbd">?</span>
                <span>Keys</span>
            </button>
            <button type="button" id="btnJumpApi" class="btn btn-sm btn-cyan" title="Stream Dock Plugin &amp; REST API">
                Stream Dock &amp; API
            </button>
            <button type="button" id="btnRefresh" class="btn btn-sm btn-icon" title="Refresh Camera Telemetry">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                    <polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/>
                    <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/>
                </svg>
            </button>
        </div>
    </header>

    <!-- =====================================================================
         MAIN 3-COLUMN STUDIO WORKSPACE
         ===================================================================== -->
    <main class="studio-main">
        <!-- =================================================================
             LEFT DECK: LIVE PREVIEW (COLLAPSIBLE) + MANUAL PTZ + ZOOM
             ================================================================= -->
        <section class="studio-col studio-col-left" aria-label="Manual PTZ and Zoom Controls">

            <!-- Collapsible Live Preview (CLOSED BY DEFAULT so UVC stays free for OBS/Zoom) -->
            <div class="deck-card" id="previewCard">
                <div class="deck-header preview-header" id="previewHeaderToggle" role="button" tabindex="0" aria-expanded="false" aria-controls="previewBody">
                    <h2 class="deck-title">
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2" ry="2"/>
                        </svg>
                        Live Preview
                    </h2>
                    <div style="display:flex;align-items:center;gap:6px;">
                        <span id="previewStatusBadge" class="preview-status-badge">Preview Off — Camera free for OBS/Zoom</span>
                        <button type="button" id="btnTogglePreview" class="btn btn-sm">Open</button>
                    </div>
                </div>
                <div id="previewBody" class="preview-body hidden">
                    <div class="preview-stage">
                        <video id="previewVideo" autoplay playsinline muted></video>
                        <div id="previewPlaceholder" class="preview-placeholder">
                            <strong>Camera Stream Idle</strong>
                            <span>Start local preview to frame presets or capture thumbnails. Stop when switching to OBS/Zoom.</span>
                        </div>
                        <div class="preview-overlay">
                            <div id="overlayThirds" class="overlay-thirds hidden"></div>
                            <div id="overlayCrosshair" class="overlay-crosshair hidden"></div>
                        </div>
                    </div>
                    <div class="preview-controls">
                        <select id="previewDeviceSelect" class="studio-select" aria-label="Select video camera">
                            <option value="">Default Camera (PTZ Pro 2)</option>
                        </select>
                        <button type="button" id="btnPreviewStream" class="btn btn-sm btn-cyan">Start Preview</button>
                        <button type="button" id="btnToggleGrid" class="btn btn-sm" title="Toggle Rule of Thirds Grid">3x3 Grid</button>
                        <button type="button" id="btnToggleCrosshair" class="btn btn-sm" title="Toggle Center Crosshair">Crosshair</button>
                        <button type="button" id="btnCaptureThumb" class="btn btn-sm btn-emerald" disabled title="Save current frame as active preset thumbnail">
                            Capture Thumbnail
                        </button>
                    </div>
                </div>
            </div>

            <!-- Manual PTZ Controller -->
            <div class="deck-card" id="ptzDeck">
                <div class="deck-header">
                    <h2 class="deck-title">
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <polyline points="5 9 2 12 5 15"/><polyline points="9 5 12 2 15 5"/>
                            <polyline points="15 19 12 22 9 19"/><polyline points="19 9 22 12 19 15"/>
                            <line x1="2" y1="12" x2="22" y2="12"/><line x1="12" y1="2" x2="12" y2="22"/>
                        </svg>
                        Pan &amp; Tilt Control
                    </h2>
                    <span id="ptzMotionBadge" class="tally-pill mono">IDLE</span>
                </div>
                <div class="deck-body">
                    <div class="segmented" role="tablist" aria-label="PTZ Control Mode">
                        <button type="button" class="seg-btn active" data-ptz-mode="hold" role="tab" aria-selected="true">Hold-to-Move</button>
                        <button type="button" class="seg-btn" data-ptz-mode="step" role="tab" aria-selected="false">Step / Jog</button>
                        <button type="button" class="seg-btn" data-ptz-mode="joystick" role="tab" aria-selected="false">Joystick</button>
                    </div>

                    <!-- 8-Way D-Pad -->
                    <div id="dpadView" class="dpad-wrap">
                        <div class="dpad-grid" id="dpadGrid">
                            <button type="button" class="dpad-btn diag" data-pan="-1" data-tilt="1" aria-label="Pan Left Tilt Up">
                                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><line x1="17" y1="17" x2="7" y2="7"/><polyline points="7 16 7 7 16 7"/></svg>
                            </button>
                            <button type="button" class="dpad-btn" data-pan="0" data-tilt="1" aria-label="Tilt Up">
                                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="18 15 12 9 6 15"/></svg>
                                <span class="dpad-hint">W / ↑</span>
                            </button>
                            <button type="button" class="dpad-btn diag" data-pan="1" data-tilt="1" aria-label="Pan Right Tilt Up">
                                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><line x1="7" y1="17" x2="17" y2="7"/><polyline points="8 7 17 7 17 16"/></svg>
                            </button>

                            <button type="button" class="dpad-btn" data-pan="-1" data-tilt="0" aria-label="Pan Left">
                                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="15 18 9 12 15 6"/></svg>
                                <span class="dpad-hint">A / ←</span>
                            </button>
                            <button type="button" class="dpad-btn dpad-home" id="btnDpadHome" aria-label="Return Camera Home">
                                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg>
                                <span>HOME</span>
                            </button>
                            <button type="button" class="dpad-btn" data-pan="1" data-tilt="0" aria-label="Pan Right">
                                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="9 18 15 12 9 6"/></svg>
                                <span class="dpad-hint">D / →</span>
                            </button>

                            <button type="button" class="dpad-btn diag" data-pan="-1" data-tilt="-1" aria-label="Pan Left Tilt Down">
                                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><line x1="17" y1="7" x2="7" y2="17"/><polyline points="16 17 7 17 7 8"/></svg>
                            </button>
                            <button type="button" class="dpad-btn" data-pan="0" data-tilt="-1" aria-label="Tilt Down">
                                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="6 9 12 15 18 9"/></svg>
                                <span class="dpad-hint">S / ↓</span>
                            </button>
                            <button type="button" class="dpad-btn diag" data-pan="1" data-tilt="-1" aria-label="Pan Right Tilt Down">
                                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><line x1="7" y1="7" x2="17" y2="17"/><polyline points="17 8 17 17 8 17"/></svg>
                            </button>
                        </div>
                    </div>

                    <!-- Virtual Analog Joystick -->
                    <div id="joystickView" class="joystick-wrap hidden">
                        <div class="joystick-pad" id="joystickPad" aria-label="Virtual PTZ Analog Joystick">
                            <div class="joystick-rings"></div>
                            <div class="joystick-axes"></div>
                            <svg class="joystick-vector" viewBox="0 0 214 214">
                                <line id="joystickVectorLine" x1="107" y1="107" x2="107" y2="107" stroke="#22d3ee" stroke-width="2.5" stroke-linecap="round" opacity="0"/>
                            </svg>
                            <div class="joystick-puck" id="joystickPuck"></div>
                        </div>
                        <div class="joystick-readout mono" id="joystickTelemetry">PAN 0 &nbsp;|&nbsp; TILT 0 &nbsp;|&nbsp; DRAG TO STEER</div>
                    </div>

                    <!-- Step Speed, Ceiling Invert, Emergency Stop -->
                    <div class="ptz-options-row">
                        <div class="inline-field">
                            <span class="field-label">Step Pulse</span>
                            <div class="segmented" id="stepSpeedGroup" style="width:205px;">
                                <button type="button" class="seg-btn" data-step-ms="70">Fine 70ms</button>
                                <button type="button" class="seg-btn active" data-step-ms="140">Norm 140ms</button>
                                <button type="button" class="seg-btn" data-step-ms="280">Fast 280ms</button>
                            </div>
                        </div>
                        <div class="inline-field">
                            <span class="field-label">Ceiling / Inverted Mount</span>
                            <label class="switch">
                                <input type="checkbox" id="chkInvertPt">
                                <span class="switch-track"></span>
                            </label>
                        </div>
                        <button type="button" id="btnEmergencyStop" class="btn-stop-emergency">
                            STOP MOTORS <span class="kbd" style="margin-left:6px;background:rgba(0,0,0,0.35);border-color:rgba(255,255,255,0.35);color:#fff;">Space</span>
                        </button>
                    </div>
                </div>
            </div>

            <!-- Optical Zoom Deck -->
            <div class="deck-card" id="zoomDeck">
                <div class="deck-header">
                    <h2 class="deck-title">
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>
                            <line x1="11" y1="8" x2="11" y2="14"/><line x1="8" y1="11" x2="14" y2="11"/>
                        </svg>
                        Optical Zoom (10x)
                    </h2>
                    <span id="zoomReadout" class="zoom-header-val mono">1.00x</span>
                </div>
                <div class="deck-body">
                    <div class="zoom-controls-row">
                        <button type="button" id="btnZoomOut" class="zoom-step-btn" title="Zoom Out (Q or -)" aria-label="Zoom Out">&minus;</button>
                        <input type="range" id="zoomSlider" class="studio-slider" min="100" max="1000" step="5" value="100" aria-label="Optical Zoom">
                        <button type="button" id="btnZoomIn" class="zoom-step-btn" title="Zoom In (E or +)" aria-label="Zoom In">+</button>
                    </div>
                    <div class="zoom-chips" id="zoomChips">
                        <button type="button" class="chip-btn" data-zoom="100">1x</button>
                        <button type="button" class="chip-btn" data-zoom="200">2x</button>
                        <button type="button" class="chip-btn" data-zoom="300">3x</button>
                        <button type="button" class="chip-btn" data-zoom="500">5x</button>
                        <button type="button" class="chip-btn" data-zoom="800">8x</button>
                        <button type="button" class="chip-btn" data-zoom="1000">10x</button>
                    </div>
                </div>
            </div>
        </section>

        <!-- =================================================================
             CENTER PRIMARY DECK: HARDWARE PRESETS 1–8 + HOME / PARK
             ================================================================= -->
        <section class="studio-col studio-col-center" aria-label="Camera Presets">
            <div class="deck-card">
                <div class="deck-header preset-toolbar">
                    <h2 class="deck-title">
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/>
                            <rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>
                        </svg>
                        Hardware Presets (1–8)
                    </h2>
                    <div class="segmented" style="width:236px;" role="tablist" aria-label="Preset Interaction Mode">
                        <button type="button" id="btnModeRecall" class="seg-btn active-emerald" data-preset-mode="recall">Recall Mode</button>
                        <button type="button" id="btnModeSave" class="seg-btn" data-preset-mode="save">Save / Program</button>
                    </div>
                </div>

                <div class="deck-body">
                    <div id="presetModeBanner" class="preset-mode-banner">
                        <span id="presetModeBannerText"><strong>RECALL READY</strong> — Click any card or press <span class="kbd">1</span>–<span class="kbd">8</span> to recall. Hold <span class="kbd">Shift</span> + Click to save.</span>
                    </div>

                    <div class="preset-quick-bar">
                        <button type="button" id="btnPresetHome" class="btn btn-cyan">
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>
                            HOME <span class="kbd">H</span>
                        </button>
                        <button type="button" id="btnPresetPark" class="btn btn-amber">
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
                            PARK <span class="kbd">P</span>
                        </button>
                        <button type="button" id="btnPresetPrev" class="btn">
                            &lsaquo; Prev <span class="kbd">[</span>
                        </button>
                        <button type="button" id="btnPresetNext" class="btn">
                            Next &rsaquo; <span class="kbd">]</span>
                        </button>
                    </div>

                    <!-- 8 Tactile Preset Cards Grid -->
                    <div id="presetsGrid" class="presets-grid">
                        <?php for ($slot = 1; $slot <= 8; $slot++): ?>
                        <div class="preset-card" data-slot="<?= $slot ?>" tabindex="0" role="button" aria-label="Preset <?= $slot ?>">
                            <span class="preset-accent-bar"></span>
                            <div class="preset-card-top">
                                <div class="preset-slot-group">
                                    <span class="preset-num">P<?= $slot ?></span>
                                    <span class="kbd"><?= $slot ?></span>
                                </div>
                                <button type="button" class="preset-edit-btn" data-edit-slot="<?= $slot ?>" title="Edit Preset <?= $slot ?>" aria-label="Edit Preset <?= $slot ?>">&#9998;</button>
                            </div>
                            <div class="preset-name">Preset <?= $slot ?></div>
                            <div class="preset-card-bottom">
                                <span class="preset-state-tag">Ready</span>
                            </div>
                        </div>
                        <?php endfor; ?>
                    </div>
                </div>
            </div>
        </section>

        <!-- =================================================================
             RIGHT TABBED STUDIO PANEL (4 TABS)
             ================================================================= -->
        <aside class="studio-col studio-col-right" aria-label="Studio Settings and Tools">
            <div class="deck-card">
                <div class="studio-tabs" role="tablist">
                    <button type="button" class="tab-btn active" data-tab="optics" role="tab" aria-selected="true" title="Optics &amp; Image">Optics</button>
                    <button type="button" class="tab-btn" data-tab="patrol" role="tab" aria-selected="false" title="Auto-Patrol Tour">Patrol</button>
                    <button type="button" class="tab-btn" data-tab="api" role="tab" aria-selected="false" title="Stream Dock &amp; API">Stream Dock</button>
                    <button type="button" class="tab-btn" data-tab="activity" role="tab" aria-selected="false" title="Activity Log">Activity</button>
                </div>

                <!-- TAB 1: OPTICS & IMAGE -->
                <div id="tab-optics" class="tab-panel active" role="tabpanel">
                    <div class="section-subhead">
                        <span>Optics &amp; Exposure</span>
                        <span class="mono" style="font-size:10px;color:var(--text-muted);">UVC Hardware</span>
                    </div>

                    <!-- Focus -->
                    <div class="control-row">
                        <div class="control-row-head">
                            <span class="control-label">Focus <span class="kbd">F</span></span>
                            <div class="control-meta">
                                <button type="button" id="btnAutoFocus" class="auto-pill on" data-auto-prop="focus">Auto</button>
                                <span id="valFocus" class="control-val">0</span>
                            </div>
                        </div>
                        <input type="range" id="sliderFocus" class="studio-slider" data-prop="focus" min="0" max="255" step="5" value="0">
                    </div>

                    <!-- Exposure -->
                    <div class="control-row">
                        <div class="control-row-head">
                            <span class="control-label">Exposure</span>
                            <div class="control-meta">
                                <button type="button" id="btnAutoExposure" class="auto-pill on" data-auto-prop="exposure">Auto</button>
                                <span id="valExposure" class="control-val">-5</span>
                            </div>
                        </div>
                        <input type="range" id="sliderExposure" class="studio-slider" data-prop="exposure" min="-11" max="-2" step="1" value="-5">
                    </div>

                    <!-- Low-Light Priority -->
                    <div class="toggle-line">
                        <span class="control-label">Low-Light Priority</span>
                        <label class="switch">
                            <input type="checkbox" id="chkLowLight">
                            <span class="switch-track"></span>
                        </label>
                    </div>

                    <!-- White Balance -->
                    <div class="control-row">
                        <div class="control-row-head">
                            <span class="control-label">White Balance</span>
                            <div class="control-meta">
                                <button type="button" id="btnAutoWb" class="auto-pill on" data-auto-prop="white_balance">Auto</button>
                                <span id="valWb" class="control-val">4000K</span>
                            </div>
                        </div>
                        <input type="range" id="sliderWb" class="studio-slider" data-prop="white_balance" min="2000" max="7500" step="50" value="4000">
                        <div class="kelvin-chips" id="kelvinChips">
                            <button type="button" class="chip-btn" data-wb="3200">3200K</button>
                            <button type="button" class="chip-btn" data-wb="4000">4000K</button>
                            <button type="button" class="chip-btn" data-wb="5600">5600K</button>
                            <button type="button" class="chip-btn" data-wb="6500">6500K</button>
                        </div>
                    </div>

                    <div class="section-subhead">
                        <span>Video ProcAmp</span>
                    </div>

                    <!-- Brightness -->
                    <div class="control-row">
                        <div class="control-row-head">
                            <span class="control-label">Brightness</span>
                            <span id="valBrightness" class="control-val">128</span>
                        </div>
                        <input type="range" id="sliderBrightness" class="studio-slider" data-prop="brightness" min="0" max="255" step="1" value="128">
                    </div>

                    <!-- Contrast -->
                    <div class="control-row">
                        <div class="control-row-head">
                            <span class="control-label">Contrast</span>
                            <span id="valContrast" class="control-val">128</span>
                        </div>
                        <input type="range" id="sliderContrast" class="studio-slider" data-prop="contrast" min="0" max="255" step="1" value="128">
                    </div>

                    <!-- Saturation -->
                    <div class="control-row">
                        <div class="control-row-head">
                            <span class="control-label">Saturation</span>
                            <span id="valSaturation" class="control-val">128</span>
                        </div>
                        <input type="range" id="sliderSaturation" class="studio-slider" data-prop="saturation" min="0" max="255" step="1" value="128">
                    </div>

                    <!-- Sharpness -->
                    <div class="control-row">
                        <div class="control-row-head">
                            <span class="control-label">Sharpness</span>
                            <span id="valSharpness" class="control-val">128</span>
                        </div>
                        <input type="range" id="sliderSharpness" class="studio-slider" data-prop="sharpness" min="0" max="255" step="1" value="128">
                    </div>

                    <!-- Gain -->
                    <div class="control-row">
                        <div class="control-row-head">
                            <span class="control-label">Gain</span>
                            <span id="valGain" class="control-val">0</span>
                        </div>
                        <input type="range" id="sliderGain" class="studio-slider" data-prop="gain" min="0" max="255" step="1" value="0">
                    </div>

                    <!-- Backlight Comp -->
                    <div class="toggle-line">
                        <span class="control-label">Backlight Compensation</span>
                        <label class="switch">
                            <input type="checkbox" id="chkBacklight">
                            <span class="switch-track"></span>
                        </label>
                    </div>

                    <div class="section-subhead">
                        <span>Image Profiles</span>
                    </div>

                    <div id="profilesList" class="profiles-list"></div>

                    <div class="input-group" style="margin-bottom:12px;">
                        <input type="text" id="inputNewProfileName" class="studio-input" placeholder="Save current look as..." maxlength="40">
                        <button type="button" id="btnSaveProfile" class="btn btn-cyan">Save</button>
                    </div>

                    <button type="button" id="btnResetImage" class="btn btn-danger" style="width:100%;">
                        Reset Optics &amp; Image to Factory Defaults
                    </button>
                </div>

                <!-- TAB 2: AUTO-PATROL (TOUR) -->
                <div id="tab-patrol" class="tab-panel" role="tabpanel">
                    <div class="section-subhead">
                        <span>Select Tour Presets</span>
                        <span id="patrolSelectedCount" class="mono">3 selected</span>
                    </div>

                    <div id="patrolSlotsGrid" class="patrol-slots-grid"></div>

                    <div class="control-row">
                        <div class="control-row-head">
                            <span class="control-label">Dwell Time per Preset</span>
                            <span id="valPatrolDwell" class="control-val">8s</span>
                        </div>
                        <input type="range" id="sliderPatrolDwell" class="studio-slider" min="3" max="60" step="1" value="8">
                    </div>

                    <div class="toggle-line">
                        <span class="control-label">Loop Tour Continuously</span>
                        <label class="switch">
                            <input type="checkbox" id="chkPatrolLoop" checked>
                            <span class="switch-track"></span>
                        </label>
                    </div>

                    <div class="patrol-status-box">
                        <div class="patrol-status-top">
                            <span id="patrolStatusText" style="font-weight:600;color:var(--text-primary);">Patrol Idle</span>
                            <span id="patrolCountdown" class="mono" style="color:var(--cyan-bright);">--</span>
                        </div>
                        <div class="patrol-progress-track">
                            <div id="patrolProgressFill" class="patrol-progress-fill"></div>
                        </div>
                    </div>

                    <div class="patrol-actions">
                        <button type="button" id="btnPatrolStart" class="btn btn-emerald">Start</button>
                        <button type="button" id="btnPatrolPause" class="btn btn-amber" disabled>Pause</button>
                        <button type="button" id="btnPatrolStop" class="btn btn-danger" disabled>Stop</button>
                    </div>
                </div>

                <!-- TAB 3: STREAM DOCK & API -->
                <div id="tab-api" class="tab-panel" role="tabpanel">
                    <div class="section-subhead">
                        <span>Auto-Detected Endpoints</span>
                    </div>

                    <div class="endpoint-box">
                        <span class="endpoint-label">LAN API URL (Remote PC / Companion / Mobile)</span>
                        <div class="input-group">
                            <input type="text" id="apiLanEndpoint" class="studio-input mono" readonly value="<?= htmlspecialchars($primaryApiUrl, ENT_QUOTES, 'UTF-8') ?>">
                            <button type="button" class="btn btn-sm" data-copy-input="apiLanEndpoint">Copy</button>
                        </div>
                    </div>

                    <div class="endpoint-box">
                        <span class="endpoint-label">Localhost API URL (Same-PC Stream Dock)</span>
                        <div class="input-group">
                            <input type="text" id="apiLocalEndpoint" class="studio-input mono" readonly value="<?= htmlspecialchars($localApiUrl, ENT_QUOTES, 'UTF-8') ?>">
                            <button type="button" class="btn btn-sm" data-copy-input="apiLocalEndpoint">Copy</button>
                        </div>
                    </div>

                    <div class="endpoint-box">
                        <span class="endpoint-label">API Security Key</span>
                        <div class="input-group">
                            <input type="password" id="apiKeyInput" class="studio-input mono" readonly value="" placeholder="Loading...">
                            <button type="button" id="btnToggleApiKey" class="btn btn-sm">Show</button>
                            <button type="button" id="btnCopyApiKey" class="btn btn-sm btn-cyan">Copy</button>
                        </div>
                        <div style="display:flex;justify-content:flex-end;margin-top:4px;">
                            <button type="button" id="btnRegenApiKey" class="btn btn-sm btn-danger">Regenerate Key</button>
                        </div>
                    </div>

                    <div class="toggle-line" style="margin-top:8px;">
                        <div>
                            <div class="control-label">Require API Key for Web UI</div>
                            <div style="font-size:11px;color:var(--text-muted);">Prompt LAN browsers to enter API key before control</div>
                        </div>
                        <label class="switch">
                            <input type="checkbox" id="chkRequireWebKey">
                            <span class="switch-track"></span>
                        </label>
                    </div>

                    <div class="section-subhead">
                        <span>Hardware &amp; Desktop Integrations</span>
                    </div>

                    <div class="info-card">
                        <h4>
                            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="var(--cyan-bright)" stroke-width="2">
                                <rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/>
                            </svg>
                            Mirabox / Ajazz Stream Dock Plugin
                        </h4>
                        <p>Native plugin with live tally icons for Presets, Hold-to-Move Pan/Tilt/Zoom, and Quick Actions.</p>
                        <div style="margin:10px 0;">
                            <a href="./download-plugin.php" class="btn btn-cyan-solid" style="width:100%;">
                                Download Stream Dock Plugin (.zip)
                            </a>
                        </div>
                        <ol>
                            <li>Extract ZIP and run <code class="mono">install-streamdock-plugin.bat</code>.</li>
                            <li>Fully quit and restart Stream Dock software.</li>
                            <li>Drag <strong>Logitech PTZ Pro 2</strong> actions onto keys, paste your API Key, and click <em>Test Connection</em>.</li>
                        </ol>
                    </div>

                    <div class="info-card">
                        <h4>
                            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="var(--emerald-bright)" stroke-width="2">
                                <rect x="2" y="6" width="20" height="12" rx="2"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M8 14h8"/>
                            </svg>
                            Desktop Global Hotkeys (System-Wide)
                        </h4>
                        <p>Run <code class="mono">desktop\Launch-PTZ-Desktop.bat</code> on this Windows host to control presets, pan/tilt, and zoom via <code class="mono">Ctrl+Alt</code> hotkeys even while OBS, Zoom, or PowerPoint is in focus.</p>
                    </div>

                    <div class="section-subhead">
                        <span>cURL / Webhook / Companion</span>
                    </div>

                    <div class="curl-item">
                        <div class="curl-head">
                            <span>Recall Preset 1</span>
                            <button type="button" class="btn btn-sm" data-copy-code="curlPreset1">Copy</button>
                        </div>
                        <pre id="curlPreset1" class="code-block"></pre>
                    </div>

                    <div class="curl-item">
                        <div class="curl-head">
                            <span>Goto Home</span>
                            <button type="button" class="btn btn-sm" data-copy-code="curlHome">Copy</button>
                        </div>
                        <pre id="curlHome" class="code-block"></pre>
                    </div>

                    <div class="curl-item">
                        <div class="curl-head">
                            <span>Step Pan Right (140ms)</span>
                            <button type="button" class="btn btn-sm" data-copy-code="curlPan">Copy</button>
                        </div>
                        <pre id="curlPan" class="code-block"></pre>
                    </div>

                    <div class="curl-item">
                        <div class="curl-head">
                            <span>Optical Zoom 3.0x</span>
                            <button type="button" class="btn btn-sm" data-copy-code="curlZoom">Copy</button>
                        </div>
                        <pre id="curlZoom" class="code-block"></pre>
                    </div>

                    <div class="section-subhead">
                        <span>Configuration Backup</span>
                    </div>
                    <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
                        <button type="button" id="btnExportConfig" class="btn">Export Config (.json)</button>
                        <button type="button" id="btnImportConfig" class="btn">Import Config (.json)</button>
                        <input type="file" id="importFileInput" accept=".json,application/json" class="hidden">
                    </div>
                </div>

                <!-- TAB 4: ACTIVITY LOG -->
                <div id="tab-activity" class="tab-panel" role="tabpanel">
                    <div class="section-subhead" style="margin-top:0;">
                        <span>Recent Commands</span>
                        <div style="display:flex;gap:6px;">
                            <button type="button" id="btnRefreshActivity" class="btn btn-sm">Refresh</button>
                            <button type="button" id="btnClearActivity" class="btn btn-sm btn-danger">Clear</button>
                        </div>
                    </div>
                    <div id="activityList" class="activity-list">
                        <div style="text-align:center;color:var(--text-muted);padding:24px 8px;font-size:12px;">
                            No commands logged yet.
                        </div>
                    </div>
                </div>
            </div>
        </aside>
    </main>

    <!-- =====================================================================
         MODAL: QR CODE & AUTO-DETECTED NETWORK INTERFACES
         ===================================================================== -->
    <div id="modalQr" class="modal-backdrop hidden" role="dialog" aria-modal="true" aria-labelledby="modalQrTitle">
        <div class="modal-card">
            <div class="modal-header">
                <h3 id="modalQrTitle" class="modal-title">Mobile &amp; Tablet LAN Access</h3>
                <button type="button" class="btn btn-sm btn-icon" data-close-modal="modalQr" aria-label="Close">&times;</button>
            </div>
            <div class="modal-body">
                <div class="qr-stage">
                    <div id="qrSvgContainer" class="qr-svg-wrap" aria-label="Offline QR Code"></div>
                    <div id="qrActiveUrl" class="mono" style="font-size:13px;color:var(--cyan-bright);word-break:break-all;text-align:center;"></div>
                    <button type="button" id="btnCopyQrUrl" class="btn btn-sm btn-cyan">Copy Selected URL</button>
                </div>
                <div>
                    <div class="endpoint-label" style="margin-bottom:6px;">Detected Network Interfaces (Click to switch QR)</div>
                    <div id="qrNetworkList" class="net-list"></div>
                </div>
            </div>
            <div class="modal-footer">
                <button type="button" class="btn" data-close-modal="modalQr">Close</button>
            </div>
        </div>
    </div>

    <!-- =====================================================================
         MODAL: EDIT PRESET METADATA
         ===================================================================== -->
    <div id="modalEditPreset" class="modal-backdrop hidden" role="dialog" aria-modal="true" aria-labelledby="modalEditPresetTitle">
        <div class="modal-card">
            <div class="modal-header">
                <h3 id="modalEditPresetTitle" class="modal-title">Edit Preset</h3>
                <button type="button" class="btn btn-sm btn-icon" data-close-modal="modalEditPreset" aria-label="Close">&times;</button>
            </div>
            <form id="formEditPreset">
                <input type="hidden" id="editPresetSlot">
                <div class="modal-body">
                    <div>
                        <label for="editPresetName" class="endpoint-label" style="display:block;margin-bottom:5px;">Preset Name</label>
                        <input type="text" id="editPresetName" class="studio-input" maxlength="40" required placeholder="e.g., Wide Shot, Podium, Whiteboard">
                    </div>

                    <div>
                        <span class="endpoint-label" style="display:block;margin-bottom:6px;">Accent Color</span>
                        <div class="color-swatches" id="editColorSwatches">
                            <button type="button" class="color-swatch" data-color="#06b6d4" style="background:#06b6d4" title="Cyan"></button>
                            <button type="button" class="color-swatch" data-color="#10b981" style="background:#10b981" title="Emerald"></button>
                            <button type="button" class="color-swatch" data-color="#3b82f6" style="background:#3b82f6" title="Blue"></button>
                            <button type="button" class="color-swatch" data-color="#8b5cf6" style="background:#8b5cf6" title="Violet"></button>
                            <button type="button" class="color-swatch" data-color="#ec4899" style="background:#ec4899" title="Pink"></button>
                            <button type="button" class="color-swatch" data-color="#f59e0b" style="background:#f59e0b" title="Amber"></button>
                            <button type="button" class="color-swatch" data-color="#ef4444" style="background:#ef4444" title="Crimson"></button>
                            <button type="button" class="color-swatch" data-color="#94a3b8" style="background:#94a3b8" title="Slate"></button>
                            <input type="color" id="editPresetColor" value="#06b6d4" style="width:32px;height:28px;border:none;background:none;cursor:pointer;" title="Custom color">
                        </div>
                    </div>

                    <div>
                        <label for="editPresetHotkey" class="endpoint-label" style="display:block;margin-bottom:5px;">Keyboard Hotkey</label>
                        <select id="editPresetHotkey" class="studio-select mono">
                            <option value="1">1</option>
                            <option value="2">2</option>
                            <option value="3">3</option>
                            <option value="4">4</option>
                            <option value="5">5</option>
                            <option value="6">6</option>
                            <option value="7">7</option>
                            <option value="8">8</option>
                        </select>
                    </div>

                    <div class="toggle-line" style="margin-bottom:0;">
                        <div>
                            <div class="control-label">Restore Image Settings on Recall</div>
                            <div style="font-size:11px;color:var(--text-muted);">Also restore saved zoom, exposure, white balance &amp; color values</div>
                        </div>
                        <label class="switch">
                            <input type="checkbox" id="editPresetApplyImage">
                            <span class="switch-track"></span>
                        </label>
                    </div>

                    <div id="editThumbRow" class="hidden" style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 10px;background:var(--bg-elevated);border-radius:var(--radius-sm);border:1px solid var(--border-subtle);">
                        <div style="display:flex;align-items:center;gap:10px;">
                            <img id="editThumbPreview" alt="Preset thumbnail" style="width:68px;height:38px;object-fit:cover;border-radius:4px;border:1px solid var(--border-default);">
                            <span style="font-size:12px;color:var(--text-secondary);">Saved Preview Thumbnail</span>
                        </div>
                        <button type="button" id="btnClearPresetThumb" class="btn btn-sm btn-danger">Clear</button>
                    </div>
                </div>
                <div class="modal-footer">
                    <button type="button" id="btnModalSavePosition" class="btn btn-amber" style="margin-right:auto;">Save Current Position</button>
                    <button type="button" class="btn" data-close-modal="modalEditPreset">Cancel</button>
                    <button type="submit" class="btn btn-cyan-solid">Save Changes</button>
                </div>
            </form>
        </div>
    </div>

    <!-- =====================================================================
         MODAL: KEYBOARD SHORTCUTS CHEAT SHEET
         ===================================================================== -->
    <div id="modalShortcuts" class="modal-backdrop hidden" role="dialog" aria-modal="true" aria-labelledby="modalShortcutsTitle">
        <div class="modal-card modal-wide">
            <div class="modal-header">
                <h3 id="modalShortcutsTitle" class="modal-title">Desktop Keyboard Shortcuts</h3>
                <button type="button" class="btn btn-sm btn-icon" data-close-modal="modalShortcuts" aria-label="Close">&times;</button>
            </div>
            <div class="modal-body">
                <p style="margin:0;font-size:12px;color:var(--text-secondary);">
                    Shortcuts automatically disable while typing inside input fields. Pan/Tilt keys respect your active <strong>Hold-to-Move</strong> or <strong>Step / Jog</strong> mode.
                </p>
                <div class="shortcuts-grid">
                    <div class="shortcut-row">
                        <span>Pan / Tilt Camera</span>
                        <span class="shortcut-keys"><span class="kbd">W</span><span class="kbd">A</span><span class="kbd">S</span><span class="kbd">D</span> or <span class="kbd">Arrows</span></span>
                    </div>
                    <div class="shortcut-row">
                        <span>Optical Zoom Out / In</span>
                        <span class="shortcut-keys"><span class="kbd">Q</span>/<span class="kbd">E</span> or <span class="kbd">-</span>/<span class="kbd">+</span></span>
                    </div>
                    <div class="shortcut-row">
                        <span>Recall Preset 1–8</span>
                        <span class="shortcut-keys"><span class="kbd">1</span> – <span class="kbd">8</span></span>
                    </div>
                    <div class="shortcut-row">
                        <span>Save to Preset 1–8</span>
                        <span class="shortcut-keys"><span class="kbd">Shift</span> + <span class="kbd">1</span>–<span class="kbd">8</span></span>
                    </div>
                    <div class="shortcut-row">
                        <span>Goto Home Position</span>
                        <span class="shortcut-keys"><span class="kbd">H</span> or <span class="kbd">0</span></span>
                    </div>
                    <div class="shortcut-row">
                        <span>Privacy Park</span>
                        <span class="shortcut-keys"><span class="kbd">P</span></span>
                    </div>
                    <div class="shortcut-row">
                        <span>Emergency Stop Motors</span>
                        <span class="shortcut-keys"><span class="kbd">Space</span></span>
                    </div>
                    <div class="shortcut-row">
                        <span>Toggle Auto-Focus</span>
                        <span class="shortcut-keys"><span class="kbd">F</span></span>
                    </div>
                    <div class="shortcut-row">
                        <span>Previous / Next Preset</span>
                        <span class="shortcut-keys"><span class="kbd">[</span> / <span class="kbd">]</span></span>
                    </div>
                    <div class="shortcut-row">
                        <span>Toggle This Cheat Sheet</span>
                        <span class="shortcut-keys"><span class="kbd">?</span></span>
                    </div>
                </div>
            </div>
            <div class="modal-footer">
                <button type="button" class="btn btn-cyan" data-close-modal="modalShortcuts">Got It</button>
            </div>
        </div>
    </div>

    <!-- =====================================================================
         MODAL: API KEY UNLOCK GATE (WHEN REQUIRE_WEB_KEY IS ENABLED)
         ===================================================================== -->
    <div id="modalUnlock" class="modal-backdrop hidden" role="dialog" aria-modal="true" aria-labelledby="modalUnlockTitle">
        <div class="modal-card" style="max-width:420px;">
            <div class="modal-header">
                <h3 id="modalUnlockTitle" class="modal-title">Unlock PTZ Studio Control</h3>
            </div>
            <form id="formUnlock">
                <div class="modal-body">
                    <p style="margin:0;font-size:12.5px;color:var(--text-secondary);">
                        API Key protection is enabled for the Web Control Panel. Enter your 32-character API key to connect.
                    </p>
                    <div>
                        <label for="unlockApiKeyInput" class="endpoint-label" style="display:block;margin-bottom:6px;">API Key</label>
                        <input type="password" id="unlockApiKeyInput" class="studio-input mono" required autocomplete="current-password" placeholder="Paste API key...">
                    </div>
                    <div id="unlockErrorMsg" class="hidden" style="font-size:12px;color:var(--crimson-bright);font-weight:600;"></div>
                </div>
                <div class="modal-footer">
                    <button type="submit" class="btn btn-cyan-solid" style="width:100%;">Unlock Control Panel</button>
                </div>
            </form>
        </div>
    </div>

    <!-- Toast Notifications Stack -->
    <div id="toastStack" class="toast-stack" aria-live="polite"></div>

    <!-- Non-Secret Bootstrap Config -->
    <script>
        window.PTZ_BOOTSTRAP = <?= json_encode($bootstrap, JSON_UNESCAPED_SLASHES | JSON_HEX_TAG | JSON_HEX_AMP) ?>;
    </script>
    <script src="./assets/js/qr.js?v=<?= (int)$qrVer ?>"></script>
    <script src="./assets/js/app.js?v=<?= (int)$appVer ?>"></script>
</body>
</html>
