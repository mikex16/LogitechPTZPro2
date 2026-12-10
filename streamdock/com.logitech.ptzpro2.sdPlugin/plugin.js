'use strict';

/**
 * Logitech PTZ Pro 2 — Mirabox / HotSpot Stream Dock Plugin Runtime
 * Compatible with Stream Dock 2.9+ / 3.10.x and Elgato Stream Deck WebView SDK.
 */

const DEFAULT_SERVER_URL = 'http://localhost/ptz/api.php';
const POLL_INTERVAL_MS = 2500;
const LONG_PRESS_MS = 1500;
const ZOOM_REPEAT_MS = 180;
const CMD_TIMEOUT_MS = 5000;
const POLL_TIMEOUT_MS = 3500;

const ACTION_PRESET = 'com.logitech.ptzpro2.preset';
const ACTION_MOVE = 'com.logitech.ptzpro2.move';
const ACTION_QUICK = 'com.logitech.ptzpro2.action';

const MOVE_DIRECTIONS = {
    pan_left:   { pan: -1, tilt: 0 },
    pan_right:  { pan: 1,  tilt: 0 },
    tilt_up:    { pan: 0,  tilt: 1 },
    tilt_down:  { pan: 0,  tilt: -1 },
    up_left:    { pan: -1, tilt: 1 },
    up_right:   { pan: 1,  tilt: 1 },
    down_left:  { pan: -1, tilt: -1 },
    down_right: { pan: 1,  tilt: -1 },
    zoom_in:    { zoom: 1 },
    zoom_out:   { zoom: -1 }
};

const QUICK_ACTION_MAP = {
    home:                { action: 'home' },
    stop:                { action: 'stop' },
    preset_next:         { action: 'preset_cycle', dir: 'next' },
    preset_prev:         { action: 'preset_cycle', dir: 'prev' },
    toggle_autofocus:    { action: 'toggle', feature: 'autofocus' },
    toggle_autoexposure: { action: 'toggle', feature: 'autoexposure' },
    toggle_autowb:       { action: 'toggle', feature: 'autowb' },
    toggle_backlight:    { action: 'toggle', feature: 'backlight' },
    toggle_lowlight:     { action: 'toggle', feature: 'low_light' },
    toggle_invert:       { action: 'toggle', feature: 'invert_pt' },
    park:                { action: 'park' },
    reset_image:         { action: 'reset_image' }
};

let sdSocket = null;
let pluginUUID = '';
let pollTimer = null;

let globalSettings = {
    server_url: DEFAULT_SERVER_URL,
    api_key: ''
};

// Map<context, ButtonRecord>
const activeButtons = new Map();
// Map<serverKey, { inFlight: boolean, lastState: object | null, lastFetchAt: number }>
const serverPollState = new Map();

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

function resolveConnection(settings) {
    const s = settings || {};
    const useGlobal = s.use_global !== false;
    let rawUrl;
    let apiKey;

    if (useGlobal) {
        rawUrl = (globalSettings.server_url || '').trim() || (s.server_url || '').trim() || DEFAULT_SERVER_URL;
        apiKey = (globalSettings.api_key || '').trim() || (s.api_key || '').trim() || '';
    } else {
        rawUrl = (s.server_url || '').trim() || (globalSettings.server_url || '').trim() || DEFAULT_SERVER_URL;
        apiKey = (s.api_key || '').trim();
    }

    const serverUrl = normalizeApiUrl(rawUrl);
    return {
        serverUrl: serverUrl,
        apiKey: apiKey,
        serverKey: serverUrl + '\u0000' + apiKey
    };
}

function clampInt(val, min, max, fallback) {
    const n = parseInt(val, 10);
    if (Number.isNaN(n)) return fallback;
    return Math.max(min, Math.min(max, n));
}

function sendWS(obj) {
    if (!sdSocket || sdSocket.readyState !== WebSocket.OPEN) return;
    try {
        sdSocket.send(JSON.stringify(obj));
    } catch (err) {
        console.error('[PTZ Plugin] WebSocket send failed:', err);
    }
}

function showOk(context) {
    sendWS({ event: 'showOk', context: context });
}

