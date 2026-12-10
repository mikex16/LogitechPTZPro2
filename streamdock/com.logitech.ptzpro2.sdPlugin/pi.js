'use strict';

/**
 * Logitech PTZ Pro 2 — Stream Dock Property Inspector Logic
 * Supports both connectElgatoStreamDeckSocket and connectSocket entry points.
 */

const DEFAULT_SERVER_URL = 'http://localhost/ptz/api.php';
const ACTION_PRESET = 'com.logitech.ptzpro2.preset';
const ACTION_MOVE = 'com.logitech.ptzpro2.move';
const ACTION_QUICK = 'com.logitech.ptzpro2.action';

let websocket = null;
let piUUID = '';
let actionUUID = '';
let actionContext = '';

let currentSettings = {};
let globalSettings = {
    server_url: DEFAULT_SERVER_URL,
    api_key: ''
};
let globalSettingsLoaded = false;
let saveDebounceTimer = null;
let pendingPluginTestResolver = null;

function $(id) {
    return document.getElementById(id);
}

function normalizeApiUrl(rawUrl) {
    let urlStr = String(rawUrl || '').trim();
    if (!urlStr) return DEFAULT_SERVER_URL;
    if (!/^https?:\/\//i.test(urlStr)) {
        urlStr = 'http://' + urlStr;
    }
    try {
        const parsed = new URL(urlStr);
        let path = parsed.pathname || '/';
        if (!/\.php$/i.test(path)) {
            if (!path.endsWith('/')) path += '/';
            path += 'api.php';
        }
        parsed.pathname = path;
        parsed.search = '';
        parsed.hash = '';
        return parsed.toString();
    } catch (_err) {
        return DEFAULT_SERVER_URL;
    }
}

function clampInt(val, min, max, fallback) {
    const n = parseInt(val, 10);
    if (Number.isNaN(n)) return fallback;
    return Math.max(min, Math.min(max, n));
}

function sendWS(obj) {
    if (!websocket || websocket.readyState !== WebSocket.OPEN) return;
    try {
        websocket.send(JSON.stringify(obj));
    } catch (err) {
        console.error('[PTZ PI] WebSocket send failed:', err);
    }
}

function sendToPlugin(payload) {
    if (!piUUID) return;
    sendWS({
        event: 'sendToPlugin',
        action: actionUUID,
        context: piUUID,
        payload: payload || {}
    });
}

function showStatus(kind, message) {
    const box = $('statusBox');
    if (!box) return;
    box.className = 'status-box status-' + kind;
    box.textContent = message;
    box.classList.remove('hidden');
}

function hideStatus() {
    const box = $('statusBox');
    if (!box) return;
    box.classList.add('hidden');
}

function updateActionSections() {
    const presetSec = $('section-preset');
    const moveSec = $('section-move');
    const actionSec = $('section-action');
    const badge = $('actionBadge');

    presetSec.classList.add('hidden');
    moveSec.classList.add('hidden');
    actionSec.classList.add('hidden');

    if (actionUUID === ACTION_PRESET) {
        presetSec.classList.remove('hidden');
        badge.textContent = 'Preset Hotkey';
    } else if (actionUUID === ACTION_MOVE) {
        moveSec.classList.remove('hidden');
        badge.textContent = 'Manual Control';
    } else if (actionUUID === ACTION_QUICK) {
        actionSec.classList.remove('hidden');
        badge.textContent = 'Quick Action';
    } else {
        // Fallback when previewed standalone in a browser
        presetSec.classList.remove('hidden');
        badge.textContent = 'PTZ Control';
    }
}

function updatePresetConditionalUI() {
    const slot = $('presetSlot').value;
    const isHome = slot === 'home';
    const longPressRow = $('longPressRow');
    const longPressInput = $('allowLongPressSave');
    if (longPressRow && longPressInput) {
        longPressRow.classList.toggle('hidden', isHome);
    }
}

