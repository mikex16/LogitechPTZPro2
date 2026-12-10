# Logitech PTZ Pro 2 — Web Control Panel, PC Hotkeys & Stream Dock Plugin

A self-hosted, 100% offline-capable broadcast control suite for the **Logitech PTZ Pro 2** (`USB\VID_046D&PID_085F`) on Windows + XAMPP. Control your camera from any PC, phone, or tablet on your LAN, via global Windows keyboard hotkeys, or directly from a **Mirabox / HotSpot Stream Dock** with API key authentication.

## Features

- **Native Hardware Control (`bin/ptz-cli.exe`)**
  - DirectShow (`IAMCameraControl` + `IAMVideoProcAmp`) + **Logitech UVC Extension Unit (`LOGITECH_XU_PERIPHERAL_CONTROL`)** driver written in zero-dependency C#.
  - Unlocks **8 native hardware camera presets + Home** directly in PTZ Pro 2 firmware (Presets 1–3 sync with the physical IR remote).
  - Supports smooth press-and-hold Pan/Tilt, precision timed Step/Jog (`40–1500 ms`), 1.0x–10.0x Optical Zoom, Auto/Manual Focus, Exposure, Low-Light Priority, White Balance (Kelvin), Brightness, Contrast, Saturation, Sharpness, Gain, and Backlight Compensation.
- **Broadcast-Grade Offline Web Control Panel (`index.php`)**
  - **Automatic IP Detection**: Dynamically detects your active Wi-Fi/Ethernet LAN IP, Tailscale IP, and `localhost` — zero hardcoded IP configuration required.
  - **Offline QR Code**: Scan from any phone or tablet on the same network for mobile touch control (zero external CDNs).
  - **Manual PTZ & Zoom**: 8-way tactile D-pad (Hold-to-Move or Step/Jog), Virtual Analog Joystick, Ceiling/Inverted Mount toggle, Emergency Stop (`Space`), 10x zoom slider & quick zoom chips (`1x`–`10x`).
  - **Quick Hotkey Presets (1–8 + Home + Park)**: Custom names, colors, custom keyboard hotkeys, safe Recall vs. Save/Program mode (`Shift+1`–`8`), optional per-preset image profile restore, and Prev/Next cycling.
  - **Optics & Image Studio + Profiles**: Built-in starter profiles (*Studio Balanced*, *Bright Daylight*, *Low-Light Arena*), custom profile saving, and factory reset.
  - **Auto-Patrol (Camera Tour)**: Multi-preset automated tour with configurable dwell time and loop control.
  - **On-Demand Live Preview**: Kept closed by default so OBS/Zoom/Teams always have free camera access; toggle open for local framing with Rule-of-Thirds grid, crosshair, and preset thumbnail capture.
- **Windows PC Global Hotkey Companion (`desktop/Launch-PTZ-Desktop.bat`)**
  - Lightweight Windows System Tray app (`bin/PTZ-Pro2-Desktop.exe`) that registers global hotkeys (`Ctrl+Alt+1..8`, `Ctrl+Alt+H`, `Ctrl+Alt+Arrows`, `Ctrl+Alt+PgUp/PgDn`, `Ctrl+Alt+0`) so you can control the camera even while OBS or Zoom is in focus.
- **Stream Dock Plugin with API Key (`streamdock/com.logitech.ptzpro2.sdPlugin`)**
  - Native HotSpot / Mirabox Stream Dock HTML plugin with 3 actions (**PTZ Preset Hotkey**, **PTZ Manual Control**, **PTZ Quick Action**), live active-preset tally sync, optional long-press save, global API key sharing, and a one-click installer (`streamdock/install-streamdock-plugin.bat`) plus in-browser `.zip` download (`download-plugin.php`).

---

## Quick Start (Windows + XAMPP)

1. Clone or copy this repository into your XAMPP web root:
   ```bash
   cd C:\xampp\htdocs
   git clone https://github.com/mikex16/LogitechPTZPro2.git ptz
   ```
2. Start **Apache** in XAMPP (port 80) and plug in your **Logitech PTZ Pro 2** via USB.
3. Open the Control Panel in your browser:
   - On the host PC: `http://localhost/ptz/`
   - From another device on your LAN: `http://<YOUR-PC-IP>/ptz/` *(auto-detected and displayed with a QR code in the header)*
4. On first request, the backend automatically creates `data/config.json` with a cryptographically random 32-character **API Key** and **Web Token**.