function showAlert(context) {
    sendWS({ event: 'showAlert', context: context });
}

function setState(context, stateVal) {
    const targetState = stateVal ? 1 : 0;
    const btn = activeButtons.get(context);
    if (btn && btn.currentState === targetState) return;
    if (btn) btn.currentState = targetState;
    sendWS({
        event: 'setState',
        context: context,
        payload: { state: targetState }
    });
}

function setTitle(context, title, force) {
    const str = String(title === undefined || title === null ? '' : title);
    const btn = activeButtons.get(context);
    if (btn && !force && btn.lastTitle === str) return;
    if (btn) btn.lastTitle = str;
    sendWS({
        event: 'setTitle',
        context: context,
        payload: {
            title: str,
            target: 0
        }
    });
}

function sendToPropertyInspector(context, action, payload) {
    sendWS({
        event: 'sendToPropertyInspector',
        action: action,
        context: context,
        payload: payload || {}
    });
}

function requestGlobalSettings() {
    if (!pluginUUID) return;
    sendWS({
        event: 'getGlobalSettings',
        context: pluginUUID
    });
}

function saveGlobalSettings(settingsObj) {
    if (!pluginUUID) return;
    sendWS({
        event: 'setGlobalSettings',
        context: pluginUUID,
        payload: settingsObj
    });
}

function formatButtonTitle(rawName, fallback) {
    const text = String(rawName || fallback || '').trim();
    if (!text) return '';
    if (text.length <= 10 || text.indexOf('\n') !== -1) {
        return text;
    }
    const words = text.split(/\s+/);
    if (words.length >= 2) {
        let line1 = '';
        let line2 = '';
        for (let i = 0; i < words.length; i++) {
            const w = words[i];
            if (!line1) {
                line1 = w;
            } else if ((line1 + ' ' + w).length <= 10 && !line2) {
                line1 += ' ' + w;
            } else {
                line2 = line2 ? (line2 + ' ' + w) : w;
            }
        }
        if (line2) {
            if (line2.length > 11) line2 = line2.slice(0, 10) + '\u2026';
            if (line1.length > 11) line1 = line1.slice(0, 10) + '\u2026';
            return line1 + '\n' + line2;
        }
    }
    return text.length > 11 ? (text.slice(0, 10) + '\u2026') : text;
}

function flashTitle(context, btn, flashText, durationMs) {
    if (!btn) return;
    if (btn.titleFlashTimer) {
        clearTimeout(btn.titleFlashTimer);
        btn.titleFlashTimer = null;
    }
    const restoreTitle = btn.cachedSyncedTitle !== null && btn.cachedSyncedTitle !== undefined
        ? btn.cachedSyncedTitle
        : (btn.lastTitle || '');
    btn.isFlashingTitle = true;
    setTitle(context, flashText, true);

    btn.titleFlashTimer = setTimeout(() => {
        btn.titleFlashTimer = null;
        btn.isFlashingTitle = false;
        if (activeButtons.has(context)) {
            setTitle(context, restoreTitle, true);
        }
    }, durationMs || 1600);
}

async function callApi(conn, params, timeoutMs) {
    const url = new URL(conn.serverUrl);
    const query = Object.assign({ source: 'streamdock' }, params || {});
    const headers = { 'Accept': 'application/json' };

    if (conn.apiKey) {
        query.api_key = conn.apiKey;
        headers['X-API-Key'] = conn.apiKey;
    }

    Object.keys(query).forEach((k) => {
        if (query[k] !== undefined && query[k] !== null && query[k] !== '') {
            url.searchParams.set(k, String(query[k]));
        }
    });

    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs || CMD_TIMEOUT_MS) : null;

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
        } catch (_parseErr) {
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
                error: data.error || 'Command failed',
                data: data
            };
        }

        return {
            ok: true,
            status: res.status,
            unauthorized: false,
            error: null,
            data: data || { ok: true }
        };
    } catch (err) {
        const isTimeout = err && err.name === 'AbortError';
        return {
            ok: false,
            status: 0,
            unauthorized: false,
            unreachable: true,
            error: isTimeout ? 'Request timed out' : 'Server unreachable',
            data: null
        };
    } finally {
        if (timer) clearTimeout(timer);
    }
}