function updateMoveConditionalUI() {
    const dir = $('moveDirection').value;
    const mode = $('moveMode').value;
    const isZoom = dir === 'zoom_in' || dir === 'zoom_out';

    $('stepMsRow').classList.toggle('hidden', isZoom || mode !== 'step');
    $('zoomDeltaRow').classList.toggle('hidden', !isZoom);

    const hint = $('moveModeHint');
    if (isZoom) {
        hint.textContent = mode === 'hold'
            ? 'Hold button to smoothly zoom continuously (repeats every 180ms).'
            : 'Each press adjusts optical zoom by the configured step amount.';
    } else {
        hint.textContent = mode === 'hold'
            ? 'Hold button to pan/tilt continuously; releasing immediately stops motors.'
            : 'Each press nudges the camera for the configured millisecond duration.';
    }
}

function populatePresetNames(presets) {
    if (!Array.isArray(presets)) return;
    const select = $('presetSlot');
    if (!select) return;

    const currentVal = select.value;
    for (let i = 0; i < select.options.length; i++) {
        const opt = select.options[i];
        if (opt.value === 'home') continue;
        const slotNum = parseInt(opt.value, 10);
        const match = presets.find((p) => Number(p.slot) === slotNum);
        if (match && match.name) {
            const cleanName = String(match.name).trim();
            const defaultLabel = 'Preset ' + slotNum;
            const label = cleanName && cleanName.toLowerCase() !== defaultLabel.toLowerCase()
                ? (defaultLabel + ' \u2014 ' + cleanName)
                : defaultLabel;
            opt.textContent = match.saved ? (label + ' \u2605') : label;
        }
    }
    select.value = currentVal;
}

function populateFormFromState() {
    const s = currentSettings || {};
    const useGlobal = s.use_global !== false;

    $('saveGlobal').checked = useGlobal;

    const effectiveUrl = useGlobal
        ? ((globalSettings.server_url || '').trim() || (s.server_url || '').trim() || DEFAULT_SERVER_URL)
        : ((s.server_url || '').trim() || (globalSettings.server_url || '').trim() || DEFAULT_SERVER_URL);

    const effectiveKey = useGlobal
        ? ((globalSettings.api_key || '').trim() || (s.api_key || '').trim() || '')
        : ((s.api_key || '').trim());

    $('serverUrl').value = effectiveUrl;
    $('apiKey').value = effectiveKey;

    // Preset action controls
    $('presetSlot').value = String(s.slot || '1');
    $('syncTitle').checked = s.sync_title !== false;
    $('allowLongPressSave').checked = Boolean(s.allow_long_press_save);
    updatePresetConditionalUI();

    // Manual move action controls
    $('moveDirection').value = String(s.direction || 'pan_left');
    $('moveMode').value = String(s.mode || 'hold') === 'step' ? 'step' : 'hold';
    $('stepMs').value = String(clampInt(s.step_ms, 40, 1500, 140));
    $('zoomDelta').value = String(clampInt(s.zoom_delta, 10, 300, 45));
    updateMoveConditionalUI();

    // Quick action controls
    $('quickAction').value = String(s.quick_action || 'home');
}

function collectButtonSettings() {
    const useGlobal = $('saveGlobal').checked;
    const rawUrl = $('serverUrl').value.trim();
    const apiKey = $('apiKey').value.trim();

    const payload = {
        use_global: useGlobal
    };

    if (!useGlobal) {
        payload.server_url = rawUrl ? normalizeApiUrl(rawUrl) : DEFAULT_SERVER_URL;
        payload.api_key = apiKey;
    } else {
        // Keep a fallback copy cleared so global changes propagate cleanly
        payload.server_url = '';
        payload.api_key = '';
    }

    if (actionUUID === ACTION_PRESET) {
        payload.slot = $('presetSlot').value || '1';
        payload.sync_title = $('syncTitle').checked;
        payload.allow_long_press_save = payload.slot !== 'home' && $('allowLongPressSave').checked;
    } else if (actionUUID === ACTION_MOVE) {
        payload.direction = $('moveDirection').value || 'pan_left';
        payload.mode = $('moveMode').value === 'step' ? 'step' : 'hold';
        payload.step_ms = clampInt($('stepMs').value, 40, 1500, 140);
        payload.zoom_delta = clampInt($('zoomDelta').value, 10, 300, 45);
    } else if (actionUUID === ACTION_QUICK) {
        payload.quick_action = $('quickAction').value || 'home';
    }

    return payload;
}

