/**
 * Logitech PTZ Pro 2 — Broadcast Studio Control Surface Controller
 * 100% Offline Vanilla JS — Desktop, Mobile/Tablet Touch, Keyboard Hotkeys, Auto-Patrol & Live Preview
 */
(function () {
    'use strict';

    const BOOT = window.PTZ_BOOTSTRAP || {
        apiUrl: './api.php',
        webToken: null,
        requireWebKey: false,
        network: {}
    };

    const STORAGE_KEY_API = 'ptz_pro2_web_api_key';

    // ── Application State ────────────────────────────────────────────────────
    const state = {
        apiUrl: BOOT.apiUrl || './api.php',
        webToken: BOOT.webToken || null,
        userApiKey: safeStorageGet(STORAGE_KEY_API) || '',
        serverApiKey: '',
        apiKeyVisible: false,
        requireWebKey: !!BOOT.requireWebKey,
        locked: false,

        connected: false,
        xuPeripheral: false,
        cameraStatus: null,
        network: BOOT.network || {},
        presets: [],
        activePreset: 0,
        settings: {
            invert_pt: false,
            step_ms: 140,
            zoom_step: 45,
            require_web_key: !!BOOT.requireWebKey,
            park_preset: 0,
            patrol: { enabled: false, slots: [1, 2, 3], dwell_sec: 8, loop: true }
        },
        imageProfiles: [],
        activity: [],

        // UI Modes
        ptzMode: 'hold',       // 'hold' | 'step' | 'joystick'
        presetMode: 'recall',  // 'recall' | 'save'
        activeTab: 'optics',
        activeQrUrl: '',

        // Live Motion & Drag Guards
        isMoving: false,
        moveInFlight: 0,
        stopPending: false,
        moveSeq: 0,
        currentVec: { pan: 0, tilt: 0 },
        activeDragSliders: new Set(),
        zoomHoldTimer: null,
        keyDirs: new Set(),
        keyStepBusy: false,

        // Live Preview
        previewOpen: false,
        previewStream: null,
        gridOn: false,
        crosshairOn: false,

        // Auto-Patrol Runtime
        patrol: {
            running: false,
            paused: false,
            slots: [1, 2, 3],
            index: 0,
            dwellMs: 8000,
            remainingMs: 0,
            lastTick: 0,
            timer: null
        },

        // Debounce / Poll handles
        sliderTimers: {},
        pollTimer: null,
        pollInFlight: false
    };

    // ── DOM Shortcuts ────────────────────────────────────────────────────────
    const $ = (id) => document.getElementById(id);

    function safeStorageGet(key) {
        try { return localStorage.getItem(key); } catch (_) { return null; }
    }
    function safeStorageSet(key, val) {
        try {
            if (val === null || val === '') localStorage.removeItem(key);
            else localStorage.setItem(key, val);
        } catch (_) {}
    }

    function escapeHtml(str) {
        return String(str == null ? '' : str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    // ── Offline HTTP-Safe Clipboard Copy ─────────────────────────────────────
    async function copyText(text, label) {
        const val = String(text || '');
        if (!val) return false;
        let ok = false;
        if (navigator.clipboard && window.isSecureContext) {
            try {
                await navigator.clipboard.writeText(val);
                ok = true;
            } catch (_) {
                ok = false;
            }
        }
        if (!ok) {
            const ta = document.createElement('textarea');
            ta.value = val;
            ta.setAttribute('readonly', '');
            ta.style.position = 'fixed';
            ta.style.left = '-9999px';
            ta.style.top = '0';
            document.body.appendChild(ta);
            ta.focus();
            ta.select();
            try {
                ok = document.execCommand('copy');
            } catch (_) {
                ok = false;
            }
            document.body.removeChild(ta);
        }
        if (ok) {
            toast((label || 'Copied') + ' copied to clipboard', 'ok');
        } else {
            toast('Unable to copy automatically — select text manually', 'warn');
        }
        return ok;
    }

    // ── Toast Notification System ────────────────────────────────────────────
    function toast(message, type) {
        const stack = $('toastStack');
        if (!stack) return;
        const el = document.createElement('div');
        el.className = 'toast ' + (type || 'info');
        el.textContent = message;
        stack.appendChild(el);
        while (stack.children.length > 4) {
            stack.removeChild(stack.firstChild);
        }
        setTimeout(() => {
            el.style.opacity = '0';
            el.style.transform = 'translateY(6px)';
            el.style.transition = 'opacity 180ms ease, transform 180ms ease';
            setTimeout(() => { if (el.parentNode) el.parentNode.removeChild(el); }, 200);
        }, 3200);
    }

    // ── REST API Client ──────────────────────────────────────────────────────
    function buildAuthHeaders(extraHeaders) {
        const headers = Object.assign({ 'X-PTZ-Source': 'web' }, extraHeaders || {});
        if (state.userApiKey) {
            headers['X-API-Key'] = state.userApiKey;
        }
        if (state.webToken && !state.requireWebKey) {
            headers['X-Web-Token'] = state.webToken;
        }
        return headers;
    }

    async function apiCall(action, params, opts) {
        opts = opts || {};
        const method = opts.method || 'POST';
        const headers = buildAuthHeaders();
        let url = state.apiUrl;
        const fetchOpts = { method, headers, cache: 'no-store' };

        if (method === 'GET') {
            const qs = new URLSearchParams(Object.assign({ action }, params || {}));
            url = state.apiUrl + '?' + qs.toString();
        } else {
            headers['Content-Type'] = 'application/json';
            fetchOpts.body = JSON.stringify(Object.assign({ action }, params || {}));
        }

        let resp;
        try {
            resp = await fetch(url, fetchOpts);
        } catch (err) {
            if (!opts.silent) {
                toast('Server unreachable — check XAMPP / LAN connection', 'err');
            }
            return { ok: false, error: 'Network error', networkError: true };
        }

        let data = null;
        try {
            data = await resp.json();
        } catch (_) {
            data = { ok: false, error: 'Invalid JSON response (HTTP ' + resp.status + ')' };
        }

        if (resp.status === 401 || (data && data.code === 'UNAUTHORIZED')) {
            // If a stale stored API key caused 401 while a bootstrapped webToken exists,
            // clear the stale key and retry once with X-Web-Token before locking the UI.
            if (state.userApiKey && state.webToken && !opts._retriedWebToken) {
                state.userApiKey = '';
                safeStorageSet(STORAGE_KEY_API, '');
                return apiCall(action, params, Object.assign({}, opts, { _retriedWebToken: true }));
            }
            openUnlockModal('Authentication required. Please enter your API Key.');
            return { ok: false, unauthorized: true, error: data ? data.error : 'Unauthorized' };
        }

        if (!data || !data.ok) {
            if (!opts.silent) {
                toast((data && data.error) ? data.error : 'Command failed', 'err');
            }
        }
        return data || { ok: false, error: 'Empty response' };
    }

    // ── Unlock Modal (When Require Web Key is ON) ────────────────────────────
    function openUnlockModal(msg) {
        state.locked = true;
        const modal = $('modalUnlock');
        const errEl = $('unlockErrorMsg');
        if (errEl) {
            if (msg) {
                errEl.textContent = msg;
                errEl.classList.remove('hidden');
            } else {
                errEl.classList.add('hidden');
            }
        }
        if (modal) {
            modal.classList.remove('hidden');
            setTimeout(() => {
                const inp = $('unlockApiKeyInput');
                if (inp) inp.focus();
            }, 60);
        }
    }

    function closeUnlockModal() {
        state.locked = false;
        const modal = $('modalUnlock');
        if (modal) modal.classList.add('hidden');
    }

    // ── State Hydration & Rendering ──────────────────────────────────────────
    async function loadFullState(opts) {
        opts = opts || {};
        if (state.locked && !opts.force) return false;
        if (state.pollInFlight && opts.isPoll) return false;
        state.pollInFlight = true;

        try {
            const res = await apiCall('state', {}, { method: 'GET', silent: !!opts.isPoll });
            if (!res || !res.ok) {
                if (res && res.networkError) {
                    renderConnectionState(false, false);
                }
                return false;
            }

            if (res.network) state.network = res.network;
            if (Array.isArray(res.presets)) state.presets = res.presets;
            if (typeof res.active_preset === 'number') state.activePreset = res.active_preset;
            if (res.settings) state.settings = Object.assign({}, state.settings, res.settings);
            if (Array.isArray(res.image_profiles)) state.imageProfiles = res.image_profiles;
            if (Array.isArray(res.activity)) state.activity = res.activity;
            if (typeof res.api_key === 'string') {
                state.serverApiKey = res.api_key;
                // Drop stale cached localStorage API key if auth fell back to web_token
                if (res.auth_method === 'web_token' && state.userApiKey && state.userApiKey !== res.api_key) {
                    state.userApiKey = '';
                    safeStorageSet(STORAGE_KEY_API, '');
                }
            }
            state.requireWebKey = !!(state.settings && state.settings.require_web_key);

            state.cameraStatus = res.status || null;
            const connected = !!(res.connected && res.status && res.status.ok);
            const xuReady = !!(res.status && res.status.device && res.status.device.xu_peripheral);
            state.connected = connected;
            state.xuPeripheral = xuReady;

            renderConnectionState(connected, xuReady);
            renderNetworkUI();
            renderActiveTally();
            renderPresetsGrid();
            renderSettingsUI();
            renderCameraTelemetry(res.status);
            renderProfilesList();
            renderPatrolUI();
            renderApiPanel();
            renderActivityLog();

            if (opts.notify) {
                toast(connected ? 'Camera telemetry refreshed' : 'Server online — PTZ Pro 2 not detected', connected ? 'ok' : 'warn');
            }
            return true;
        } finally {
            state.pollInFlight = false;
        }
    }

    async function refreshStatusOnly() {
        const res = await apiCall('status', {}, { method: 'GET', silent: true });
        if (res && res.ok) {
            state.cameraStatus = res;
            state.connected = !!res.connected;
            state.xuPeripheral = !!(res.device && res.device.xu_peripheral);
            if (typeof res.active_preset === 'number') state.activePreset = res.active_preset;
            renderConnectionState(state.connected, state.xuPeripheral);
            renderActiveTally();
            renderCameraTelemetry(res);
        }
    }

    function renderConnectionState(online, xuReady) {
        const tally = $('connTally');
        const txt = $('connTallyText');
        const xu = $('xuBadge');
        if (tally && txt) {
            tally.classList.toggle('online', online);
            tally.classList.toggle('offline', !online);
            txt.textContent = online ? 'PTZ PRO 2 ONLINE' : 'OFFLINE';
        }
        if (xu) {
            xu.classList.toggle('hidden', !(online && xuReady));
        }
    }

    function renderNetworkUI() {
        const net = state.network || {};
        const primaryUrl = net.primary_url || window.location.href;
        const primaryApi = net.api_url || (primaryUrl.replace(/\/?$/, '/') + 'api.php');
        const localApi = net.local_api_url || 'http://localhost/ptz/api.php';

        const link = $('lanUrlLink');
        if (link) {
            link.href = primaryUrl;
            link.textContent = primaryUrl;
        }
        const lanInp = $('apiLanEndpoint');
        if (lanInp) lanInp.value = primaryApi;
        const locInp = $('apiLocalEndpoint');
        if (locInp) locInp.value = localApi;
    }

    function getPresetBySlot(slot) {
        return state.presets.find((p) => Number(p.slot) === Number(slot)) || null;
    }

    function renderActiveTally() {
        const el = $('activeTallyName');
        if (!el) return;
        if (state.activePreset >= 1 && state.activePreset <= 8) {
            const p = getPresetBySlot(state.activePreset);
            const name = p ? p.name : ('Preset ' + state.activePreset);
            el.textContent = 'P' + state.activePreset + ': ' + name;
        } else {
            el.textContent = 'HOME';
        }
    }

    function renderPresetsGrid() {
        const grid = $('presetsGrid');
        if (!grid) return;
        grid.classList.toggle('save-mode', state.presetMode === 'save');

        const slots = state.presets.length === 8 ? state.presets : Array.from({ length: 8 }, (_, idx) => ({
            slot: idx + 1,
            name: 'Preset ' + (idx + 1),
            color: '#06b6d4',
            hotkey: String(idx + 1),
            apply_image: false,
            saved: false,
            thumbnail: null
        }));

        grid.innerHTML = slots.map((p) => {
            const slot = Number(p.slot);
            const active = state.activePreset === slot;
            const color = /^#[0-9a-fA-F]{6}$/.test(p.color || '') ? p.color : '#06b6d4';
            const hk = p.hotkey || String(slot);
            const zoomLabel = p.zoom ? ((Number(p.zoom) / 100).toFixed(1) + 'x') : '';
            const statusText = active
                ? 'LIVE'
                : (p.saved ? ('Saved' + (zoomLabel ? ' · ' + zoomLabel : '')) : 'HW Slot');
            const thumbHtml = p.thumbnail
                ? '<div class="preset-thumb" style="background-image:url(\'' + escapeHtml(p.thumbnail) + '\')"></div><div class="preset-thumb-scrim"></div>'
                : '';
            const imgPill = p.apply_image ? '<span class="preset-img-pill" title="Restores saved image/optics on recall">IMG</span>' : '';

            return (
                '<div class="preset-card' + (active ? ' active' : '') + '" data-slot="' + slot + '" style="--preset-color:' + color + '" tabindex="0" role="button" aria-label="Preset ' + slot + ': ' + escapeHtml(p.name) + '">' +
                    '<span class="preset-accent-bar"></span>' +
                    thumbHtml +
                    '<div class="preset-card-top">' +
                        '<div class="preset-slot-group">' +
                            '<span class="preset-num">P' + slot + '</span>' +
                            '<span class="kbd">' + escapeHtml(hk) + '</span>' +
                        '</div>' +
                        '<button type="button" class="preset-edit-btn" data-edit-slot="' + slot + '" title="Edit Preset ' + slot + '" aria-label="Edit Preset ' + slot + '">&#9998;</button>' +
                    '</div>' +
                    '<div class="preset-name">' + escapeHtml(p.name || ('Preset ' + slot)) + '</div>' +
                    '<div class="preset-card-bottom">' +
                        '<span class="preset-state-tag' + (p.saved ? ' saved' : '') + '">' +
                            (active ? '<span class="tally-dot" style="width:6px;height:6px;background:var(--emerald-bright);"></span>' : '') +
                            escapeHtml(statusText) +
                        '</span>' +
                        imgPill +
                    '</div>' +
                '</div>'
            );
        }).join('');
    }

    function renderSettingsUI() {
        const s = state.settings || {};
        const chkInvert = $('chkInvertPt');
        if (chkInvert) chkInvert.checked = !!s.invert_pt;

        const chkReq = $('chkRequireWebKey');
        if (chkReq) chkReq.checked = !!s.require_web_key;

        // Highlight nearest step pulse chip
        const ms = Number(s.step_ms || 140);
        const speedBtns = document.querySelectorAll('#stepSpeedGroup [data-step-ms]');
        let bestBtn = null;
        let bestDiff = Infinity;
        speedBtns.forEach((btn) => {
            const diff = Math.abs(Number(btn.dataset.stepMs) - ms);
            if (diff < bestDiff) { bestDiff = diff; bestBtn = btn; }
            btn.classList.remove('active');
        });
        if (bestBtn) bestBtn.classList.add('active');

        // Sync patrol config when idle
        if (s.patrol && !state.patrol.running) {
            if (Array.isArray(s.patrol.slots) && s.patrol.slots.length > 0) {
                state.patrol.slots = s.patrol.slots.map(Number).filter((n) => n >= 1 && n <= 8);
            }
            const dwell = Number(s.patrol.dwell_sec || 8);
            state.patrol.dwellMs = dwell * 1000;
            const dSlider = $('sliderPatrolDwell');
            const dVal = $('valPatrolDwell');
            if (dSlider && !state.activeDragSliders.has('patrol_dwell')) dSlider.value = String(dwell);
            if (dVal) dVal.textContent = dwell + 's';
            const chkLoop = $('chkPatrolLoop');
            if (chkLoop) chkLoop.checked = s.patrol.loop !== false;
        }
    }

    function applySliderBounds(slider, propData) {
        if (!slider || !propData) return;
        if (typeof propData.min === 'number') slider.min = String(propData.min);
        if (typeof propData.max === 'number') slider.max = String(propData.max);
        if (typeof propData.step === 'number' && propData.step > 0) slider.step = String(propData.step);
    }

    function renderCameraTelemetry(status) {
        if (!status || !status.ok) return;
        const cam = status.camera || {};
        const img = status.image || {};

        // Zoom
        if (cam.zoom && typeof cam.zoom.value === 'number') {
            const zVal = Math.round(cam.zoom.value);
            const zSlider = $('zoomSlider');
            if (zSlider && !state.activeDragSliders.has('zoom')) {
                applySliderBounds(zSlider, cam.zoom);
                zSlider.value = String(zVal);
            }
            updateZoomReadout(zVal);
        }

        // Focus
        if (cam.focus) {
            const isAuto = !!cam.focus.auto;
            const fBtn = $('btnAutoFocus');
            const fSlider = $('sliderFocus');
            const fVal = $('valFocus');
            if (fBtn) {
                fBtn.classList.toggle('on', isAuto);
                fBtn.textContent = isAuto ? 'Auto' : 'Manual';
            }
            if (fSlider && !state.activeDragSliders.has('focus')) {
                applySliderBounds(fSlider, cam.focus);
                fSlider.value = String(cam.focus.value);
                fSlider.disabled = isAuto;
            }
            if (fVal) fVal.textContent = isAuto ? 'AUTO' : String(cam.focus.value);
        }

        // Exposure
        if (cam.exposure) {
            const isAuto = !!cam.exposure.auto;
            const eBtn = $('btnAutoExposure');
            const eSlider = $('sliderExposure');
            const eVal = $('valExposure');
            if (eBtn) {
                eBtn.classList.toggle('on', isAuto);
                eBtn.textContent = isAuto ? 'Auto' : 'Manual';
            }
            if (eSlider && !state.activeDragSliders.has('exposure')) {
                applySliderBounds(eSlider, cam.exposure);
                eSlider.value = String(cam.exposure.value);
                eSlider.disabled = isAuto;
            }
            if (eVal) eVal.textContent = isAuto ? 'AUTO' : String(cam.exposure.value);
        }

        // Low-Light Priority
        if (cam.low_light) {
            const chk = $('chkLowLight');
            if (chk) chk.checked = Number(cam.low_light.value) !== 0;
        }

        // White Balance
        if (img.white_balance) {
            const isAuto = !!img.white_balance.auto;
            const wBtn = $('btnAutoWb');
            const wSlider = $('sliderWb');
            const wVal = $('valWb');
            if (wBtn) {
                wBtn.classList.toggle('on', isAuto);
                wBtn.textContent = isAuto ? 'Auto' : 'Manual';
            }
            if (wSlider && !state.activeDragSliders.has('white_balance')) {
                applySliderBounds(wSlider, img.white_balance);
                wSlider.value = String(img.white_balance.value);
                wSlider.disabled = isAuto;
            }
            if (wVal) wVal.textContent = isAuto ? 'AUTO' : (img.white_balance.value + 'K');
            updateKelvinChips(isAuto ? null : Number(img.white_balance.value));
        }

        // Video ProcAmp Sliders
        const procMap = [
            ['brightness', 'sliderBrightness', 'valBrightness'],
            ['contrast', 'sliderContrast', 'valContrast'],
            ['saturation', 'sliderSaturation', 'valSaturation'],
            ['sharpness', 'sliderSharpness', 'valSharpness'],
            ['gain', 'sliderGain', 'valGain']
        ];
        procMap.forEach(([key, sliderId, valId]) => {
            const p = img[key];
            if (!p) return;
            const sl = $(sliderId);
            const vl = $(valId);
            if (sl && !state.activeDragSliders.has(key)) {
                applySliderBounds(sl, p);
                sl.value = String(p.value);
            }
            if (vl && !state.activeDragSliders.has(key)) {
                vl.textContent = String(p.value);
            }
        });

        // Backlight Compensation
        if (img.backlight_comp) {
            const chk = $('chkBacklight');
            if (chk) chk.checked = Number(img.backlight_comp.value) !== 0;
        }
    }

    function updateZoomReadout(val) {
        const num = Math.max(100, Math.min(1000, Number(val) || 100));
        const readout = $('zoomReadout');
        if (readout) readout.textContent = (num / 100).toFixed(2) + 'x';
        document.querySelectorAll('#zoomChips [data-zoom]').forEach((btn) => {
            const target = Number(btn.dataset.zoom);
            btn.classList.toggle('active', Math.abs(target - num) <= 15);
        });
    }

    function updateKelvinChips(kelvin) {
        document.querySelectorAll('#kelvinChips [data-wb]').forEach((btn) => {
            const target = Number(btn.dataset.wb);
            btn.classList.toggle('active', kelvin !== null && Math.abs(target - kelvin) <= 100);
        });
    }

    function renderProfilesList() {
        const wrap = $('profilesList');
        if (!wrap) return;
        if (!state.imageProfiles.length) {
            wrap.innerHTML = '<div style="font-size:12px;color:var(--text-muted);padding:4px 0;">No profiles available.</div>';
            return;
        }
        wrap.innerHTML = state.imageProfiles.map((prof) => {
            const delBtn = prof.builtin
                ? ''
                : '<button type="button" class="btn btn-sm btn-danger" data-delete-profile="' + escapeHtml(prof.id) + '" title="Delete custom profile">&times;</button>';
            return (
                '<div class="profile-item">' +
                    '<div class="profile-name" title="' + escapeHtml(prof.name) + '">' +
                        escapeHtml(prof.name) +
                        (prof.builtin ? '<span class="profile-tag">Built-in</span>' : '') +
                    '</div>' +
                    '<div style="display:flex;gap:5px;flex-shrink:0;">' +
                        '<button type="button" class="btn btn-sm btn-cyan" data-apply-profile="' + escapeHtml(prof.id) + '">Apply</button>' +
                        delBtn +
                    '</div>' +
                '</div>'
            );
        }).join('');
    }

    function renderPatrolUI() {
        const grid = $('patrolSlotsGrid');
        const countEl = $('patrolSelectedCount');
        if (!grid) return;

        const selected = new Set(state.patrol.slots);
        if (countEl) countEl.textContent = selected.size + ' selected';

        const currentSlot = state.patrol.running && state.patrol.slots.length
            ? state.patrol.slots[state.patrol.index % state.patrol.slots.length]
            : null;

        let html = '';
        for (let slot = 1; slot <= 8; slot++) {
            const p = getPresetBySlot(slot);
            const name = p ? p.name : ('Preset ' + slot);
            const isSel = selected.has(slot);
            const isCur = currentSlot === slot;
            html +=
                '<button type="button" class="patrol-slot-chip' + (isSel ? ' selected' : '') + (isCur ? ' current' : '') + '" data-patrol-slot="' + slot + '">' +
                    '<span class="mono">P' + slot + '</span>' +
                    '<span class="patrol-slot-sub">' + escapeHtml(name) + '</span>' +
                '</button>';
        }
        grid.innerHTML = html;

        const btnStart = $('btnPatrolStart');
        const btnPause = $('btnPatrolPause');
        const btnStop = $('btnPatrolStop');
        if (btnStart) btnStart.disabled = state.patrol.running && !state.patrol.paused;
        if (btnPause) {
            btnPause.disabled = !state.patrol.running;
            btnPause.textContent = state.patrol.paused ? 'Resume' : 'Pause';
        }
        if (btnStop) btnStop.disabled = !state.patrol.running;
    }

    function renderApiPanel() {
        const keyInp = $('apiKeyInput');
        if (keyInp) {
            keyInp.value = state.serverApiKey || '';
            keyInp.type = state.apiKeyVisible ? 'text' : 'password';
        }
        const toggleBtn = $('btnToggleApiKey');
        if (toggleBtn) toggleBtn.textContent = state.apiKeyVisible ? 'Hide' : 'Show';

        const apiUrl = (state.network && state.network.api_url) ? state.network.api_url : 'http://localhost/ptz/api.php';
        const displayKey = state.apiKeyVisible && state.serverApiKey ? state.serverApiKey : '<YOUR_API_KEY>';

        const snippets = {
            curlPreset1: 'curl -H "X-API-Key: ' + displayKey + '" "' + apiUrl + '?action=preset&slot=1"',
            curlHome:    'curl -H "X-API-Key: ' + displayKey + '" "' + apiUrl + '?action=home"',
            curlPan:     'curl -H "X-API-Key: ' + displayKey + '" "' + apiUrl + '?action=move_step&pan=1&tilt=0&ms=140"',
            curlZoom:    'curl -H "X-API-Key: ' + displayKey + '" "' + apiUrl + '?action=zoom&value=300"'
        };

        Object.keys(snippets).forEach((id) => {
            const el = $(id);
            if (el) el.textContent = snippets[id];
        });
    }

    function getRunnableCurl(id) {
        const apiUrl = (state.network && state.network.api_url) ? state.network.api_url : 'http://localhost/ptz/api.php';
        const key = state.serverApiKey || '<YOUR_API_KEY>';
        const map = {
            curlPreset1: 'curl -H "X-API-Key: ' + key + '" "' + apiUrl + '?action=preset&slot=1"',
            curlHome:    'curl -H "X-API-Key: ' + key + '" "' + apiUrl + '?action=home"',
            curlPan:     'curl -H "X-API-Key: ' + key + '" "' + apiUrl + '?action=move_step&pan=1&tilt=0&ms=140"',
            curlZoom:    'curl -H "X-API-Key: ' + key + '" "' + apiUrl + '?action=zoom&value=300"'
        };
        return map[id] || '';
    }

    function formatLocalTime(iso) {
        if (!iso) return '';
        const d = new Date(iso);
        if (isNaN(d.getTime())) return '';
        return d.toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
    }

    function renderActivityLog() {
        const wrap = $('activityList');
        if (!wrap) return;
        if (!state.activity || state.activity.length === 0) {
            wrap.innerHTML = '<div style="text-align:center;color:var(--text-muted);padding:24px 8px;font-size:12px;">No commands logged yet.</div>';
            return;
        }
        wrap.innerHTML = state.activity.map((item) => {
            const ok = item.ok !== false;
            const src = (item.source || 'api').toUpperCase();
            const ms = typeof item.ms === 'number' ? (item.ms + 'ms') : '';
            const t = formatLocalTime(item.ts);
            return (
                '<div class="activity-item">' +
                    '<div style="display:flex;flex-direction:column;gap:3px;align-items:flex-start;">' +
                        '<span class="activity-badge ' + (ok ? 'ok' : 'err') + '">' + (ok ? 'OK' : 'ERR') + '</span>' +
                        '<span class="activity-badge src">' + escapeHtml(src) + '</span>' +
                    '</div>' +
                    '<div class="activity-detail">' +
                        '<div class="activity-action">' + escapeHtml(item.detail || item.action || '') + '</div>' +
                        '<div class="activity-meta mono">' + escapeHtml(item.action || '') + (t ? ' · ' + escapeHtml(t) : '') + '</div>' +
                    '</div>' +
                    '<div class="activity-ms">' + escapeHtml(ms) + '</div>' +
                '</div>'
            );
        }).join('');
    }

    // ── Manual PTZ Motion Control (Safety-First) ─────────────────────────────
    function updateMotionBadge(text, active) {
        const badge = $('ptzMotionBadge');
        if (!badge) return;
        badge.textContent = text;
        badge.classList.toggle('online', !!active);
    }

    async function startMove(pan, tilt) {
        pan = Math.max(-1, Math.min(1, Number(pan) || 0));
        tilt = Math.max(-1, Math.min(1, Number(tilt) || 0));
        if (pan === 0 && tilt === 0) {
            return stopMotors();
        }
        if (state.isMoving && state.currentVec.pan === pan && state.currentVec.tilt === tilt) {
            return;
        }
        if (state.patrol.running) stopPatrol(true);

        const mySeq = ++state.moveSeq;
        state.isMoving = true;
        state.stopPending = false;
        state.currentVec = { pan, tilt };
        updateMotionBadge('P:' + (pan > 0 ? '+1' : pan) + ' T:' + (tilt > 0 ? '+1' : tilt), true);

        state.moveInFlight++;
        let res = null;
        try {
            res = await apiCall('move_start', { pan, tilt });
        } finally {
            state.moveInFlight = Math.max(0, state.moveInFlight - 1);
        }

        // Re-stop guard: if pointerup/stop fired while move_start was in flight,
        // guarantee a follow-up stop now that move_start has finished.
        if (state.stopPending || !state.isMoving) {
            if (state.moveInFlight === 0) {
                state.stopPending = false;
            }
            await apiCall('stop', {}, { silent: true });
            return;
        }

        if (state.moveSeq === mySeq && res && res.ok) {
            state.activePreset = 0;
            renderActiveTally();
            renderPresetsGrid();
        }
    }

    async function stopMotors(opts) {
        opts = opts || {};
        clearZoomHold();
        const wasMoving = state.isMoving || state.moveInFlight > 0;
        state.moveSeq++;
        state.isMoving = false;
        state.currentVec = { pan: 0, tilt: 0 };
        if (state.moveInFlight > 0) {
            state.stopPending = true;
        }
        updateMotionBadge('IDLE', false);
        document.querySelectorAll('.dpad-btn.pressed').forEach((b) => b.classList.remove('pressed'));

        if (wasMoving || opts.force) {
            const res = await apiCall('stop', {}, { silent: !opts.notify });
            if (opts.notify && res && res.ok) {
                toast('Motors stopped' + (res.ms ? ' (' + res.ms + 'ms)' : ''), 'warn');
            }
        }
    }

    async function stepMove(pan, tilt) {
        pan = Math.max(-1, Math.min(1, Number(pan) || 0));
        tilt = Math.max(-1, Math.min(1, Number(tilt) || 0));
        if (pan === 0 && tilt === 0) return;
        if (state.patrol.running) stopPatrol(true);

        const ms = Number(state.settings.step_ms || 140);
        updateMotionBadge('STEP ' + ms + 'ms', true);
        const res = await apiCall('move_step', { pan, tilt, ms });
        updateMotionBadge('IDLE', false);
        if (res && res.ok) {
            state.activePreset = 0;
            renderActiveTally();
            renderPresetsGrid();
        }
    }

    // ── Zoom Controls ────────────────────────────────────────────────────────
    function clearZoomHold() {
        if (state.zoomHoldTimer) {
            clearInterval(state.zoomHoldTimer);
            state.zoomHoldTimer = null;
        }
        const zOut = $('btnZoomOut');
        const zIn = $('btnZoomIn');
        if (zOut) zOut.classList.remove('pressed');
        if (zIn) zIn.classList.remove('pressed');
    }

    async function sendZoomStep(delta) {
        const res = await apiCall('zoom', { delta });
        if (res && res.ok && typeof res.value === 'number') {
            const sl = $('zoomSlider');
            if (sl && !state.activeDragSliders.has('zoom')) sl.value = String(res.value);
            updateZoomReadout(res.value);
        } else if (res && res.ok) {
            // Estimate next readout cleanly and refresh telemetry shortly
            const sl = $('zoomSlider');
            if (sl) {
                const next = Math.max(100, Math.min(1000, Number(sl.value) + delta));
                sl.value = String(next);
                updateZoomReadout(next);
            }
            setTimeout(refreshStatusOnly, 180);
        }
    }

    async function sendZoomValue(value, notify) {
        const clamped = Math.max(100, Math.min(1000, Math.round(Number(value) || 100)));
        const sl = $('zoomSlider');
        if (sl && !state.activeDragSliders.has('zoom')) sl.value = String(clamped);
        updateZoomReadout(clamped);
        const res = await apiCall('zoom', { value: clamped });
        if (notify && res && res.ok) {
            toast('Zoom set to ' + (clamped / 100).toFixed(1) + 'x' + (res.ms ? ' (' + res.ms + 'ms)' : ''), 'ok');
        }
    }

    // ── Preset Actions ───────────────────────────────────────────────────────
    function setPresetMode(mode) {
        state.presetMode = (mode === 'save') ? 'save' : 'recall';
        const btnRecall = $('btnModeRecall');
        const btnSave = $('btnModeSave');
        const banner = $('presetModeBanner');
        const bannerText = $('presetModeBannerText');
        const grid = $('presetsGrid');

        if (btnRecall) btnRecall.className = 'seg-btn' + (state.presetMode === 'recall' ? ' active-emerald' : '');
        if (btnSave) btnSave.className = 'seg-btn' + (state.presetMode === 'save' ? ' active-save' : '');
        if (grid) grid.classList.toggle('save-mode', state.presetMode === 'save');
        if (banner && bannerText) {
            banner.classList.toggle('save-mode', state.presetMode === 'save');
            if (state.presetMode === 'save') {
                bannerText.innerHTML = '<strong>PROGRAM / SAVE MODE</strong> — Click any slot 1–8 to overwrite its hardware camera memory with the current position.';
            } else {
                bannerText.innerHTML = '<strong>RECALL READY</strong> — Click any card or press <span class="kbd">1</span>–<span class="kbd">8</span> to recall. Hold <span class="kbd">Shift</span> + Click to save.';
            }
        }
    }

    async function recallPreset(slot, opts) {
        opts = opts || {};
        slot = Number(slot);
        if (slot < 1 || slot > 8) return;
        if (!opts.fromPatrol && state.patrol.running) stopPatrol(true);

        const res = await apiCall('preset', { slot });
        if (res && res.ok) {
            state.activePreset = slot;
            renderActiveTally();
            renderPresetsGrid();
            const name = (res.preset && res.preset.name) ? res.preset.name : ('Preset ' + slot);
            const msStr = res.ms ? (' (' + res.ms + 'ms)') : '';
            if (!opts.silent) {
                toast('Recalled Preset ' + slot + ': ' + name + msStr, 'ok');
            }
            setTimeout(refreshStatusOnly, 350);
        }
    }

    async function savePreset(slot) {
        slot = Number(slot);
        if (slot < 1 || slot > 8) return;
        const res = await apiCall('preset_save', { slot });
        if (res && res.ok) {
            if (Array.isArray(res.presets)) state.presets = res.presets;
            state.activePreset = slot;
            setPresetMode('recall');
            renderActiveTally();
            renderPresetsGrid();
            renderPatrolUI();
            const name = (res.preset && res.preset.name) ? res.preset.name : ('Preset ' + slot);
            toast('Saved Preset ' + slot + ' (' + name + ') to Camera Memory' + (res.ms ? ' (' + res.ms + 'ms)' : ''), 'ok');
        }
    }

    async function gotoHome() {
        if (state.patrol.running) stopPatrol(true);
        const res = await apiCall('home', {});
        if (res && res.ok) {
            state.activePreset = 0;
            renderActiveTally();
            renderPresetsGrid();
            toast('Camera moving to HOME' + (res.ms ? ' (' + res.ms + 'ms)' : ''), 'ok');
            setTimeout(refreshStatusOnly, 400);
        }
    }

    async function gotoPark() {
        if (state.patrol.running) stopPatrol(true);
        const res = await apiCall('park', {});
        if (res && res.ok) {
            state.activePreset = typeof res.active_preset === 'number' ? res.active_preset : 0;
            renderActiveTally();
            renderPresetsGrid();
            toast('Camera moving to PARK / PRIVACY' + (res.ms ? ' (' + res.ms + 'ms)' : ''), 'warn');
            setTimeout(refreshStatusOnly, 400);
        }
    }

    async function cyclePreset(dir) {
        if (state.patrol.running) stopPatrol(true);
        const res = await apiCall('preset_cycle', { dir });
        if (res && res.ok && res.slot) {
            state.activePreset = Number(res.slot);
            renderActiveTally();
            renderPresetsGrid();
            const name = (res.preset && res.preset.name) ? res.preset.name : ('Preset ' + res.slot);
            toast('Recalled Preset ' + res.slot + ': ' + name + (res.ms ? ' (' + res.ms + 'ms)' : ''), 'ok');
            setTimeout(refreshStatusOnly, 350);
        }
    }

    // ── Edit Preset Modal ────────────────────────────────────────────────────
    function openEditPresetModal(slot) {
        const p = getPresetBySlot(slot) || {
            slot, name: 'Preset ' + slot, color: '#06b6d4', hotkey: String(slot), apply_image: false, thumbnail: null
        };
        $('editPresetSlot').value = String(slot);
        $('modalEditPresetTitle').textContent = 'Edit Preset ' + slot;
        $('editPresetName').value = p.name || ('Preset ' + slot);
        const color = /^#[0-9a-fA-F]{6}$/.test(p.color || '') ? p.color : '#06b6d4';
        $('editPresetColor').value = color;
        syncColorSwatches(color);
        $('editPresetHotkey').value = String(p.hotkey || slot);
        $('editPresetApplyImage').checked = !!p.apply_image;

        const thumbRow = $('editThumbRow');
        const thumbImg = $('editThumbPreview');
        if (p.thumbnail && thumbRow && thumbImg) {
            thumbImg.src = p.thumbnail;
            thumbRow.classList.remove('hidden');
            thumbRow.style.display = 'flex';
        } else if (thumbRow) {
            thumbRow.classList.add('hidden');
            thumbRow.style.display = 'none';
        }

        $('modalEditPreset').classList.remove('hidden');
        setTimeout(() => $('editPresetName').focus(), 50);
    }

    function syncColorSwatches(hex) {
        const norm = (hex || '').toLowerCase();
        document.querySelectorAll('#editColorSwatches .color-swatch').forEach((sw) => {
            sw.classList.toggle('selected', (sw.dataset.color || '').toLowerCase() === norm);
        });
    }

    // ── Optics & Image Control Helpers ───────────────────────────────────────
    function schedulePropUpdate(propName, value, auto) {
        if (state.sliderTimers[propName]) {
            clearTimeout(state.sliderTimers[propName]);
        }
        state.sliderTimers[propName] = setTimeout(async () => {
            delete state.sliderTimers[propName];
            const payload = { name: propName, value: Number(value) };
            if (auto !== undefined && auto !== null) payload.auto = auto ? 1 : 0;
            await apiCall('prop', payload);
        }, 120);
    }

    async function setPropAuto(propName, enableAuto) {
        const sliderMap = {
            focus: ['sliderFocus', 'btnAutoFocus', 'valFocus', ''],
            exposure: ['sliderExposure', 'btnAutoExposure', 'valExposure', ''],
            white_balance: ['sliderWb', 'btnAutoWb', 'valWb', 'K']
        };
        const cfg = sliderMap[propName];
        if (!cfg) return;
        const sl = $(cfg[0]);
        const btn = $(cfg[1]);
        const vl = $(cfg[2]);
        const unit = cfg[3];

        const curVal = sl ? Number(sl.value) : 0;
        if (btn) {
            btn.classList.toggle('on', enableAuto);
            btn.textContent = enableAuto ? 'Auto' : 'Manual';
        }
        if (sl) sl.disabled = enableAuto;
        if (vl) vl.textContent = enableAuto ? 'AUTO' : (curVal + unit);
        if (propName === 'white_balance') updateKelvinChips(enableAuto ? null : curVal);

        const res = await apiCall('prop', { name: propName, value: curVal, auto: enableAuto ? 1 : 0 });
        if (res && res.ok) {
            toast(propName.replace('_', ' ') + ' set to ' + (enableAuto ? 'Auto' : 'Manual'), 'ok');
        }
    }

    async function toggleFeature(feature) {
        const res = await apiCall('toggle', { feature });
        if (res && res.ok) {
            toast(feature + ' ' + (res.enabled ? 'ON' : 'OFF'), 'ok');
            await refreshStatusOnly();
        }
    }

    // ── Auto-Patrol (Tour) Engine ────────────────────────────────────────────
    function persistPatrolSettings() {
        const dwell = Number($('sliderPatrolDwell').value || 8);
        const loop = !!$('chkPatrolLoop').checked;
        state.settings.patrol = {
            enabled: state.patrol.running,
            slots: state.patrol.slots.slice(),
            dwell_sec: dwell,
            loop
        };
        apiCall('settings_save', { patrol: state.settings.patrol }, { silent: true });
    }

    function updatePatrolProgressUI() {
        const statusEl = $('patrolStatusText');
        const countEl = $('patrolCountdown');
        const barEl = $('patrolProgressFill');

        if (!state.patrol.running) {
            if (statusEl) statusEl.textContent = 'Patrol Idle';
            if (countEl) countEl.textContent = '--';
            if (barEl) barEl.style.width = '0%';
            return;
        }

        const slots = state.patrol.slots;
        const curSlot = slots[state.patrol.index];
        const nextIdx = (state.patrol.index + 1) % slots.length;
        const loop = !!$('chkPatrolLoop').checked;
        const isLastNoLoop = !loop && state.patrol.index === slots.length - 1;
        const nextSlot = slots[nextIdx];
        const nextPreset = getPresetBySlot(nextSlot);
        const nextLabel = nextPreset ? ('P' + nextSlot + ' ' + nextPreset.name) : ('Preset ' + nextSlot);

        const secLeft = Math.max(0, Math.ceil(state.patrol.remainingMs / 1000));
        const pct = Math.max(0, Math.min(100, 100 - (state.patrol.remainingMs / Math.max(1, state.patrol.dwellMs)) * 100));

        if (statusEl) {
            if (state.patrol.paused) {
                statusEl.textContent = 'Paused on P' + curSlot;
            } else if (isLastNoLoop) {
                statusEl.textContent = 'Final stop: P' + curSlot + ' (finishing in ' + secLeft + 's)';
            } else {
                statusEl.textContent = 'Next: ' + nextLabel + ' in ' + secLeft + 's';
            }
        }
        if (countEl) countEl.textContent = (state.patrol.index + 1) + '/' + slots.length + ' · ' + secLeft + 's';
        if (barEl) barEl.style.width = pct.toFixed(1) + '%';
    }

    function startPatrol() {
        if (state.patrol.running && state.patrol.paused) {
            state.patrol.paused = false;
            state.patrol.lastTick = Date.now();
            renderPatrolUI();
            updatePatrolProgressUI();
            toast('Auto-Patrol resumed', 'ok');
            return;
        }
        if (state.patrol.slots.length < 1) {
            toast('Select at least 1 preset for Auto-Patrol', 'warn');
            return;
        }
        const dwellSec = Math.max(3, Math.min(60, Number($('sliderPatrolDwell').value || 8)));
        state.patrol.running = true;
        state.patrol.paused = false;
        state.patrol.index = 0;
        state.patrol.dwellMs = dwellSec * 1000;
        state.patrol.remainingMs = state.patrol.dwellMs;
        state.patrol.lastTick = Date.now();

        recallPreset(state.patrol.slots[0], { fromPatrol: true, silent: true });
        renderPatrolUI();
        updatePatrolProgressUI();
        toast('Auto-Patrol started (' + state.patrol.slots.length + ' presets, ' + dwellSec + 's dwell)', 'ok');

        if (state.patrol.timer) clearInterval(state.patrol.timer);
        state.patrol.timer = setInterval(() => {
            if (!state.patrol.running || state.patrol.paused) return;
            const now = Date.now();
            const dt = now - state.patrol.lastTick;
            state.patrol.lastTick = now;
            state.patrol.remainingMs -= dt;

            if (state.patrol.remainingMs <= 0) {
                const loop = !!$('chkPatrolLoop').checked;
                if (state.patrol.index + 1 >= state.patrol.slots.length) {
                    if (!loop) {
                        stopPatrol(false);
                        toast('Auto-Patrol tour completed', 'ok');
                        return;
                    }
                    state.patrol.index = 0;
                } else {
                    state.patrol.index++;
                }
                const dwell = Math.max(3, Math.min(60, Number($('sliderPatrolDwell').value || 8)));
                state.patrol.dwellMs = dwell * 1000;
                state.patrol.remainingMs = state.patrol.dwellMs;
                recallPreset(state.patrol.slots[state.patrol.index], { fromPatrol: true, silent: true });
                renderPatrolUI();
            }
            updatePatrolProgressUI();
        }, 200);
    }

    function togglePausePatrol() {
        if (!state.patrol.running) return;
        state.patrol.paused = !state.patrol.paused;
        state.patrol.lastTick = Date.now();
        renderPatrolUI();
        updatePatrolProgressUI();
        toast(state.patrol.paused ? 'Auto-Patrol paused' : 'Auto-Patrol resumed', 'warn');
    }

    function stopPatrol(silent) {
        if (state.patrol.timer) {
            clearInterval(state.patrol.timer);
            state.patrol.timer = null;
        }
        const wasRunning = state.patrol.running;
        state.patrol.running = false;
        state.patrol.paused = false;
        state.patrol.remainingMs = 0;
        renderPatrolUI();
        updatePatrolProgressUI();
        if (wasRunning && !silent) {
            toast('Auto-Patrol stopped', 'warn');
        }
    }

    // ── Collapsible Live Preview (Zero Camera Lock When Closed) ──────────────
    function setPreviewPanelOpen(open) {
        state.previewOpen = !!open;
        const body = $('previewBody');
        const btn = $('btnTogglePreview');
        const header = $('previewHeaderToggle');
        if (body) body.classList.toggle('hidden', !state.previewOpen);
        if (btn) btn.textContent = state.previewOpen ? 'Close' : 'Open';
        if (header) header.setAttribute('aria-expanded', state.previewOpen ? 'true' : 'false');

        if (!state.previewOpen) {
            stopLocalPreview();
        } else {
            populatePreviewDevices();
        }
    }

    async function populatePreviewDevices() {
        const sel = $('previewDeviceSelect');
        if (!sel || !navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return;
        try {
            const devices = await navigator.mediaDevices.enumerateDevices();
            const cams = devices.filter((d) => d.kind === 'videoinput');
            if (!cams.length) return;
            const prevVal = sel.value;
            sel.innerHTML = cams.map((d, i) => {
                const label = d.label || ('Camera ' + (i + 1));
                return '<option value="' + escapeHtml(d.deviceId) + '">' + escapeHtml(label) + '</option>';
            }).join('');
            if (prevVal && cams.some((c) => c.deviceId === prevVal)) {
                sel.value = prevVal;
            } else {
                const ptzCam = cams.find((c) => /ptz\s*pro|logitech/i.test(c.label || ''));
                if (ptzCam) sel.value = ptzCam.deviceId;
            }
        } catch (_) {}
    }

    async function startLocalPreview() {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            toast('Local browser preview requires localhost or HTTPS (camera control still works!)', 'warn');
            return;
        }
        stopLocalPreview();
        const sel = $('previewDeviceSelect');
        const deviceId = sel ? sel.value : '';
        const videoConstraints = deviceId
            ? { deviceId: { exact: deviceId }, width: { ideal: 1280 }, height: { ideal: 720 } }
            : { width: { ideal: 1280 }, height: { ideal: 720 } };

        try {
            const stream = await navigator.mediaDevices.getUserMedia({ video: videoConstraints, audio: false });
            state.previewStream = stream;
            const video = $('previewVideo');
            if (video) {
                video.srcObject = stream;
                await video.play().catch(() => {});
            }
            const ph = $('previewPlaceholder');
            if (ph) ph.classList.add('hidden');
            const badge = $('previewStatusBadge');
            if (badge) {
                badge.textContent = 'Preview Live (Local Browser)';
                badge.classList.add('live');
            }
            const btn = $('btnPreviewStream');
            if (btn) {
                btn.textContent = 'Stop Preview';
                btn.className = 'btn btn-sm btn-danger';
            }
            const cap = $('btnCaptureThumb');
            if (cap) cap.disabled = false;
            // Re-enumerate now that permission was granted so real camera names appear
            populatePreviewDevices();
            toast('Local camera preview active', 'ok');
        } catch (err) {
            toast('Could not open camera video (OBS/Zoom may be using it): ' + (err.message || err.name), 'warn');
        }
    }

    function stopLocalPreview() {
        if (state.previewStream) {
            state.previewStream.getTracks().forEach((t) => { try { t.stop(); } catch (_) {} });
            state.previewStream = null;
        }
        const video = $('previewVideo');
        if (video) video.srcObject = null;
        const ph = $('previewPlaceholder');
        if (ph) ph.classList.remove('hidden');
        const badge = $('previewStatusBadge');
        if (badge) {
            badge.textContent = 'Preview Off — Camera free for OBS/Zoom';
            badge.classList.remove('live');
        }
        const btn = $('btnPreviewStream');
        if (btn) {
            btn.textContent = 'Start Preview';
            btn.className = 'btn btn-sm btn-cyan';
        }
        const cap = $('btnCaptureThumb');
        if (cap) cap.disabled = true;
    }

    async function captureActivePresetThumbnail() {
        const video = $('previewVideo');
        if (!state.previewStream || !video || !video.videoWidth) {
            toast('Start Live Preview before capturing a thumbnail', 'warn');
            return;
        }
        let targetSlot = state.activePreset;
        if (targetSlot < 1 || targetSlot > 8) {
            const input = window.prompt('No preset active. Enter preset slot number (1–8) for this thumbnail:', '1');
            targetSlot = parseInt(input || '', 10);
            if (!(targetSlot >= 1 && targetSlot <= 8)) return;
        }

        const canvas = document.createElement('canvas');
        canvas.width = 320;
        canvas.height = 180;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.78);

        const res = await apiCall('preset_meta', { slot: targetSlot, thumbnail: dataUrl });
        if (res && res.ok) {
            if (Array.isArray(res.presets)) state.presets = res.presets;
            renderPresetsGrid();
            toast('Captured thumbnail for Preset ' + targetSlot, 'ok');
        }
    }

    // ── QR Code & Auto-Detected Network Modal (100% Offline SVG) ─────────────
    function buildNetworkEntries() {
        const net = state.network || {};
        const entries = [];
        const seen = new Set();

        if (Array.isArray(net.interfaces)) {
            net.interfaces.forEach((iface) => {
                if (!iface || !iface.url || seen.has(iface.url)) return;
                seen.add(iface.url);
                entries.push({
                    label: (iface.label || iface.type || 'Network') + (iface.primary ? ' (Primary LAN)' : ''),
                    sub: iface.adapter || iface.ip || '',
                    url: iface.url
                });
            });
        }
        if (net.primary_url && !seen.has(net.primary_url)) {
            seen.add(net.primary_url);
            entries.unshift({ label: 'Primary LAN', sub: net.primary_ip || '', url: net.primary_url });
        }
        if (net.tailscale_url && !seen.has(net.tailscale_url)) {
            seen.add(net.tailscale_url);
            entries.push({ label: 'Tailscale Remote', sub: net.tailscale_ip || '', url: net.tailscale_url });
        }
        if (net.local_url && !seen.has(net.local_url)) {
            seen.add(net.local_url);
            entries.push({ label: 'Localhost (This PC)', sub: '127.0.0.1', url: net.local_url });
        }
        if (entries.length === 0) {
            entries.push({ label: 'Current URL', sub: window.location.host, url: window.location.href });
        }
        return entries;
    }

    function renderQrForUrl(url) {
        state.activeQrUrl = url;
        const wrap = $('qrSvgContainer');
        const label = $('qrActiveUrl');
        if (label) label.textContent = url;
        if (wrap && window.PTZQR && typeof window.PTZQR.toSVG === 'function') {
            try {
                wrap.innerHTML = window.PTZQR.toSVG(url, { size: 210, quiet: 4, dark: '#0b0f14', light: '#ffffff' });
            } catch (err) {
                wrap.textContent = 'QR render error: ' + err.message;
            }
        }
        document.querySelectorAll('#qrNetworkList .net-item').forEach((item) => {
            item.classList.toggle('active-qr', item.dataset.url === url);
        });
    }

    function openQrModal() {
        const entries = buildNetworkEntries();
        const listEl = $('qrNetworkList');
        const initialUrl = (state.network && state.network.primary_url) || entries[0].url;

        if (listEl) {
            listEl.innerHTML = entries.map((e) => (
                '<div class="net-item" data-url="' + escapeHtml(e.url) + '" style="cursor:pointer;">' +
                    '<div class="net-item-info">' +
                        '<div class="net-item-label">' + escapeHtml(e.label) + (e.sub ? ' · ' + escapeHtml(e.sub) : '') + '</div>' +
                        '<div class="net-item-url">' + escapeHtml(e.url) + '</div>' +
                    '</div>' +
                    '<button type="button" class="btn btn-sm" data-copy-net-url="' + escapeHtml(e.url) + '">Copy</button>' +
                '</div>'
            )).join('');
        }

        renderQrForUrl(initialUrl);
        $('modalQr').classList.remove('hidden');
    }

    // ── Studio Tab Switching ─────────────────────────────────────────────────
    function switchTab(tabId) {
        state.activeTab = tabId;
        document.querySelectorAll('.studio-tabs .tab-btn').forEach((btn) => {
            const active = btn.dataset.tab === tabId;
            btn.classList.toggle('active', active);
            btn.setAttribute('aria-selected', active ? 'true' : 'false');
        });
        document.querySelectorAll('.tab-panel').forEach((panel) => {
            panel.classList.toggle('active', panel.id === 'tab-' + tabId);
        });
        if (tabId === 'activity') {
            refreshActivityOnly();
        }
    }

    async function refreshActivityOnly() {
        const res = await apiCall('activity', {}, { method: 'GET', silent: true });
        if (res && res.ok && Array.isArray(res.activity)) {
            state.activity = res.activity;
            renderActivityLog();
        }
    }

    // ── Virtual Analog Joystick Wiring ───────────────────────────────────────
    function initJoystick() {
        const pad = $('joystickPad');
        const puck = $('joystickPuck');
        const line = $('joystickVectorLine');
        const readout = $('joystickTelemetry');
        if (!pad || !puck || !line) return;

        let activePointerId = null;
        const maxRadius = 72;
        const deadzone = 0.24;

        function resetVisual() {
            pad.classList.remove('active');
            puck.style.transform = 'translate3d(0px, 0px, 0px)';
            line.setAttribute('x2', '107');
            line.setAttribute('y2', '107');
            line.setAttribute('opacity', '0');
            if (readout) readout.textContent = 'PAN 0  |  TILT 0  |  DRAG TO STEER';
        }

        function updateFromPointer(clientX, clientY) {
            const rect = pad.getBoundingClientRect();
            const cx = rect.left + rect.width / 2;
            const cy = rect.top + rect.height / 2;
            let dx = clientX - cx;
            let dy = clientY - cy;
            const dist = Math.hypot(dx, dy);
            if (dist > maxRadius) {
                dx = (dx / dist) * maxRadius;
                dy = (dy / dist) * maxRadius;
            }

            puck.style.transform = 'translate3d(' + dx.toFixed(1) + 'px, ' + dy.toFixed(1) + 'px, 0px)';
            line.setAttribute('x2', (107 + dx).toFixed(1));
            line.setAttribute('y2', (107 + dy).toFixed(1));
            line.setAttribute('opacity', dist > 6 ? '0.9' : '0');

            const nx = dx / maxRadius;
            const ny = -dy / maxRadius; // screen up -> positive tilt
            const pan = Math.abs(nx) >= deadzone ? (nx > 0 ? 1 : -1) : 0;
            const tilt = Math.abs(ny) >= deadzone ? (ny > 0 ? 1 : -1) : 0;

            if (readout) {
                const stateTxt = (pan !== 0 || tilt !== 0) ? 'MOVING' : 'DEADZONE';
                readout.textContent = 'PAN ' + (pan > 0 ? '+1' : pan) + '  |  TILT ' + (tilt > 0 ? '+1' : tilt) + '  |  ' + stateTxt;
            }

            if (pan === 0 && tilt === 0) {
                if (state.isMoving) stopMotors();
            } else {
                startMove(pan, tilt);
            }
        }

        function endDrag() {
            if (activePointerId === null) return;
            activePointerId = null;
            resetVisual();
            stopMotors();
        }

        pad.addEventListener('pointerdown', (e) => {
            if (e.button !== undefined && e.button !== 0) return;
            e.preventDefault();
            activePointerId = e.pointerId;
            try { pad.setPointerCapture(e.pointerId); } catch (_) {}
            pad.classList.add('active');
            updateFromPointer(e.clientX, e.clientY);
        });

        pad.addEventListener('pointermove', (e) => {
            if (e.pointerId !== activePointerId) return;
            e.preventDefault();
            updateFromPointer(e.clientX, e.clientY);
        });

        pad.addEventListener('pointerup', (e) => {
            if (e.pointerId !== activePointerId) return;
            endDrag();
        });

        pad.addEventListener('pointercancel', (e) => {
            if (e.pointerId !== activePointerId) return;
            endDrag();
        });

        pad.addEventListener('lostpointercapture', () => {
            endDrag();
        });

        window.addEventListener('blur', () => {
            if (activePointerId !== null) endDrag();
        });
    }

    // ── Event Binding ────────────────────────────────────────────────────────
    function bindEvents() {
        // Header buttons
        $('btnCopyLanUrl').addEventListener('click', () => {
            const url = (state.network && state.network.primary_url) || $('lanUrlLink').href;
            copyText(url, 'LAN URL');
        });
        $('btnOpenQr').addEventListener('click', openQrModal);
        $('btnOpenShortcuts').addEventListener('click', () => $('modalShortcuts').classList.remove('hidden'));
        $('btnJumpApi').addEventListener('click', () => {
            switchTab('api');
            const rightCol = document.querySelector('.studio-col-right');
            if (rightCol && window.innerWidth < 1280) {
                rightCol.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }
        });
        $('btnRefresh').addEventListener('click', () => loadFullState({ notify: true }));

        // Live Preview collapsible panel
        const togglePreview = () => setPreviewPanelOpen(!state.previewOpen);
        $('btnTogglePreview').addEventListener('click', (e) => {
            e.stopPropagation();
            togglePreview();
        });
        $('previewHeaderToggle').addEventListener('click', togglePreview);
        $('previewHeaderToggle').addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); togglePreview(); }
        });
        $('btnPreviewStream').addEventListener('click', () => {
            if (state.previewStream) stopLocalPreview();
            else startLocalPreview();
        });
        $('previewDeviceSelect').addEventListener('change', () => {
            if (state.previewStream) startLocalPreview();
        });
        $('btnToggleGrid').addEventListener('click', () => {
            state.gridOn = !state.gridOn;
            $('overlayThirds').classList.toggle('hidden', !state.gridOn);
            $('btnToggleGrid').classList.toggle('btn-cyan', state.gridOn);
        });
        $('btnToggleCrosshair').addEventListener('click', () => {
            state.crosshairOn = !state.crosshairOn;
            $('overlayCrosshair').classList.toggle('hidden', !state.crosshairOn);
            $('btnToggleCrosshair').classList.toggle('btn-cyan', state.crosshairOn);
        });
        $('btnCaptureThumb').addEventListener('click', captureActivePresetThumbnail);

        // PTZ Mode Switcher
        document.querySelectorAll('[data-ptz-mode]').forEach((btn) => {
            btn.addEventListener('click', () => {
                stopMotors();
                state.ptzMode = btn.dataset.ptzMode;
                document.querySelectorAll('[data-ptz-mode]').forEach((b) => {
                    const active = b.dataset.ptzMode === state.ptzMode;
                    b.classList.toggle('active', active);
                    b.setAttribute('aria-selected', active ? 'true' : 'false');
                });
                $('dpadView').classList.toggle('hidden', state.ptzMode === 'joystick');
                $('joystickView').classList.toggle('hidden', state.ptzMode !== 'joystick');
            });
        });

        // 8-Way D-Pad (Pointer-safe hold & step)
        document.querySelectorAll('#dpadGrid [data-pan]').forEach((btn) => {
            const pan = Number(btn.dataset.pan);
            const tilt = Number(btn.dataset.tilt);

            btn.addEventListener('pointerdown', (e) => {
                if (e.button !== undefined && e.button !== 0) return;
                e.preventDefault();
                btn.classList.add('pressed');
                if (state.ptzMode === 'step') {
                    stepMove(pan, tilt);
                } else {
                    try { btn.setPointerCapture(e.pointerId); } catch (_) {}
                    startMove(pan, tilt);
                }
            });

            const release = () => {
                btn.classList.remove('pressed');
                if (state.ptzMode !== 'step' && state.isMoving) {
                    stopMotors();
                }
            };

            btn.addEventListener('pointerup', release);
            btn.addEventListener('pointercancel', release);
            btn.addEventListener('lostpointercapture', release);
            btn.addEventListener('pointerleave', (e) => {
                if (!btn.hasPointerCapture || !btn.hasPointerCapture(e.pointerId)) {
                    release();
                }
            });
            btn.addEventListener('contextmenu', (e) => e.preventDefault());
        });

        $('btnDpadHome').addEventListener('click', gotoHome);

        // Step Speed Selector
        document.querySelectorAll('#stepSpeedGroup [data-step-ms]').forEach((btn) => {
            btn.addEventListener('click', async () => {
                const ms = Number(btn.dataset.stepMs);
                state.settings.step_ms = ms;
                renderSettingsUI();
                const res = await apiCall('settings_save', { step_ms: ms });
                if (res && res.ok) toast('Step pulse set to ' + ms + 'ms', 'ok');
            });
        });

        // Ceiling / Inverted Mount
        $('chkInvertPt').addEventListener('change', async (e) => {
            const invert = !!e.target.checked;
            state.settings.invert_pt = invert;
            const res = await apiCall('settings_save', { invert_pt: invert });
            if (res && res.ok) toast('Ceiling / Inverted mount ' + (invert ? 'ENABLED' : 'DISABLED'), 'ok');
        });

        // Emergency Stop
        $('btnEmergencyStop').addEventListener('click', () => {
            stopPatrol(true);
            stopMotors({ force: true, notify: true });
        });

        // Optical Zoom Hold/Click Buttons
        function wireZoomHoldBtn(btnId, dir) {
            const btn = $(btnId);
            if (!btn) return;
            const step = () => Number(state.settings.zoom_step || 45) * dir;
            btn.addEventListener('pointerdown', (e) => {
                if (e.button !== undefined && e.button !== 0) return;
                e.preventDefault();
                clearZoomHold();
                btn.classList.add('pressed');
                try { btn.setPointerCapture(e.pointerId); } catch (_) {}
                sendZoomStep(step());
                state.zoomHoldTimer = setInterval(() => sendZoomStep(step()), 220);
            });
            btn.addEventListener('pointerup', clearZoomHold);
            btn.addEventListener('pointercancel', clearZoomHold);
            btn.addEventListener('lostpointercapture', clearZoomHold);
            btn.addEventListener('contextmenu', (e) => e.preventDefault());
        }
        wireZoomHoldBtn('btnZoomOut', -1);
        wireZoomHoldBtn('btnZoomIn', 1);

        // Optical Zoom Slider (debounced smooth drag)
        const zoomSlider = $('zoomSlider');
        zoomSlider.addEventListener('pointerdown', () => state.activeDragSliders.add('zoom'));
        const releaseZoomDrag = () => state.activeDragSliders.delete('zoom');
        zoomSlider.addEventListener('pointerup', releaseZoomDrag);
        zoomSlider.addEventListener('pointercancel', releaseZoomDrag);
        zoomSlider.addEventListener('input', (e) => {
            const val = Number(e.target.value);
            updateZoomReadout(val);
            if (state.sliderTimers.zoom) clearTimeout(state.sliderTimers.zoom);
            state.sliderTimers.zoom = setTimeout(() => {
                delete state.sliderTimers.zoom;
                apiCall('zoom', { value: val }, { silent: true });
            }, 110);
        });
        zoomSlider.addEventListener('change', (e) => {
            releaseZoomDrag();
            if (state.sliderTimers.zoom) {
                clearTimeout(state.sliderTimers.zoom);
                delete state.sliderTimers.zoom;
            }
            sendZoomValue(Number(e.target.value), false);
        });

        // Zoom Preset Chips
        document.querySelectorAll('#zoomChips [data-zoom]').forEach((btn) => {
            btn.addEventListener('click', () => sendZoomValue(Number(btn.dataset.zoom), true));
        });

        // Preset Recall vs Save Mode
        $('btnModeRecall').addEventListener('click', () => setPresetMode('recall'));
        $('btnModeSave').addEventListener('click', () => setPresetMode('save'));
        $('btnPresetHome').addEventListener('click', gotoHome);
        $('btnPresetPark').addEventListener('click', gotoPark);
        $('btnPresetPrev').addEventListener('click', () => cyclePreset('prev'));
        $('btnPresetNext').addEventListener('click', () => cyclePreset('next'));

        // Delegated Clicks on Preset Cards & Edit Buttons
        $('presetsGrid').addEventListener('click', (e) => {
            const editBtn = e.target.closest('[data-edit-slot]');
            if (editBtn) {
                e.stopPropagation();
                openEditPresetModal(Number(editBtn.dataset.editSlot));
                return;
            }
            const card = e.target.closest('.preset-card[data-slot]');
            if (!card) return;
            const slot = Number(card.dataset.slot);
            if (state.presetMode === 'save' || e.shiftKey) {
                savePreset(slot);
            } else {
                recallPreset(slot);
            }
        });

        $('presetsGrid').addEventListener('keydown', (e) => {
            const card = e.target.closest('.preset-card[data-slot]');
            if (!card) return;
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                const slot = Number(card.dataset.slot);
                if (state.presetMode === 'save' || e.shiftKey) savePreset(slot);
                else recallPreset(slot);
            }
        });

        // Edit Preset Modal Form
        document.querySelectorAll('#editColorSwatches .color-swatch').forEach((sw) => {
            sw.addEventListener('click', () => {
                $('editPresetColor').value = sw.dataset.color;
                syncColorSwatches(sw.dataset.color);
            });
        });
        $('editPresetColor').addEventListener('input', (e) => syncColorSwatches(e.target.value));

        $('btnClearPresetThumb').addEventListener('click', async () => {
            const slot = Number($('editPresetSlot').value);
            const res = await apiCall('preset_meta', { slot, thumbnail: null });
            if (res && res.ok) {
                if (Array.isArray(res.presets)) state.presets = res.presets;
                $('editThumbRow').classList.add('hidden');
                $('editThumbRow').style.display = 'none';
                renderPresetsGrid();
                toast('Cleared thumbnail for Preset ' + slot, 'ok');
            }
        });

        $('btnModalSavePosition').addEventListener('click', async () => {
            const slot = Number($('editPresetSlot').value);
            await savePreset(slot);
        });

        $('formEditPreset').addEventListener('submit', async (e) => {
            e.preventDefault();
            const slot = Number($('editPresetSlot').value);
            const payload = {
                slot,
                name: $('editPresetName').value.trim() || ('Preset ' + slot),
                color: $('editPresetColor').value,
                hotkey: $('editPresetHotkey').value,
                apply_image: !!$('editPresetApplyImage').checked
            };
            const res = await apiCall('preset_meta', payload);
            if (res && res.ok) {
                if (Array.isArray(res.presets)) state.presets = res.presets;
                renderActiveTally();
                renderPresetsGrid();
                renderPatrolUI();
                $('modalEditPreset').classList.add('hidden');
                toast('Updated Preset ' + slot + ': ' + payload.name, 'ok');
            }
        });

        // Right Studio Tabs
        document.querySelectorAll('.studio-tabs .tab-btn').forEach((btn) => {
            btn.addEventListener('click', () => switchTab(btn.dataset.tab));
        });

        // Optics & Image Auto/Manual Toggles
        document.querySelectorAll('[data-auto-prop]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const prop = btn.dataset.autoProp;
                const nextAuto = !btn.classList.contains('on');
                setPropAuto(prop, nextAuto);
            });
        });

        // Optics & Image Sliders
        document.querySelectorAll('.studio-slider[data-prop]').forEach((slider) => {
            const prop = slider.dataset.prop;
            const valElMap = {
                focus: ['valFocus', ''],
                exposure: ['valExposure', ''],
                white_balance: ['valWb', 'K'],
                brightness: ['valBrightness', ''],
                contrast: ['valContrast', ''],
                saturation: ['valSaturation', ''],
                sharpness: ['valSharpness', ''],
                gain: ['valGain', '']
            };
            const isAutoCapable = prop === 'focus' || prop === 'exposure' || prop === 'white_balance';

            slider.addEventListener('pointerdown', () => state.activeDragSliders.add(prop));
            const release = () => state.activeDragSliders.delete(prop);
            slider.addEventListener('pointerup', release);
            slider.addEventListener('pointercancel', release);

            slider.addEventListener('input', (e) => {
                const v = Number(e.target.value);
                const info = valElMap[prop];
                if (info && $(info[0])) $(info[0]).textContent = v + info[1];
                if (prop === 'white_balance') updateKelvinChips(v);
                schedulePropUpdate(prop, v, isAutoCapable ? false : null);
            });

            slider.addEventListener('change', (e) => {
                release();
                const v = Number(e.target.value);
                schedulePropUpdate(prop, v, isAutoCapable ? false : null);
            });
        });

        // Quick White Balance Kelvin Chips
        document.querySelectorAll('#kelvinChips [data-wb]').forEach((btn) => {
            btn.addEventListener('click', async () => {
                const kelvin = Number(btn.dataset.wb);
                const wBtn = $('btnAutoWb');
                const wSlider = $('sliderWb');
                const wVal = $('valWb');
                if (wBtn) { wBtn.classList.remove('on'); wBtn.textContent = 'Manual'; }
                if (wSlider) { wSlider.disabled = false; wSlider.value = String(kelvin); }
                if (wVal) wVal.textContent = kelvin + 'K';
                updateKelvinChips(kelvin);
                const res = await apiCall('prop', { name: 'white_balance', value: kelvin, auto: 0 });
                if (res && res.ok) toast('White Balance set to ' + kelvin + 'K', 'ok');
            });
        });

        // Low-Light Priority & Backlight Comp
        $('chkLowLight').addEventListener('change', async (e) => {
            const on = !!e.target.checked;
            const res = await apiCall('prop', { name: 'low_light', value: on ? 1 : 0 });
            if (res && res.ok) toast('Low-Light Priority ' + (on ? 'ON' : 'OFF'), 'ok');
        });
        $('chkBacklight').addEventListener('change', async (e) => {
            const on = !!e.target.checked;
            const res = await apiCall('prop', { name: 'backlight_comp', value: on ? 1 : 0 });
            if (res && res.ok) toast('Backlight Compensation ' + (on ? 'ON' : 'OFF'), 'ok');
        });

        // Image Profiles
        $('profilesList').addEventListener('click', async (e) => {
            const applyBtn = e.target.closest('[data-apply-profile]');
            if (applyBtn) {
                const id = applyBtn.dataset.applyProfile;
                const res = await apiCall('profile_apply', { id });
                if (res && res.ok) {
                    if (res.status) renderCameraTelemetry(res.status);
                    toast('Applied profile: ' + ((res.profile && res.profile.name) || id), 'ok');
                }
                return;
            }
            const delBtn = e.target.closest('[data-delete-profile]');
            if (delBtn) {
                const id = delBtn.dataset.deleteProfile;
                if (!window.confirm('Delete this custom image profile?')) return;
                const res = await apiCall('profile_delete', { id });
                if (res && res.ok) {
                    if (Array.isArray(res.image_profiles)) state.imageProfiles = res.image_profiles;
                    renderProfilesList();
                    toast('Deleted custom image profile', 'warn');
                }
            }
        });

        $('btnSaveProfile').addEventListener('click', async () => {
            const inp = $('inputNewProfileName');
            const name = inp.value.trim();
            if (!name) {
                toast('Enter a name for the new image profile', 'warn');
                inp.focus();
                return;
            }
            const res = await apiCall('profile_save', { name });
            if (res && res.ok) {
                if (Array.isArray(res.image_profiles)) state.imageProfiles = res.image_profiles;
                inp.value = '';
                renderProfilesList();
                toast('Saved image profile: ' + name, 'ok');
            }
        });

        $('btnResetImage').addEventListener('click', async () => {
            if (!window.confirm('Reset all camera optics and image controls to factory defaults?')) return;
            const res = await apiCall('reset_image', {});
            if (res && res.ok) {
                if (res.status) renderCameraTelemetry(res.status);
                toast('Camera optics & image reset to defaults', 'ok');
            }
        });

        // Auto-Patrol Controls
        $('patrolSlotsGrid').addEventListener('click', (e) => {
            const chip = e.target.closest('[data-patrol-slot]');
            if (!chip) return;
            const slot = Number(chip.dataset.patrolSlot);
            const idx = state.patrol.slots.indexOf(slot);
            if (idx >= 0) {
                state.patrol.slots.splice(idx, 1);
            } else {
                state.patrol.slots.push(slot);
                state.patrol.slots.sort((a, b) => a - b);
            }
            renderPatrolUI();
            persistPatrolSettings();
        });

        const dwellSlider = $('sliderPatrolDwell');
        dwellSlider.addEventListener('pointerdown', () => state.activeDragSliders.add('patrol_dwell'));
        dwellSlider.addEventListener('pointerup', () => state.activeDragSliders.delete('patrol_dwell'));
        dwellSlider.addEventListener('input', (e) => {
            const sec = Number(e.target.value);
            $('valPatrolDwell').textContent = sec + 's';
            state.patrol.dwellMs = sec * 1000;
        });
        dwellSlider.addEventListener('change', () => {
            state.activeDragSliders.delete('patrol_dwell');
            persistPatrolSettings();
        });
        $('chkPatrolLoop').addEventListener('change', persistPatrolSettings);
        $('btnPatrolStart').addEventListener('click', startPatrol);
        $('btnPatrolPause').addEventListener('click', togglePausePatrol);
        $('btnPatrolStop').addEventListener('click', () => stopPatrol(false));

        // Stream Dock & API Panel
        document.querySelectorAll('[data-copy-input]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const inp = $(btn.dataset.copyInput);
                if (inp) copyText(inp.value, 'Endpoint URL');
            });
        });

        document.querySelectorAll('[data-copy-code]').forEach((btn) => {
            btn.addEventListener('click', () => {
                copyText(getRunnableCurl(btn.dataset.copyCode), 'cURL command');
            });
        });

        $('btnToggleApiKey').addEventListener('click', () => {
            state.apiKeyVisible = !state.apiKeyVisible;
            renderApiPanel();
        });

        $('btnCopyApiKey').addEventListener('click', () => {
            copyText(state.serverApiKey, 'API Key');
        });

        $('btnRegenApiKey').addEventListener('click', async () => {
            if (!window.confirm('Regenerate API Key? Any Stream Dock buttons or scripts using the old key will need the new key.')) return;
            const res = await apiCall('key_regenerate', {});
            if (res && res.ok && res.api_key) {
                state.serverApiKey = res.api_key;
                if (state.userApiKey || state.requireWebKey) {
                    state.userApiKey = res.api_key;
                    safeStorageSet(STORAGE_KEY_API, res.api_key);
                }
                state.apiKeyVisible = true;
                renderApiPanel();
                toast('New API Key generated — update Stream Dock if configured', 'warn');
            }
        });

        $('chkRequireWebKey').addEventListener('change', async (e) => {
            const req = !!e.target.checked;
            if (req && state.serverApiKey) {
                // Keep this admin browser authorized cleanly
                state.userApiKey = state.serverApiKey;
                safeStorageSet(STORAGE_KEY_API, state.serverApiKey);
            }
            const res = await apiCall('settings_save', { require_web_key: req });
            if (res && res.ok) {
                state.requireWebKey = req;
                state.settings.require_web_key = req;
                toast('Web UI API Key Gate ' + (req ? 'ENABLED' : 'DISABLED'), req ? 'warn' : 'ok');
            } else {
                e.target.checked = !req;
            }
        });

        // Export & Import Config
        $('btnExportConfig').addEventListener('click', async () => {
            try {
                const resp = await fetch(state.apiUrl + '?action=export', {
                    method: 'GET',
                    headers: buildAuthHeaders(),
                    cache: 'no-store'
                });
                if (!resp.ok) {
                    toast('Export failed (HTTP ' + resp.status + ')', 'err');
                    return;
                }
                const blob = await resp.blob();
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = 'ptz-pro2-config.json';
                document.body.appendChild(a);
                a.click();
                document.body.removeChild(a);
                URL.revokeObjectURL(url);
                toast('Exported ptz-pro2-config.json', 'ok');
            } catch (_) {
                toast('Export failed', 'err');
            }
        });

        $('btnImportConfig').addEventListener('click', () => $('importFileInput').click());
        $('importFileInput').addEventListener('change', async (e) => {
            const file = e.target.files && e.target.files[0];
            e.target.value = '';
            if (!file) return;
            try {
                const text = await file.text();
                const parsed = JSON.parse(text);
                const res = await apiCall('import', { config: parsed });
                if (res && res.ok) {
                    toast('Configuration imported successfully', 'ok');
                    await loadFullState();
                }
            } catch (err) {
                toast('Invalid JSON file: ' + err.message, 'err');
            }
        });

        // Activity Log Controls
        $('btnRefreshActivity').addEventListener('click', refreshActivityOnly);
        $('btnClearActivity').addEventListener('click', async () => {
            const res = await apiCall('activity', { clear: 1 });
            if (res && res.ok) {
                state.activity = [];
                renderActivityLog();
                toast('Activity log cleared', 'ok');
            }
        });

        // QR Modal Interactions
        $('btnCopyQrUrl').addEventListener('click', () => copyText(state.activeQrUrl, 'URL'));
        $('qrNetworkList').addEventListener('click', (e) => {
            const copyBtn = e.target.closest('[data-copy-net-url]');
            if (copyBtn) {
                e.stopPropagation();
                copyText(copyBtn.dataset.copyNetUrl, 'URL');
                return;
            }
            const item = e.target.closest('.net-item[data-url]');
            if (item) renderQrForUrl(item.dataset.url);
        });

        // Unlock Modal Form
        $('formUnlock').addEventListener('submit', async (e) => {
            e.preventDefault();
            const key = $('unlockApiKeyInput').value.trim();
            if (!key) return;
            state.userApiKey = key;
            const ok = await loadFullState({ force: true });
            if (ok) {
                safeStorageSet(STORAGE_KEY_API, key);
                $('unlockApiKeyInput').value = '';
                closeUnlockModal();
                toast('Unlocked PTZ Control Panel', 'ok');
            } else {
                state.userApiKey = '';
                safeStorageSet(STORAGE_KEY_API, '');
                openUnlockModal('Invalid API Key. Please check your key and try again.');
            }
        });

        // Generic Modal Close Buttons & Backdrop Click
        document.querySelectorAll('[data-close-modal]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const m = $(btn.dataset.closeModal);
                if (m) m.classList.add('hidden');
            });
        });
        ['modalQr', 'modalEditPreset', 'modalShortcuts'].forEach((id) => {
            const m = $(id);
            if (!m) return;
            m.addEventListener('click', (e) => {
                if (e.target === m) m.classList.add('hidden');
            });
        });

        // Safety Stops on Window Blur / Hide
        window.addEventListener('blur', () => {
            state.keyDirs.clear();
            clearZoomHold();
            if (state.isMoving) stopMotors();
        });
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState !== 'visible') {
                state.keyDirs.clear();
                clearZoomHold();
                if (state.isMoving) stopMotors();
            } else if (!state.locked) {
                loadFullState({ isPoll: true });
            }
        });
    }

    // ── Desktop Keyboard Hotkeys ─────────────────────────────────────────────
    function isTypingTarget(el) {
        if (!el) return false;
        const tag = (el.tagName || '').toUpperCase();
        return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
    }

    function isBlockingModalOpen() {
        return !($('modalEditPreset').classList.contains('hidden')) ||
               !($('modalUnlock').classList.contains('hidden'));
    }

    function computeKeyDirectionVector() {
        let pan = 0;
        let tilt = 0;
        if (state.keyDirs.has('left')) pan -= 1;
        if (state.keyDirs.has('right')) pan += 1;
        if (state.keyDirs.has('up')) tilt += 1;
        if (state.keyDirs.has('down')) tilt -= 1;
        return { pan, tilt };
    }

    function mapKeyToDir(e) {
        switch (e.key) {
            case 'ArrowUp': case 'w': case 'W': return 'up';
            case 'ArrowDown': case 's': case 'S': return 'down';
            case 'ArrowLeft': case 'a': case 'A': return 'left';
            case 'ArrowRight': case 'd': case 'D': return 'right';
            default: return null;
        }
    }

    function findPresetSlotByKeyEvent(e) {
        const code = String(e.code || '');
        const keyLower = String(e.key || '').toLowerCase();
        let codeDigit = '';
        if (/^Digit[0-9]$/.test(code)) codeDigit = code.charAt(5);
        else if (/^Numpad[0-9]$/.test(code)) codeDigit = code.charAt(6);
        const codeLetter = /^Key[A-Z]$/.test(code) ? code.charAt(3).toLowerCase() : '';
        const codeLower = code.toLowerCase();

        if (Array.isArray(state.presets) && state.presets.length > 0) {
            for (let i = 0; i < state.presets.length; i++) {
                const p = state.presets[i];
                if (!p) continue;
                const hk = String(p.hotkey || '').trim().toLowerCase();
                if (!hk) continue;
                if (
                    (codeDigit && hk === codeDigit) ||
                    (codeLetter && hk === codeLetter) ||
                    (keyLower && hk === keyLower) ||
                    (codeLower && hk === codeLower)
                ) {
                    return Number(p.slot);
                }
            }
            // Fallback to default 1..8 slot only if that slot has no custom hotkey overriding it
            if (codeDigit >= '1' && codeDigit <= '8') {
                const fallbackSlot = Number(codeDigit);
                const p = getPresetBySlot(fallbackSlot);
                if (!p || !String(p.hotkey || '').trim()) {
                    return fallbackSlot;
                }
            }
            return 0;
        }

        if (codeDigit >= '1' && codeDigit <= '8') {
            return Number(codeDigit);
        }
        return 0;
    }

    function bindKeyboardHotkeys() {
        window.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                ['modalQr', 'modalEditPreset', 'modalShortcuts'].forEach((id) => {
                    const m = $(id);
                    if (m) m.classList.add('hidden');
                });
                return;
            }

            if (state.locked || isTypingTarget(e.target) || isBlockingModalOpen()) return;
            if (e.ctrlKey || e.altKey || e.metaKey) return;

            // Shortcuts Help (?)
            if (e.key === '?') {
                e.preventDefault();
                $('modalShortcuts').classList.toggle('hidden');
                return;
            }

            // Emergency Stop (Space)
            if (e.code === 'Space') {
                e.preventDefault();
                state.keyDirs.clear();
                stopPatrol(true);
                stopMotors({ force: true, notify: true });
                return;
            }

            // Directional Pan / Tilt (WASD & Arrows)
            const dir = mapKeyToDir(e);
            if (dir) {
                e.preventDefault();
                if (state.ptzMode === 'step') {
                    if (e.repeat) return;
                    const vec = {
                        pan: dir === 'left' ? -1 : (dir === 'right' ? 1 : 0),
                        tilt: dir === 'up' ? 1 : (dir === 'down' ? -1 : 0)
                    };
                    stepMove(vec.pan, vec.tilt);
                } else {
                    if (!state.keyDirs.has(dir)) {
                        state.keyDirs.add(dir);
                        const vec = computeKeyDirectionVector();
                        startMove(vec.pan, vec.tilt);
                    }
                }
                return;
            }

            // Zoom Out / In (Q / - and E / = / +)
            if (e.key === 'q' || e.key === 'Q' || e.key === '-' || e.key === '_') {
                e.preventDefault();
                sendZoomStep(-Number(state.settings.zoom_step || 45));
                return;
            }
            if (e.key === 'e' || e.key === 'E' || e.key === '=' || e.key === '+') {
                e.preventDefault();
                sendZoomStep(Number(state.settings.zoom_step || 45));
                return;
            }

            // Home (H or 0)
            if (e.key === 'h' || e.key === 'H' || e.code === 'Digit0') {
                e.preventDefault();
                if (!e.repeat) gotoHome();
                return;
            }

            // Privacy Park (P)
            if (e.key === 'p' || e.key === 'P') {
                e.preventDefault();
                if (!e.repeat) gotoPark();
                return;
            }

            // Auto-Focus Toggle (F)
            if (e.key === 'f' || e.key === 'F') {
                e.preventDefault();
                if (!e.repeat) toggleFeature('autofocus');
                return;
            }

            // Cycle Presets ([ / ])
            if (e.key === '[') {
                e.preventDefault();
                if (!e.repeat) cyclePreset('prev');
                return;
            }
            if (e.key === ']') {
                e.preventDefault();
                if (!e.repeat) cyclePreset('next');
                return;
            }

            // Presets 1..8 & custom preset.hotkey (supports Shift+<hotkey> to save)
            const matchedSlot = findPresetSlotByKeyEvent(e);
            if (matchedSlot >= 1 && matchedSlot <= 8) {
                e.preventDefault();
                if (e.repeat) return;
                if (e.shiftKey || state.presetMode === 'save') {
                    savePreset(matchedSlot);
                } else {
                    recallPreset(matchedSlot);
                }
                return;
            }
        });

        window.addEventListener('keyup', (e) => {
            const dir = mapKeyToDir(e);
            if (!dir) return;
            if (state.keyDirs.has(dir)) {
                state.keyDirs.delete(dir);
                if (state.ptzMode !== 'step') {
                    const vec = computeKeyDirectionVector();
                    if (vec.pan === 0 && vec.tilt === 0) {
                        stopMotors();
                    } else {
                        startMove(vec.pan, vec.tilt);
                    }
                }
            }
        });
    }

    // ── Boot & Polling Loop ──────────────────────────────────────────────────
    function startPolling() {
        if (state.pollTimer) clearInterval(state.pollTimer);
        state.pollTimer = setInterval(() => {
            if (document.visibilityState === 'visible' && !state.locked && !state.isMoving && state.activeDragSliders.size === 0) {
                loadFullState({ isPoll: true });
            }
        }, 5000);
    }

    function init() {
        initJoystick();
        bindEvents();
        bindKeyboardHotkeys();
        renderNetworkUI();
        renderPatrolUI();
        renderApiPanel();

        if (state.requireWebKey && !state.userApiKey) {
            openUnlockModal();
        } else {
            loadFullState();
        }
        startPolling();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