function getButtonRecord(context, action, settings) {
    let btn = activeButtons.get(context);
    if (!btn) {
        btn = {
            context: context,
            action: String(action || '').toLowerCase(),
            settings: Object.assign({}, settings || {}),
            pressedAt: 0,
            longPressTimer: null,
            longPressFired: false,
            zoomTimer: null,
            zoomInFlight: false,
            isMoving: false,
            stopPending: false,
            currentState: null,
            lastTitle: null,
            cachedSyncedTitle: null,
            isFlashingTitle: false,
            titleFlashTimer: null
        };
        activeButtons.set(context, btn);
    } else {
        if (action) btn.action = String(action).toLowerCase();
        if (settings) btn.settings = Object.assign({}, settings);
    }
    return btn;
}

function cleanupButtonTimers(btn, sendStopIfMoving) {
    if (!btn) return;
    if (btn.longPressTimer) {
        clearTimeout(btn.longPressTimer);
        btn.longPressTimer = null;
    }
    if (btn.zoomTimer) {
        clearInterval(btn.zoomTimer);
        btn.zoomTimer = null;
    }
    if (btn.titleFlashTimer) {
        clearTimeout(btn.titleFlashTimer);
        btn.titleFlashTimer = null;
        btn.isFlashingTitle = false;
    }
    if (sendStopIfMoving && btn.isMoving) {
        btn.isMoving = false;
        btn.stopPending = true;
        const conn = resolveConnection(btn.settings);
        callApi(conn, { action: 'stop' }, 3000);
    }
}

function resolveQuickActionState(quickAction, stateData) {
    if (!stateData) return null;
    const cam = (stateData.status && stateData.status.camera) ? stateData.status.camera : {};
    const img = (stateData.status && stateData.status.image) ? stateData.status.image : {};
    const cfg = stateData.settings || {};
    const activePreset = Number(stateData.active_preset);

    switch (quickAction) {
        case 'toggle_autofocus':
            if (cam.focus && cam.focus.auto !== undefined) return cam.focus.auto ? 1 : 0;
            return null;
        case 'toggle_autoexposure':
            if (cam.exposure && cam.exposure.auto !== undefined) return cam.exposure.auto ? 1 : 0;
            return null;
        case 'toggle_autowb':
            if (img.white_balance && img.white_balance.auto !== undefined) return img.white_balance.auto ? 1 : 0;
            return null;
        case 'toggle_backlight':
            if (img.backlight_comp && img.backlight_comp.value !== undefined) return Number(img.backlight_comp.value) > 0 ? 1 : 0;
            return null;
        case 'toggle_lowlight':
            if (cam.low_light && cam.low_light.value !== undefined) return Number(cam.low_light.value) > 0 ? 1 : 0;
            return null;
        case 'toggle_invert':
            if (cfg.invert_pt !== undefined) return cfg.invert_pt ? 1 : 0;
            return null;
        case 'home':
            if (!Number.isNaN(activePreset)) return activePreset === 0 ? 1 : 0;
            return null;
        case 'park': {
            const parkPreset = Number(cfg.park_preset);
            if (parkPreset >= 1 && parkPreset <= 8 && !Number.isNaN(activePreset)) {
                return activePreset === parkPreset ? 1 : 0;
            }
            return 0;
        }
        default:
            return 0;
    }
}

