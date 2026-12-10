# Logitech PTZ Pro 2 — Mirabox / HotSpot Stream Dock Plugin

Native HTML WebView plugin for **Mirabox / HotSpot Stream Dock (v2.9+ / v3.10.x)** and Elgato-compatible decks, providing tactile hardware control over your **Logitech PTZ Pro 2** via the PTZ Web Control Panel REST API with API Key authentication.

---

## Features

- **3 Dedicated Stream Dock Actions**:
  1. **PTZ Preset Hotkey** (`com.logitech.ptzpro2.preset`) — Recall Presets 1–8 or Home on short press, optional **1.5-second Long Press to Save** straight into camera hardware memory (`SAVED!` confirmation), live **green active tally highlight**, and **automatic button title sync** with your custom Web Control Panel preset names.
  2. **PTZ Manual Control** (`com.logitech.ptzpro2.move`) — Pan Left/Right, Tilt Up/Down, 4 Diagonals, and Optical Zoom In/Out in either **Hold-to-Move (Continuous)** mode (immediate motor stop on key release) or **Precision Step** mode.
  3. **PTZ Quick Action** (`com.logitech.ptzpro2.action`) — One-button triggers for Home, Emergency Stop Motors, Next/Previous Preset, Privacy Park, Reset Image Defaults, and live-tally camera toggles (**Auto-Focus, Auto-Exposure, Auto White Balance, Backlight Comp, Low-Light Priority, Ceiling Invert**).
- **Enter Your API Key Once**: Global Settings share your Server API URL and API Key across every PTZ button automatically, while still supporting optional per-button overrides for multi-camera setups.
- **Deduplicated Live Sync**: Even with 8+ preset and toggle buttons on your deck, the plugin makes **only 1 lightweight `state` poll every 2.5 seconds** per server.
- **1-Click Connection Test & Preset Sync**: Verify connectivity, see live camera online status & auto-detected LAN URL, and populate the Preset dropdown with your real custom preset names right inside the Property Inspector.

---

## Step 1 — Install the Plugin

### Option A: 1-Click Installer (Recommended)
1. If you downloaded the ZIP from the Web Control Panel, **extract the entire ZIP** to a folder first.
2. Double-click **`install-streamdock-plugin.bat`**.
3. The script copies `com.logitech.ptzpro2.sdPlugin` into:
   ```text
   %APPDATA%\HotSpot\StreamDock\plugins\com.logitech.ptzpro2.sdPlugin
   ```
4. Restart **Stream Dock** (the installer will offer to restart it automatically if it is running).

### Option B: Manual Installation
Copy the entire `com.logitech.ptzpro2.sdPlugin` folder into:
```text
%APPDATA%\HotSpot\StreamDock\plugins\
```
Then completely quit Stream Dock from the Windows system tray and reopen it.

---

## Step 2 — Get Your API Key & Server URL

1. Make sure **XAMPP Apache** is running on the PC connected to the Logitech PTZ Pro 2.
2. Open the **PTZ Web Control Panel** in your browser:
   - On the same PC: `http://localhost/ptz/`
   - From another PC/tablet on the LAN: `http://<auto-detected-ip>/ptz/` (shown in the top header of the Web Control Panel, e.g., `http://192.168.1.100/ptz/`).
3. Click the **Stream Dock & API** tab in the right-hand studio panel.
4. Copy the **API Key** (and the **LAN API URL** if Stream Dock is running on a different PC than the camera).

---

## Step 3 — Configure Buttons in Stream Dock

1. In Stream Dock, find the **Logitech PTZ Pro 2** category in the right-hand actions sidebar.
2. Drag any of the 3 actions onto a key:
   - **PTZ Preset Hotkey**:
     - Choose **Preset 1–8** or **Home Position (0)**.
     - Keep **Sync button title with live Web Panel preset name** checked to automatically display your custom names (e.g., *Wide Stage*, *Podium*) on the LCD key.
     - Optionally enable **Allow Long Press (1.5s) to Save Preset to Camera** if you want to hold a preset key for 1.5 seconds to save the current framing directly to the PTZ Pro 2's hardware memory.
   - **PTZ Manual Control**:
     - Choose a **Direction / Axis** (Pan/Tilt, Diagonal, or Zoom In/Out).
     - Choose **Hold-to-Move (Continuous)** for smooth press-and-hold motion (releasing immediately stops the motors) or **Precision Step** for fine nudges (`40–1500 ms`).
   - **PTZ Quick Action**:
     - Pick any instant action (Goto Home, Emergency Stop Motors, Next/Previous Preset, Privacy Park, Reset Image Defaults) or live-tally toggle (Auto-Focus, Auto-Exposure, Auto White Balance, Backlight Comp, Low-Light Priority, Ceiling Invert).
3. Under **Server Connection & API Key**:
   - **Server API URL**: Keep `http://localhost/ptz/api.php` on the camera PC, or paste your LAN API URL (e.g., `http://192.168.1.100/ptz/api.php`) if controlling over the network.
   - **API Key**: Paste the 32-character API key from the Web Control Panel.
   - Leave **Save URL & API Key globally for all PTZ buttons** checked so every additional PTZ button inherits your connection automatically!
4. Click **Test Connection & Sync Presets**. You should see a green confirmation:
   ```text
   Connected! PTZ Pro 2 Online (LAN: http://192.168.1.100/ptz/)
   ```

---

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| **Plugin doesn't appear in Stream Dock** | Confirm `manifest.json` exists at `%APPDATA%\HotSpot\StreamDock\plugins\com.logitech.ptzpro2.sdPlugin\manifest.json`, then fully quit Stream Dock from the system tray (not just closing the window) and reopen it. |
| **Red warning triangle / `Invalid API Key (401)`** | Re-copy the API Key from **PTZ Web Control Panel → Stream Dock & API** (if you recently regenerated the key, paste the new one with **Save globally** checked and click **Test Connection**). |
| **`Server Unreachable`** | Verify **Apache** is started in XAMPP Control Panel. If connecting from another PC on the LAN, ensure Windows Firewall allows TCP port 80 for Apache (`httpd.exe`) and verify the current LAN IP shown in the Web Control Panel header. |
| **Button says Connected — Camera Offline** | Check the USB cable to the Logitech PTZ Pro 2 and click Refresh in the Web Control Panel to confirm Windows detects the camera. |
| **Custom preset names aren't updating on keys** | Ensure **Sync button title with live Web Panel preset name** is enabled on the preset key and that you haven't cleared/locked the title in Stream Dock. |