function saveSettingsNow() {
    const useGlobal = $('saveGlobal').checked;
    const rawUrl = $('serverUrl').value.trim();
    const normalizedUrl = rawUrl ? normalizeApiUrl(rawUrl) : DEFAULT_SERVER_URL;
    const apiKey = $('apiKey').value.trim();

    if (useGlobal) {
        globalSettings = {
            server_url: normalizedUrl,
            api_key: apiKey
        };
        sendWS({
            event: 'setGlobalSettings',
            context: piUUID,
            payload: globalSettings
        });
        // Also sync directly to plugin.js so global updates apply immediately across all Stream Dock builds
        sendToPlugin({
            type: 'syncGlobalSettings',
            server_url: normalizedUrl,
            api_key: apiKey
        });
    }

    const buttonSettings = collectButtonSettings();
    currentSettings = buttonSettings;

    sendWS({
        event: 'setSettings',
        context: piUUID,
        payload: buttonSettings
    });
}

function scheduleSave() {
    if (saveDebounceTimer) clearTimeout(saveDebounceTimer);
    saveDebounceTimer = setTimeout(() => {
        saveDebounceTimer = null;
        saveSettingsNow();
    }, 220);
}

async function fetchStateDirect(serverUrl, apiKey) {
    const url = new URL(serverUrl);
    url.searchParams.set('action', 'state');
    url.searchParams.set('source', 'streamdock');
    const headers = { 'Accept': 'application/json' };
    if (apiKey) {
        url.searchParams.set('api_key', apiKey);
        headers['X-API-Key'] = apiKey;
    }

    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 5000) : null;

    try {
        const res = await fetch(url.toString(), {
            method: 'GET',
            headers: headers,
            cache: 'no-store',
            signal: controller ? controller.signal : undefined
        });

        let data = null;
        try {
            data = await res.json();
        } catch (_err) {
            data = null;
        }

        if (res.status === 401) {
            return {
                ok: false,
                status: 401,
                unauthorized: true,
                error: (data && data.error) ? data.error : 'Invalid API Key (401)',
                data: data
            };
        }

        if (!res.ok) {
            return {
                ok: false,
                status: res.status,
                unauthorized: false,
                error: (data && data.error) ? data.error : ('HTTP ' + res.status),
                data: data
            };
        }

        if (data && data.ok === false) {
            return {
                ok: false,
                status: res.status,
                unauthorized: data.code === 'UNAUTHORIZED',
                error: data.error || 'Server error',
                data: data
            };
        }

        return {
            ok: true,
            status: res.status,
            unauthorized: false,
            error: null,
            data: data
        };
    } catch (err) {
        return {
            ok: false,
            status: 0,
            unauthorized: false,
            unreachable: true,
            error: (err && err.name === 'AbortError') ? 'Connection timed out' : 'Server unreachable',
            data: null
        };
    } finally {
        if (timer) clearTimeout(timer);
    }
}

function testViaPluginFallback(serverUrl, apiKey) {
    return new Promise((resolve) => {
        if (!websocket || websocket.readyState !== WebSocket.OPEN) {
            resolve(null);
            return;
        }
        const timeout = setTimeout(() => {
            pendingPluginTestResolver = null;
            resolve(null);
        }, 4500);

        pendingPluginTestResolver = (result) => {
            clearTimeout(timeout);
            pendingPluginTestResolver = null;
            resolve(result);
        };

        sendToPlugin({
            type: 'testConnection',
            server_url: serverUrl,
            api_key: apiKey
        });
    });
}