function applyStateToButton(btn, stateData) {
    if (!btn || !stateData) return;

    if (btn.action === ACTION_PRESET) {
        const rawSlot = String(btn.settings.slot || '1').toLowerCase();
        const activePreset = Number(stateData.active_preset);

        if (rawSlot === 'home') {
            setState(btn.context, activePreset === 0 ? 1 : 0);
            if (btn.settings.sync_title !== false) {
                const homeTitle = 'HOME';
                btn.cachedSyncedTitle = homeTitle;
                if (!btn.isFlashingTitle) {
                    setTitle(btn.context, homeTitle, false);
                }
            }
            return;
        }

        const slotNum = clampInt(rawSlot, 1, 8, 1);
        const isActive = (!Number.isNaN(activePreset) && activePreset === slotNum);
        setState(btn.context, isActive ? 1 : 0);

        if (btn.settings.sync_title !== false) {
            let presetName = 'Preset ' + slotNum;
            if (Array.isArray(stateData.presets)) {
                const found = stateData.presets.find((p) => Number(p.slot) === slotNum);
                if (found && found.name) {
                    presetName = found.name;
                }
            }
            const formatted = formatButtonTitle(presetName, 'P' + slotNum);
            btn.cachedSyncedTitle = formatted;
            if (!btn.isFlashingTitle) {
                setTitle(btn.context, formatted, false);
            }
        }
    } else if (btn.action === ACTION_QUICK) {
        const qa = String(btn.settings.quick_action || 'home');
        const nextState = resolveQuickActionState(qa, stateData);
        if (nextState !== null) {
            setState(btn.context, nextState);
        }
    }
}

function applyCachedStateToButton(btn) {
    if (!btn) return;
    const conn = resolveConnection(btn.settings);
    const entry = serverPollState.get(conn.serverKey);
    if (entry && entry.lastState) {
        applyStateToButton(btn, entry.lastState);
    }
}

async function pollServerGroup(conn, buttons, force) {
    let entry = serverPollState.get(conn.serverKey);
    if (!entry) {
        entry = { inFlight: false, lastState: null, lastFetchAt: 0 };
        serverPollState.set(conn.serverKey, entry);
    }

    if (entry.inFlight && !force) return;
    entry.inFlight = true;

    try {
        const res = await callApi(conn, { action: 'state' }, POLL_TIMEOUT_MS);
        entry.lastFetchAt = Date.now();
        if (res.ok && res.data) {
            entry.lastState = res.data;
            buttons.forEach((btn) => {
                if (activeButtons.has(btn.context)) {
                    applyStateToButton(btn, res.data);
                }
            });
        }
    } finally {
        entry.inFlight = false;
    }
}

function pollAllServers(force) {
    if (!sdSocket || sdSocket.readyState !== WebSocket.OPEN) return;

    const groups = new Map();
    activeButtons.forEach((btn) => {
        if (btn.action !== ACTION_PRESET && btn.action !== ACTION_QUICK) return;
        const conn = resolveConnection(btn.settings);
        let grp = groups.get(conn.serverKey);
        if (!grp) {
            grp = { conn: conn, buttons: [] };
            groups.set(conn.serverKey, grp);
        }
        grp.buttons.push(btn);
    });

    groups.forEach((grp) => {
        pollServerGroup(grp.conn, grp.buttons, Boolean(force));
    });
}

function triggerServerPollSoon(conn, delayMs) {
    setTimeout(() => {
        const matching = [];
        activeButtons.forEach((btn) => {
            if (btn.action !== ACTION_PRESET && btn.action !== ACTION_QUICK) return;
            const c = resolveConnection(btn.settings);
            if (c.serverKey === conn.serverKey) {
                matching.push(btn);
            }
        });
        if (matching.length > 0) {
            pollServerGroup(conn, matching, true);
        }
    }, delayMs || 150);
}

function startPollingLoop() {
    if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
    }
    pollTimer = setInterval(() => {
        pollAllServers(false);
    }, POLL_INTERVAL_MS);
}

/* ===========================
 * Action 1: PTZ Preset Hotkey
 * =========================== */

async function executePresetSave(btn, slotNum) {
    btn.longPressFired = true;
    const conn = resolveConnection(btn.settings);
    const res = await callApi(conn, { action: 'preset_save', slot: slotNum });
    if (res.ok) {
        showOk(btn.context);
        flashTitle(btn.context, btn, 'SAVED!', 1600);
        setState(btn.context, 1);
        triggerServerPollSoon(conn, 200);
    } else {
        showAlert(btn.context);
    }
}