### Rebuilding the Native C# Tools (Optional)

Prebuilt x64 binaries (`bin/ptz-cli.exe` and `bin/PTZ-Pro2-Desktop.exe`) are compiled from `bin/ptz-cli.cs` and `desktop/ptz-tray.cs` using the built-in Windows .NET Framework 4.x compiler (`csc.exe`). To recompile locally at any time:

```bat
bin\build.bat
```

### Installing the Stream Dock Plugin

1. Run `streamdock\install-streamdock-plugin.bat` (or click **Download Stream Dock Plugin (.zip)** inside the Web Control Panel's **Stream Dock** tab).
2. Restart Stream Dock from the Windows system tray.
3. Drag any **Logitech PTZ Pro 2** action onto a key, paste your **API Key** from the Web Control Panel's **Stream Dock** tab, and click **Test Connection & Sync Presets**.

See [`streamdock/README.md`](streamdock/README.md) for full Stream Dock setup and troubleshooting details.

---

## REST API & Webhook Usage

All control endpoints live at `http://<YOUR-PC-IP>/ptz/api.php` and accept both `GET` and `POST` (JSON or form) with `X-API-Key: <YOUR_API_KEY>` (or `?api_key=<YOUR_API_KEY>`):

```bash
# Health check
curl "http://localhost/ptz/api.php?action=ping"

# Recall Hardware Preset 1
curl -H "X-API-Key: YOUR_API_KEY" "http://localhost/ptz/api.php?action=preset&slot=1"

# Save Current Position to Preset 2
curl -H "X-API-Key: YOUR_API_KEY" "http://localhost/ptz/api.php?action=preset_save&slot=2"

# Move to Home
curl -H "X-API-Key: YOUR_API_KEY" "http://localhost/ptz/api.php?action=home"

# Set Optical Zoom (100 = 1.0x .. 1000 = 10.0x)
curl -H "X-API-Key: YOUR_API_KEY" "http://localhost/ptz/api.php?action=zoom&value=300"

# Step Pan Right (140 ms)
curl -H "X-API-Key: YOUR_API_KEY" "http://localhost/ptz/api.php?action=move_step&pan=1&tilt=0&ms=140"
```

---

## Security & Privacy

- **No Secrets Committed**: `data/config.json` (which stores your local `api_key`, `web_token`, custom thumbnails, and settings) and `data/activity.json` are excluded via `.gitignore` and auto-generated locally on first run.
- **Direct Directory Protection**: `.htaccess` rules return HTTP `403 Forbidden` for direct web access to `data/`, `bin/`, `lib/`, and `desktop/`.
- **Optional Web UI Lock**: Enable **Require API Key for Web UI** in the **Stream Dock** tab if your LAN is shared with untrusted devices.
- **Never Commit `data/config.json`**: If you ever expose your API key accidentally, click **Regenerate Key** in the **Stream Dock** tab to invalidate it immediately.

---

## Project Structure

```text
├── index.php                                  # Offline dark-studio Web Control Panel
├── api.php                                    # JSON REST API with CORS & API-key auth
├── download-plugin.php                        # Dynamic Stream Dock plugin .zip bundler
├── .htaccess                                  # Denies HTTP access to data/bin/lib/desktop
├── assets/
│   ├── css/style.css                          # Responsive studio UI stylesheet
│   └── js/{app.js,qr.js}                      # Controller logic, hotkeys, offline QR generator
├── bin/
│   ├── ptz-cli.cs / ptz-cli.exe               # DirectShow + Logitech UVC XU CLI engine
│   ├── PTZ-Pro2-Desktop.exe                   # Windows System Tray global hotkey companion
│   └── build.bat                              # Recompiles both C# binaries with csc.exe
├── desktop/
│   ├── ptz-tray.cs                            # Tray companion source
│   └── Launch-PTZ-Desktop.bat                 # One-click launcher
├── lib/
│   ├── camera.php                             # Safe CLI runner
│   ├── config.php                             # Atomic config & activity store
│   └── network.php                            # Dynamic LAN/Tailscale IP auto-detector
├── data/
│   ├── .htaccess                              # Blocks direct web reads
│   └── config.example.json                    # Sanitized template (real config.json is gitignored)
└── streamdock/
    ├── com.logitech.ptzpro2.sdPlugin/         # Ready-to-install Stream Dock plugin
    ├── install-streamdock-plugin.bat          # One-click Windows installer
    └── README.md                              # Stream Dock setup guide
```