function renderTestResult(result, silent) {
    if (!result) {
        if (!silent) showStatus('error', 'Server Unreachable — Check that XAMPP Apache is running and the URL is correct.');
        return;
    }

    if (result.unauthorized || result.status === 401) {
        if (!silent) {
            showStatus('error', 'Invalid API Key (401) — Copy the API Key from the PTZ Web Control Panel \u2192 Stream Dock & API tab.');
        }
        return;
    }

    if (!result.ok) {
        if (!silent) {
            const msg = result.unreachable
                ? 'Server Unreachable — Verify XAMPP Apache is running and the Server API URL is accessible.'
                : ('Connection Error: ' + (result.error || 'Unknown error'));
            showStatus('error', msg);
        }
        return;
    }

    const data = result.data || {};
    if (Array.isArray(data.presets)) {
        populatePresetNames(data.presets);
    }

    if (silent) return;

    const statusObj = data.status || {};
    const deviceObj = statusObj.device || {};
    const camName = deviceObj.name ? String(deviceObj.name) : 'PTZ Pro 2';
    const isOnline = data.connected !== undefined ? Boolean(data.connected) : Boolean(statusObj.connected);
    const net = data.network || {};
    const lanUrl = net.primary_url || net.local_url || '';
    const lanSuffix = lanUrl ? (' (LAN: ' + lanUrl + ')') : '';

    if (isOnline) {
        showStatus('ok', 'Connected! ' + camName + ' Online' + lanSuffix);
    } else {
        showStatus('warn', 'Connected to PTZ Server \u2014 Camera Offline' + lanSuffix);
    }
}

async function runConnectionTest(silent) {
    const rawUrl = $('serverUrl').value.trim();
    const serverUrl = normalizeApiUrl(rawUrl || DEFAULT_SERVER_URL);
    const apiKey = $('apiKey').value.trim();

    if (!silent) {
        $('serverUrl').value = serverUrl;
        saveSettingsNow();
        $('testBtn').disabled = true;
        showStatus('info', 'Testing connection & syncing presets...');
    }

    try {
        let res = await fetchStateDirect(serverUrl, apiKey);
        if (res.unreachable && websocket && websocket.readyState === WebSocket.OPEN) {
            const pluginRes = await testViaPluginFallback(serverUrl, apiKey);
            if (pluginRes) {
                res = pluginRes;
            }
        }
        renderTestResult(res, silent);
    } finally {
        if (!silent) {
            $('testBtn').disabled = false;
        }
    }
}

function bindUIEvents() {
    $('presetSlot').addEventListener('change', () => {
        updatePresetConditionalUI();
        saveSettingsNow();
    });
    $('syncTitle').addEventListener('change', saveSettingsNow);
    $('allowLongPressSave').addEventListener('change', saveSettingsNow);

    $('moveDirection').addEventListener('change', () => {
        updateMoveConditionalUI();
        saveSettingsNow();
    });
    $('moveMode').addEventListener('change', () => {
        updateMoveConditionalUI();
        saveSettingsNow();
    });
    $('stepMs').addEventListener('input', scheduleSave);
    $('stepMs').addEventListener('change', saveSettingsNow);
    $('zoomDelta').addEventListener('input', scheduleSave);
    $('zoomDelta').addEventListener('change', saveSettingsNow);

    $('quickAction').addEventListener('change', saveSettingsNow);

    $('serverUrl').addEventListener('input', scheduleSave);
    $('serverUrl').addEventListener('change', saveSettingsNow);
    $('apiKey').addEventListener('input', scheduleSave);
    $('apiKey').addEventListener('change', saveSettingsNow);

    $('saveGlobal').addEventListener('change', () => {
        saveSettingsNow();
    });

    $('toggleKeyBtn').addEventListener('click', () => {
        const input = $('apiKey');
        const showing = input.type === 'text';
        input.type = showing ? 'password' : 'text';
        $('toggleKeyBtn').textContent = showing ? 'Show' : 'Hide';
    });

    $('testBtn').addEventListener('click', () => {
        runConnectionTest(false);
    });
}