async function executePresetRecall(btn, rawSlot) {
    const conn = resolveConnection(btn.settings);
    const isHome = rawSlot === 'home';
    const params = isHome
        ? { action: 'home' }
        : { action: 'preset', slot: clampInt(rawSlot, 1, 8, 1) };

    const res = await callApi(conn, params);
    if (res.ok) {
        showOk(btn.context);
        // Immediately reflect active state across sibling buttons on same server
        const targetActive = isHome ? 0 : params.slot;
        activeButtons.forEach((other) => {
            if (other.action !== ACTION_PRESET) return;
            if (resolveConnection(other.settings).serverKey !== conn.serverKey) return;
            const otherSlot = String(other.settings.slot || '1').toLowerCase();
            if (otherSlot === 'home') {
                setState(other.context, targetActive === 0 ? 1 : 0);
            } else {
                setState(other.context, clampInt(otherSlot, 1, 8, 1) === targetActive ? 1 : 0);
            }
        });
        triggerServerPollSoon(conn, 200);
    } else {
        showAlert(btn.context);
    }
}

function handlePresetKeyDown(btn) {
    if (btn.longPressTimer) {
        clearTimeout(btn.longPressTimer);
        btn.longPressTimer = null;
    }
    btn.pressedAt = Date.now();
    btn.longPressFired = false;

    const rawSlot = String(btn.settings.slot || '1').toLowerCase();
    const allowLongSave = Boolean(btn.settings.allow_long_press_save);

    if (allowLongSave && rawSlot !== 'home') {
        const slotNum = clampInt(rawSlot, 1, 8, 1);
        btn.longPressTimer = setTimeout(() => {
            btn.longPressTimer = null;
            if (activeButtons.has(btn.context)) {
                executePresetSave(btn, slotNum);
            }
        }, LONG_PRESS_MS);
    }
}

function handlePresetKeyUp(btn) {
    if (btn.longPressTimer) {
        clearTimeout(btn.longPressTimer);
        btn.longPressTimer = null;
    }

    if (btn.longPressFired) {
        btn.longPressFired = false;
        btn.pressedAt = 0;
        return;
    }

    const elapsed = btn.pressedAt ? (Date.now() - btn.pressedAt) : 0;
    btn.pressedAt = 0;

    const rawSlot = String(btn.settings.slot || '1').toLowerCase();
    const allowLongSave = Boolean(btn.settings.allow_long_press_save);

    if (allowLongSave && rawSlot !== 'home' && elapsed >= LONG_PRESS_MS) {
        executePresetSave(btn, clampInt(rawSlot, 1, 8, 1));
    } else {
        executePresetRecall(btn, rawSlot);
    }
}

/* ===========================
 * Action 2: PTZ Manual Control
 * =========================== */

function handleMoveKeyDown(btn) {
    const dirKey = String(btn.settings.direction || 'pan_left');
    const dir = MOVE_DIRECTIONS[dirKey] || MOVE_DIRECTIONS.pan_left;
    const mode = String(btn.settings.mode || 'hold') === 'step' ? 'step' : 'hold';
    const stepMs = clampInt(btn.settings.step_ms, 40, 1500, 140);
    const zoomDelta = clampInt(btn.settings.zoom_delta, 10, 300, 45);
    const conn = resolveConnection(btn.settings);

    const isZoom = typeof dir.zoom === 'number';

    if (mode === 'hold') {
        if (isZoom) {
            if (btn.zoomTimer) {
                clearInterval(btn.zoomTimer);
                btn.zoomTimer = null;
            }
            const delta = dir.zoom * zoomDelta;
            btn.zoomInFlight = false;

            const fireZoomStep = async () => {
                if (btn.zoomInFlight) return;
                btn.zoomInFlight = true;
                try {
                    const res = await callApi(conn, { action: 'zoom', delta: delta }, 2500);
                    if (!res.ok) {
                        showAlert(btn.context);
                        if (btn.zoomTimer) {
                            clearInterval(btn.zoomTimer);
                            btn.zoomTimer = null;
                        }
                    }
                } finally {
                    btn.zoomInFlight = false;
                }
            };

            fireZoomStep();
            btn.zoomTimer = setInterval(fireZoomStep, ZOOM_REPEAT_MS);
        } else {
            btn.isMoving = true;
            btn.stopPending = false;
            callApi(conn, { action: 'move_start', pan: dir.pan, tilt: dir.tilt }, 3500).then((res) => {
                if (!res.ok) {
                    btn.isMoving = false;
                    showAlert(btn.context);
                    return;
                }
                // Safety: if keyUp already arrived while move_start was in flight, ensure stop fires again!
                if (btn.stopPending) {
                    btn.stopPending = false;
                    callApi(conn, { action: 'stop' }, 3000);
                }
            });
        }
    } else {
        // Precision Step mode
        if (isZoom) {
            callApi(conn, { action: 'zoom', delta: dir.zoom * zoomDelta }).then((res) => {
                if (res.ok) showOk(btn.context);
                else showAlert(btn.context);
            });
        } else {
            callApi(conn, { action: 'move_step', pan: dir.pan, tilt: dir.tilt, ms: stepMs }).then((res) => {
                if (res.ok) showOk(btn.context);
                else showAlert(btn.context);
            });
        }
    }
}

function handleMoveKeyUp(btn) {
    const dirKey = String(btn.settings.direction || 'pan_left');
    const dir = MOVE_DIRECTIONS[dirKey] || MOVE_DIRECTIONS.pan_left;
    const mode = String(btn.settings.mode || 'hold') === 'step' ? 'step' : 'hold';
    const isZoom = typeof dir.zoom === 'number';

    if (btn.zoomTimer) {
        clearInterval(btn.zoomTimer);
        btn.zoomTimer = null;
    }

    if (mode === 'hold' && !isZoom) {
        const wasMoving = btn.isMoving;
        btn.isMoving = false;
        btn.stopPending = true;
        if (wasMoving) {
            const conn = resolveConnection(btn.settings);
            callApi(conn, { action: 'stop' }, 3000).then((res) => {
                btn.stopPending = false;
                if (!res.ok) showAlert(btn.context);
            });
        }
    }
}

/* ===========================
 * Action 3: PTZ Quick Action
 * =========================== */

async function handleQuickActionKeyDown(btn) {
    const qaKey = String(btn.settings.quick_action || 'home');
    const apiParams = QUICK_ACTION_MAP[qaKey] || QUICK_ACTION_MAP.home;
    const conn = resolveConnection(btn.settings);

    const res = await callApi(conn, apiParams);
    if (res.ok) {
        showOk(btn.context);
        if (res.data && typeof res.data.enabled === 'boolean') {
            setState(btn.context, res.data.enabled ? 1 : 0);
        }
        triggerServerPollSoon(conn, 150);
    } else {
        showAlert(btn.context);
    }
}

/* ===========================
 * Property Inspector Messages
 * =========================== */

async function handleSendToPlugin(jsonObj) {
    const context = jsonObj.context;
    const action = jsonObj.action;
    const payload = jsonObj.payload || {};

    if (payload.type === 'syncGlobalSettings') {
        globalSettings = {
            server_url: normalizeApiUrl(payload.server_url || DEFAULT_SERVER_URL),
            api_key: String(payload.api_key || '').trim()
        };
        saveGlobalSettings(globalSettings);
        pollAllServers(true);
        return;
    }

    if (payload.type === 'requestGlobalSettings') {
        sendToPropertyInspector(context, action, {
            type: 'globalSettings',
            settings: globalSettings
        });
        return;
    }

    if (payload.type === 'testConnection') {
        const conn = {
            serverUrl: normalizeApiUrl(payload.server_url || globalSettings.server_url || DEFAULT_SERVER_URL),
            apiKey: String(payload.api_key !== undefined ? payload.api_key : (globalSettings.api_key || '')).trim()
        };
        conn.serverKey = conn.serverUrl + '\u0000' + conn.apiKey;

        const res = await callApi(conn, { action: 'state' }, CMD_TIMEOUT_MS);
        sendToPropertyInspector(context, action, {
            type: 'testConnectionResult',
            ok: res.ok,
            status: res.status,
            unauthorized: Boolean(res.unauthorized),
            unreachable: Boolean(res.unreachable),
            error: res.error,
            data: res.data
        });

        if (res.ok && res.data) {
            let entry = serverPollState.get(conn.serverKey);
            if (!entry) {
                entry = { inFlight: false, lastState: null, lastFetchAt: 0 };
                serverPollState.set(conn.serverKey, entry);
            }
            entry.lastState = res.data;
            entry.lastFetchAt = Date.now();
            activeButtons.forEach((btn) => {
                if (resolveConnection(btn.settings).serverKey === conn.serverKey) {
                    applyStateToButton(btn, res.data);
                }
            });
        }
    }
}