function connectPropertyInspector(inPort, inPropertyInspectorUUID, inRegisterEvent, _inInfo, inActionInfo) {
    piUUID = inPropertyInspectorUUID;

    let actionInfo = {};
    try {
        actionInfo = typeof inActionInfo === 'string' ? JSON.parse(inActionInfo) : (inActionInfo || {});
    } catch (_err) {
        actionInfo = {};
    }

    actionUUID = String(actionInfo.action || '').toLowerCase();
    actionContext = actionInfo.context || '';
    currentSettings = (actionInfo.payload && actionInfo.payload.settings) ? actionInfo.payload.settings : {};

    updateActionSections();
    populateFormFromState();
    hideStatus();

    if (websocket) {
        try {
            websocket.close();
        } catch (_err) {
            // ignore
        }
        websocket = null;
    }

    websocket = new WebSocket('ws://127.0.0.1:' + inPort);

    websocket.onopen = function () {
        sendWS({
            event: inRegisterEvent,
            uuid: piUUID
        });
        sendWS({
            event: 'getGlobalSettings',
            context: piUUID
        });
        // Also ask plugin.js directly in case Stream Dock does not broadcast global settings to PI
        sendToPlugin({ type: 'requestGlobalSettings' });
    };

    websocket.onmessage = function (evt) {
        let msg;
        try {
            msg = JSON.parse(evt.data);
        } catch (_err) {
            return;
        }

        const event = msg.event;
        const payload = msg.payload || {};

        if (event === 'didReceiveGlobalSettings') {
            const incoming = payload.settings || {};
            globalSettings = {
                server_url: incoming.server_url ? normalizeApiUrl(incoming.server_url) : DEFAULT_SERVER_URL,
                api_key: String(incoming.api_key || '').trim()
            };
            globalSettingsLoaded = true;
            populateFormFromState();
            if (actionUUID === ACTION_PRESET && ($('apiKey').value.trim() || globalSettings.api_key)) {
                runConnectionTest(true);
            }
            return;
        }

        if (event === 'didReceiveSettings') {
            currentSettings = payload.settings || {};
            populateFormFromState();
            return;
        }

        if (event === 'sendToPropertyInspector') {
            if (payload.type === 'globalSettings' && payload.settings && !globalSettingsLoaded) {
                const incoming = payload.settings;
                globalSettings = {
                    server_url: incoming.server_url ? normalizeApiUrl(incoming.server_url) : DEFAULT_SERVER_URL,
                    api_key: String(incoming.api_key || '').trim()
                };
                globalSettingsLoaded = true;
                populateFormFromState();
                if (actionUUID === ACTION_PRESET && $('apiKey').value.trim()) {
                    runConnectionTest(true);
                }
            } else if (payload.type === 'testConnectionResult' && typeof pendingPluginTestResolver === 'function') {
                pendingPluginTestResolver(payload);
            }
        }
    };
}

// Expose BOTH Stream Deck and Stream Dock entry points for maximum compatibility
function connectElgatoStreamDeckSocket(inPort, inPropertyInspectorUUID, inRegisterEvent, inInfo, inActionInfo) {
    connectPropertyInspector(inPort, inPropertyInspectorUUID, inRegisterEvent, inInfo, inActionInfo);
}

function connectSocket(inPort, inPropertyInspectorUUID, inRegisterEvent, inInfo, inActionInfo) {
    connectPropertyInspector(inPort, inPropertyInspectorUUID, inRegisterEvent, inInfo, inActionInfo);
}

if (typeof window !== 'undefined') {
    window.connectElgatoStreamDeckSocket = connectElgatoStreamDeckSocket;
    window.connectSocket = connectSocket;
}

if (typeof document !== 'undefined') {
    document.addEventListener('DOMContentLoaded', () => {
        bindUIEvents();
        updateActionSections();
        populateFormFromState();
    });
}