/* ===========================
 * Stream Dock WebSocket Lifecycle
 * =========================== */

function connectStreamDock(inPort, inPluginUUID, inRegisterEvent, _inInfo) {
    pluginUUID = inPluginUUID;

    if (sdSocket) {
        try {
            sdSocket.onclose = null;
            sdSocket.close();
        } catch (_err) {
            // ignore
        }
        sdSocket = null;
    }

    sdSocket = new WebSocket('ws://127.0.0.1:' + inPort);

    sdSocket.onopen = function () {
        sendWS({
            event: inRegisterEvent,
            uuid: inPluginUUID
        });
        requestGlobalSettings();
        startPollingLoop();
    };

    sdSocket.onclose = function () {
        if (pollTimer) {
            clearInterval(pollTimer);
            pollTimer = null;
        }
    };

    sdSocket.onerror = function (err) {
        console.error('[PTZ Plugin] WebSocket error:', err);
    };

    sdSocket.onmessage = function (evt) {
        let jsonObj;
        try {
            jsonObj = JSON.parse(evt.data);
        } catch (_err) {
            return;
        }

        const event = jsonObj.event;
        const context = jsonObj.context;
        const action = String(jsonObj.action || '').toLowerCase();
        const payload = jsonObj.payload || {};

        if (event === 'didReceiveGlobalSettings') {
            const incoming = payload.settings || {};
            globalSettings = {
                server_url: incoming.server_url ? normalizeApiUrl(incoming.server_url) : DEFAULT_SERVER_URL,
                api_key: String(incoming.api_key || '').trim()
            };
            pollAllServers(true);
            return;
        }

        if (event === 'willAppear' || event === 'didReceiveSettings') {
            const btn = getButtonRecord(context, action, payload.settings || {});
            applyCachedStateToButton(btn);
            if (btn.action === ACTION_PRESET || btn.action === ACTION_QUICK) {
                const conn = resolveConnection(btn.settings);
                triggerServerPollSoon(conn, 80);
            }
            return;
        }

        if (event === 'willDisappear') {
            const btn = activeButtons.get(context);
            cleanupButtonTimers(btn, true);
            activeButtons.delete(context);
            return;
        }

        if (event === 'keyDown') {
            const btn = getButtonRecord(context, action, payload.settings || undefined);
            if (btn.action === ACTION_PRESET) {
                handlePresetKeyDown(btn);
            } else if (btn.action === ACTION_MOVE) {
                handleMoveKeyDown(btn);
            } else if (btn.action === ACTION_QUICK) {
                handleQuickActionKeyDown(btn);
            }
            return;
        }

        if (event === 'keyUp') {
            const btn = getButtonRecord(context, action, payload.settings || undefined);
            if (btn.action === ACTION_PRESET) {
                handlePresetKeyUp(btn);
            } else if (btn.action === ACTION_MOVE) {
                handleMoveKeyUp(btn);
            }
            return;
        }

        if (event === 'sendToPlugin') {
            handleSendToPlugin(jsonObj);
        }
    };
}

// Expose BOTH Stream Deck and Stream Dock entry points for maximum compatibility
function connectElgatoStreamDeckSocket(inPort, inPluginUUID, inRegisterEvent, inInfo) {
    connectStreamDock(inPort, inPluginUUID, inRegisterEvent, inInfo);
}

function connectSocket(inPort, inPluginUUID, inRegisterEvent, inInfo) {
    connectStreamDock(inPort, inPluginUUID, inRegisterEvent, inInfo);
}

if (typeof window !== 'undefined') {
    window.connectElgatoStreamDeckSocket = connectElgatoStreamDeckSocket;
    window.connectSocket = connectSocket;
}
