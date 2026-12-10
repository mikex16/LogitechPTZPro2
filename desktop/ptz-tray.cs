using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Globalization;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace PtzPro2Desktop
{
    internal static class NativeMethods
    {
        public const int WM_HOTKEY = 0x0312;

        public const uint MOD_ALT = 0x0001;
        public const uint MOD_CONTROL = 0x0002;
        public const uint MOD_SHIFT = 0x0004;
        public const uint MOD_WIN = 0x0008;
        public const uint MOD_NOREPEAT = 0x4000;

        [DllImport("user32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool RegisterHotKey(IntPtr hWnd, int id, uint fsModifiers, uint vk);

        [DllImport("user32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool UnregisterHotKey(IntPtr hWnd, int id);

        [DllImport("user32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool DestroyIcon(IntPtr hIcon);
    }

    internal sealed class HotkeyWindow : NativeWindow, IDisposable
    {
        public event Action<int> HotkeyPressed;
        private bool _disposed;

        public HotkeyWindow()
        {
            CreateParams cp = new CreateParams();
            cp.Caption = "PTZPro2HotkeyMessageWindow";
            CreateHandle(cp);
        }

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == NativeMethods.WM_HOTKEY)
            {
                int id = m.WParam.ToInt32();
                Action<int> handler = HotkeyPressed;
                if (handler != null)
                {
                    handler(id);
                }
            }
            base.WndProc(ref m);
        }

        public void Dispose()
        {
            if (!_disposed)
            {
                _disposed = true;
                if (Handle != IntPtr.Zero)
                {
                    DestroyHandle();
                }
            }
        }
    }

    internal sealed class PresetEntry
    {
        public int Slot;
        public string Name;
        public bool Saved;
    }

    internal sealed class PtzTrayContext : ApplicationContext
    {
        private const string LocalApiUrl = "http://localhost/ptz/api.php";
        private const string DefaultWebUrl = "http://localhost/ptz/";

        private const int HK_PRESET_BASE = 1; // 1..8
        private const int HK_HOME = 10;
        private const int HK_PAN_LEFT = 11;
        private const int HK_PAN_RIGHT = 12;
        private const int HK_TILT_UP = 13;
        private const int HK_TILT_DOWN = 14;
        private const int HK_ZOOM_IN = 15;
        private const int HK_ZOOM_OUT = 16;
        private const int HK_STOP = 17;

        private readonly SynchronizationContext _uiSync;
        private readonly HotkeyWindow _hotkeyWindow;
        private readonly NotifyIcon _trayIcon;
        private readonly ContextMenuStrip _menu;
        private readonly Icon _iconActive;
        private readonly Icon _iconPaused;

        private readonly ToolStripMenuItem _headerItem;
        private readonly ToolStripMenuItem _openPanelItem;
        private readonly ToolStripMenuItem[] _presetItems = new ToolStripMenuItem[8];
        private readonly ToolStripMenuItem _homeItem;
        private readonly ToolStripMenuItem _stopItem;
        private readonly ToolStripMenuItem _toggleHotkeysItem;
        private readonly ToolStripMenuItem _helpItem;
        private readonly ToolStripMenuItem _reloadItem;
        private readonly ToolStripMenuItem _exitItem;

        private readonly List<int> _registeredIds = new List<int>();
        private readonly object _configLock = new object();

        private string _configPath;
        private string _apiKey = string.Empty;
        private string _webPanelUrl = DefaultWebUrl;
        private int _zoomStep = 45;
        private int _activePreset = 0;
        private readonly PresetEntry[] _presets = new PresetEntry[8];

        private bool _hotkeysEnabled = true;
        private int _hotkeysRegisteredCount = 0;
        private int _hotkeysTotalCount = 0;
        private int _inFlightCommands = 0;
        private FileSystemWatcher _configWatcher;
        private System.Windows.Forms.Timer _watcherDebounce;
        private bool _disposed;

        public PtzTrayContext()
        {
            _uiSync = SynchronizationContext.Current ?? new WindowsFormsSynchronizationContext();
            _configPath = ResolveConfigPath();

            for (int i = 0; i < 8; i++)
            {
                _presets[i] = new PresetEntry();
                _presets[i].Slot = i + 1;
                _presets[i].Name = "Preset " + (i + 1).ToString(CultureInfo.InvariantCulture);
                _presets[i].Saved = false;
            }

            _iconActive = CreateCameraIcon(true);
            _iconPaused = CreateCameraIcon(false);

            _hotkeyWindow = new HotkeyWindow();
            _hotkeyWindow.HotkeyPressed += OnHotkeyPressed;

            _menu = new ContextMenuStrip();
            _menu.Opening += OnMenuOpening;

            _headerItem = new ToolStripMenuItem("Logitech PTZ Pro 2");
            _headerItem.Enabled = false;
            _headerItem.Font = new Font(_menu.Font, FontStyle.Bold);
            _menu.Items.Add(_headerItem);

            _openPanelItem = new ToolStripMenuItem("Open Web Control Panel");
            _openPanelItem.Font = new Font(_menu.Font, FontStyle.Bold);
            _openPanelItem.Click += OnOpenWebPanel;
            _menu.Items.Add(_openPanelItem);

            _menu.Items.Add(new ToolStripSeparator());

            for (int i = 0; i < 8; i++)
            {
                int slot = i + 1;
                ToolStripMenuItem item = new ToolStripMenuItem();
                item.Tag = slot;
                item.Click += OnPresetMenuClick;
                _presetItems[i] = item;
                _menu.Items.Add(item);
            }

            _menu.Items.Add(new ToolStripSeparator());

            _homeItem = new ToolStripMenuItem("Home  (Ctrl+Alt+H)");
            _homeItem.Click += OnHomeClick;
            _menu.Items.Add(_homeItem);

            _stopItem = new ToolStripMenuItem("Stop Motors  (Ctrl+Alt+0)");
            _stopItem.Click += OnStopClick;
            _menu.Items.Add(_stopItem);

            _menu.Items.Add(new ToolStripSeparator());

            _toggleHotkeysItem = new ToolStripMenuItem("Global Hotkeys Enabled");
            _toggleHotkeysItem.Checked = true;
            _toggleHotkeysItem.Click += OnToggleHotkeys;
            _menu.Items.Add(_toggleHotkeysItem);

            _helpItem = new ToolStripMenuItem("Hotkey Reference...");
            _helpItem.Click += OnShowHotkeyHelp;
            _menu.Items.Add(_helpItem);

            _reloadItem = new ToolStripMenuItem("Reload Config");
            _reloadItem.Click += OnReloadConfigClick;
            _menu.Items.Add(_reloadItem);

            _menu.Items.Add(new ToolStripSeparator());

            _exitItem = new ToolStripMenuItem("Exit");
            _exitItem.Click += OnExitClick;
            _menu.Items.Add(_exitItem);

            _trayIcon = new NotifyIcon();
            _trayIcon.Icon = _iconActive;
            _trayIcon.Text = "Logitech PTZ Pro 2 — Hotkeys ON";
            _trayIcon.ContextMenuStrip = _menu;
            _trayIcon.Visible = true;
            _trayIcon.DoubleClick += OnOpenWebPanel;

            LoadConfigFromDisk();
            RefreshMenuLabels();
            RegisterAllHotkeys();
            SetupConfigWatcher();

            // Fetch auto-detected LAN URL & live active preset in background
            RefreshNetworkAndStateAsync(false);

            string startupMsg = _hotkeysRegisteredCount == _hotkeysTotalCount
                ? "Global hotkeys active (Ctrl+Alt+1..8, H, Arrows, PgUp/PgDn, 0)."
                : string.Format(CultureInfo.InvariantCulture,
                    "{0}/{1} global hotkeys registered (some shortcuts may be in use by another app).",
                    _hotkeysRegisteredCount, _hotkeysTotalCount);
            ShowBalloon("Logitech PTZ Pro 2 Companion", startupMsg, ToolTipIcon.Info);
        }

        #region Config & Watcher

        private static string ResolveConfigPath()
        {
            string baseDir = AppDomain.CurrentDomain.BaseDirectory;
            string parentData = Path.GetFullPath(Path.Combine(baseDir, @"..\data\config.json"));
            if (File.Exists(parentData))
            {
                return parentData;
            }
            string localData = Path.GetFullPath(Path.Combine(baseDir, @"data\config.json"));
            if (File.Exists(localData))
            {
                return localData;
            }
            return parentData;
        }

        private bool LoadConfigFromDisk()
        {
            string path = ResolveConfigPath();
            _configPath = path;

            if (!File.Exists(path))
            {
                return false;
            }

            try
            {
                string raw;
                using (FileStream fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
                using (StreamReader sr = new StreamReader(fs, Encoding.UTF8))
                {
                    raw = sr.ReadToEnd();
                }

                JavaScriptSerializer serializer = new JavaScriptSerializer();
                serializer.MaxJsonLength = 8 * 1024 * 1024;
                Dictionary<string, object> root = serializer.Deserialize<Dictionary<string, object>>(raw);
                if (root == null) return false;

                lock (_configLock)
                {
                    object keyObj;
                    if (root.TryGetValue("api_key", out keyObj) && keyObj is string)
                    {
                        _apiKey = ((string)keyObj).Trim();
                    }

                    object activeObj;
                    if (root.TryGetValue("active_preset", out activeObj))
                    {
                        _activePreset = ToInt(activeObj, _activePreset);
                    }

                    object settingsObj;
                    if (root.TryGetValue("settings", out settingsObj))
                    {
                        Dictionary<string, object> settings = settingsObj as Dictionary<string, object>;
                        if (settings != null)
                        {
                            object zStepObj;
                            if (settings.TryGetValue("zoom_step", out zStepObj))
                            {
                                int z = ToInt(zStepObj, 45);
                                if (z < 10) z = 10;
                                if (z > 200) z = 200;
                                _zoomStep = z;
                            }
                        }
                    }

                    object presetsObj;
                    if (root.TryGetValue("presets", out presetsObj))
                    {
                        ApplyPresetsList(presetsObj as IEnumerable);
                    }
                }
                return true;
            }
            catch
            {
                return false;
            }
        }

        private void ApplyPresetsList(IEnumerable list)
        {
            if (list == null) return;
            foreach (object item in list)
            {
                Dictionary<string, object> d = item as Dictionary<string, object>;
                if (d == null) continue;

                object slotObj;
                if (!d.TryGetValue("slot", out slotObj)) continue;
                int slot = ToInt(slotObj, 0);
                if (slot < 1 || slot > 8) continue;

                PresetEntry entry = _presets[slot - 1];
                entry.Slot = slot;

                object nameObj;
                if (d.TryGetValue("name", out nameObj) && nameObj is string && !string.IsNullOrWhiteSpace((string)nameObj))
                {
                    entry.Name = ((string)nameObj).Trim();
                }
                else
                {
                    entry.Name = "Preset " + slot.ToString(CultureInfo.InvariantCulture);
                }

                object savedObj;
                if (d.TryGetValue("saved", out savedObj))
                {
                    entry.Saved = ToBool(savedObj, false);
                }
            }
        }

        private void SetupConfigWatcher()
        {
            try
            {
                string dir = Path.GetDirectoryName(_configPath);
                if (string.IsNullOrEmpty(dir) || !Directory.Exists(dir))
                {
                    return;
                }

                _watcherDebounce = new System.Windows.Forms.Timer();
                _watcherDebounce.Interval = 450;
                _watcherDebounce.Tick += OnWatcherDebounceTick;

                _configWatcher = new FileSystemWatcher(dir, "config.json");
                _configWatcher.NotifyFilter = NotifyFilters.LastWrite | NotifyFilters.CreationTime | NotifyFilters.FileName | NotifyFilters.Size;
                _configWatcher.Changed += OnConfigFileChanged;
                _configWatcher.Created += OnConfigFileChanged;
                _configWatcher.Renamed += OnConfigFileRenamed;
                _configWatcher.EnableRaisingEvents = true;
            }
            catch
            {
                // Watcher is optional; manual Reload Config and menu-opening reload still work.
            }
        }

        private void OnConfigFileChanged(object sender, FileSystemEventArgs e)
        {
            TriggerWatcherReload();
        }

        private void OnConfigFileRenamed(object sender, RenamedEventArgs e)
        {
            TriggerWatcherReload();
        }

        private void TriggerWatcherReload()
        {
            _uiSync.Post(delegate
            {
                if (_disposed || _watcherDebounce == null) return;
                _watcherDebounce.Stop();
                _watcherDebounce.Start();
            }, null);
        }

        private void OnWatcherDebounceTick(object sender, EventArgs e)
        {
            if (_watcherDebounce != null) _watcherDebounce.Stop();
            if (_disposed) return;
            if (LoadConfigFromDisk())
            {
                RefreshMenuLabels();
            }
        }

        #endregion

        #region Global Hotkeys

        private void RegisterAllHotkeys()
        {
            UnregisterAllHotkeys();

            uint mods = NativeMethods.MOD_CONTROL | NativeMethods.MOD_ALT | NativeMethods.MOD_NOREPEAT;
            int total = 0;
            int ok = 0;

            for (int slot = 1; slot <= 8; slot++)
            {
                uint vk = (uint)((int)Keys.D0 + slot);
                total++;
                if (TryRegister(HK_PRESET_BASE + (slot - 1), mods, vk)) ok++;
            }

            total++; if (TryRegister(HK_HOME, mods, (uint)Keys.H)) ok++;
            total++; if (TryRegister(HK_PAN_LEFT, mods, (uint)Keys.Left)) ok++;
            total++; if (TryRegister(HK_PAN_RIGHT, mods, (uint)Keys.Right)) ok++;
            total++; if (TryRegister(HK_TILT_UP, mods, (uint)Keys.Up)) ok++;
            total++; if (TryRegister(HK_TILT_DOWN, mods, (uint)Keys.Down)) ok++;
            total++; if (TryRegister(HK_ZOOM_IN, mods, (uint)Keys.PageUp)) ok++;
            total++; if (TryRegister(HK_ZOOM_OUT, mods, (uint)Keys.PageDown)) ok++;
            total++; if (TryRegister(HK_STOP, mods, (uint)Keys.D0)) ok++;

            _hotkeysTotalCount = total;
            _hotkeysRegisteredCount = ok;
            _hotkeysEnabled = true;
            UpdateTrayVisuals();
        }

        private bool TryRegister(int id, uint mods, uint vk)
        {
            if (NativeMethods.RegisterHotKey(_hotkeyWindow.Handle, id, mods, vk))
            {
                _registeredIds.Add(id);
                return true;
            }
            return false;
        }

        private void UnregisterAllHotkeys()
        {
            for (int i = 0; i < _registeredIds.Count; i++)
            {
                try { NativeMethods.UnregisterHotKey(_hotkeyWindow.Handle, _registeredIds[i]); } catch { }
            }
            _registeredIds.Clear();
            _hotkeysRegisteredCount = 0;
        }

        private void OnHotkeyPressed(int id)
        {
            if (!_hotkeysEnabled) return;

            if (id >= HK_PRESET_BASE && id < HK_PRESET_BASE + 8)
            {
                int slot = (id - HK_PRESET_BASE) + 1;
                SendApiActionAsync("action=preset&slot=" + slot.ToString(CultureInfo.InvariantCulture), "Preset " + slot, false, false);
                return;
            }

            int zoomDelta;
            lock (_configLock)
            {
                zoomDelta = _zoomStep;
            }

            switch (id)
            {
                case HK_HOME:
                    SendApiActionAsync("action=home", "Home", false, false);
                    break;
                case HK_STOP:
                    SendApiActionAsync("action=stop", "Emergency Stop", true, false);
                    break;
                case HK_PAN_LEFT:
                    SendApiActionAsync("action=move_step&pan=-1&tilt=0", "Pan Left", false, false);
                    break;
                case HK_PAN_RIGHT:
                    SendApiActionAsync("action=move_step&pan=1&tilt=0", "Pan Right", false, false);
                    break;
                case HK_TILT_UP:
                    SendApiActionAsync("action=move_step&pan=0&tilt=1", "Tilt Up", false, false);
                    break;
                case HK_TILT_DOWN:
                    SendApiActionAsync("action=move_step&pan=0&tilt=-1", "Tilt Down", false, false);
                    break;
                case HK_ZOOM_IN:
                    SendApiActionAsync("action=zoom&delta=" + zoomDelta.ToString(CultureInfo.InvariantCulture), "Zoom In", false, false);
                    break;
                case HK_ZOOM_OUT:
                    SendApiActionAsync("action=zoom&delta=" + (-zoomDelta).ToString(CultureInfo.InvariantCulture), "Zoom Out", false, false);
                    break;
            }
        }

        #endregion

        #region Menu & UI Events

        private void OnMenuOpening(object sender, System.ComponentModel.CancelEventArgs e)
        {
            LoadConfigFromDisk();
            RefreshMenuLabels();
        }

        private void RefreshMenuLabels()
        {
            lock (_configLock)
            {
                for (int i = 0; i < 8; i++)
                {
                    PresetEntry p = _presets[i];
                    string label = string.Format(CultureInfo.InvariantCulture, "{0}. {1}  (Ctrl+Alt+{0})", p.Slot, p.Name);
                    _presetItems[i].Text = label;
                    _presetItems[i].Checked = (_activePreset == p.Slot);
                }
                _homeItem.Checked = (_activePreset == 0);
            }
            UpdateTrayVisuals();
        }

        private void UpdateTrayVisuals()
        {
            _toggleHotkeysItem.Checked = _hotkeysEnabled;
            _toggleHotkeysItem.Text = _hotkeysEnabled ? "Global Hotkeys: ON" : "Global Hotkeys: OFF";
            _trayIcon.Icon = _hotkeysEnabled ? _iconActive : _iconPaused;

            string activeText;
            lock (_configLock)
            {
                if (_activePreset >= 1 && _activePreset <= 8)
                {
                    activeText = "P" + _activePreset.ToString(CultureInfo.InvariantCulture) + ": " + _presets[_activePreset - 1].Name;
                }
                else
                {
                    activeText = "Home";
                }
            }

            _headerItem.Text = "PTZ Pro 2 — " + activeText;
            string tip = string.Format(CultureInfo.InvariantCulture, "PTZ Pro 2 ({0}) | HK {1}",
                activeText, _hotkeysEnabled ? "ON" : "OFF");
            if (tip.Length > 63) tip = tip.Substring(0, 63);
            _trayIcon.Text = tip;
        }

        private void OnOpenWebPanel(object sender, EventArgs e)
        {
            ThreadPool.QueueUserWorkItem(delegate
            {
                string url = FetchBestPanelUrl();
                try
                {
                    Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
                }
                catch (Exception ex)
                {
                    PostBalloon("Could Not Open Browser", ex.Message, ToolTipIcon.Warning);
                }
            });
        }

        private void OnPresetMenuClick(object sender, EventArgs e)
        {
            ToolStripMenuItem item = sender as ToolStripMenuItem;
            if (item == null || !(item.Tag is int)) return;
            int slot = (int)item.Tag;
            SendApiActionAsync("action=preset&slot=" + slot.ToString(CultureInfo.InvariantCulture), "Preset " + slot, false, false);
        }

        private void OnHomeClick(object sender, EventArgs e)
        {
            SendApiActionAsync("action=home", "Home", false, false);
        }

        private void OnStopClick(object sender, EventArgs e)
        {
            SendApiActionAsync("action=stop", "Stop Motors", true, false);
        }

        private void OnToggleHotkeys(object sender, EventArgs e)
        {
            if (_hotkeysEnabled)
            {
                UnregisterAllHotkeys();
                _hotkeysEnabled = false;
                UpdateTrayVisuals();
                ShowBalloon("Global Hotkeys Paused", "Global PTZ shortcuts are now disabled.", ToolTipIcon.Info);
            }
            else
            {
                RegisterAllHotkeys();
                ShowBalloon("Global Hotkeys Active",
                    string.Format(CultureInfo.InvariantCulture, "{0}/{1} global shortcuts active.", _hotkeysRegisteredCount, _hotkeysTotalCount),
                    ToolTipIcon.Info);
            }
        }

        private void OnShowHotkeyHelp(object sender, EventArgs e)
        {
            string msg =
                "Logitech PTZ Pro 2 — Global Hotkeys\n" +
                "Works even while OBS, Zoom, or Teams is focused.\n\n" +
                "  Ctrl + Alt + 1..8      Recall Hardware Presets 1–8\n" +
                "  Ctrl + Alt + H         Goto Home (Reset Position & Zoom)\n" +
                "  Ctrl + Alt + Arrows    Step Pan / Tilt\n" +
                "  Ctrl + Alt + PageUp    Zoom In\n" +
                "  Ctrl + Alt + PageDown  Zoom Out\n" +
                "  Ctrl + Alt + 0         Emergency Stop Motors\n\n" +
                "Web Control Panel: " + _webPanelUrl + "\n" +
                "Config File: " + _configPath;

            MessageBox.Show(msg, "PTZ Pro 2 Global Hotkeys", MessageBoxButtons.OK, MessageBoxIcon.Information);
        }

        private void OnReloadConfigClick(object sender, EventArgs e)
        {
            bool loaded = LoadConfigFromDisk();
            RefreshMenuLabels();
            RefreshNetworkAndStateAsync(true);
            if (!loaded)
            {
                ShowBalloon("Reloading Configuration", "config.json not found yet — syncing with local API server...", ToolTipIcon.Warning);
            }
        }

        private void OnExitClick(object sender, EventArgs e)
        {
            Shutdown();
            ExitThread();
        }

        #endregion

        #region Async HTTP API Client

        private void SendApiActionAsync(string queryString, string label, bool bypassConcurrencyGuard, bool isRetry)
        {
            if (!bypassConcurrencyGuard && !isRetry)
            {
                int current = Interlocked.CompareExchange(ref _inFlightCommands, 0, 0);
                if (current >= 2)
                {
                    // Drop excess rapid key bursts rather than building an unbounded backlog.
                    return;
                }
            }

            Interlocked.Increment(ref _inFlightCommands);
            ThreadPool.QueueUserWorkItem(delegate
            {
                try
                {
                    string apiKey;
                    lock (_configLock)
                    {
                        apiKey = _apiKey;
                    }

                    if (string.IsNullOrEmpty(apiKey))
                    {
                        LoadConfigFromDisk();
                        lock (_configLock) { apiKey = _apiKey; }
                    }

                    int statusCode;
                    string body;
                    string netError;
                    string url = LocalApiUrl + "?" + queryString;

                    bool httpOk = ExecuteHttpGet(url, apiKey, 5000, out statusCode, out body, out netError);
                    if (!httpOk && statusCode == 401 && !isRetry)
                    {
                        // API key may have been regenerated in Web UI; reload disk config and retry once.
                        if (LoadConfigFromDisk())
                        {
                            SendApiActionAsync(queryString, label, true, true);
                            return;
                        }
                    }

                    if (!httpOk)
                    {
                        string errMsg = statusCode == 401
                            ? "Unauthorized (401). Click 'Reload Config' if you regenerated your API key."
                            : (netError ?? ("HTTP error " + statusCode.ToString(CultureInfo.InvariantCulture)));
                        PostBalloon("PTZ Command Failed (" + label + ")", errMsg, ToolTipIcon.Warning);
                        return;
                    }

                    Dictionary<string, object> resp = ParseJsonObject(body);
                    if (resp != null)
                    {
                        object okObj;
                        if (resp.TryGetValue("ok", out okObj) && !ToBool(okObj, true))
                        {
                            object errObj;
                            string apiErr = (resp.TryGetValue("error", out errObj) && errObj is string)
                                ? (string)errObj
                                : "Command failed";
                            PostBalloon("PTZ Error (" + label + ")", apiErr, ToolTipIcon.Warning);
                            return;
                        }

                        object apObj;
                        if (resp.TryGetValue("active_preset", out apObj))
                        {
                            int ap = ToInt(apObj, -1);
                            if (ap >= 0 && ap <= 8)
                            {
                                lock (_configLock) { _activePreset = ap; }
                            }
                        }
                        else if (queryString.StartsWith("action=home", StringComparison.OrdinalIgnoreCase))
                        {
                            lock (_configLock) { _activePreset = 0; }
                        }

                        _uiSync.Post(delegate
                        {
                            if (!_disposed) RefreshMenuLabels();
                        }, null);
                    }
                }
                finally
                {
                    Interlocked.Decrement(ref _inFlightCommands);
                }
            });
        }

        private void RefreshNetworkAndStateAsync(bool notifyOnSuccess)
        {
            ThreadPool.QueueUserWorkItem(delegate
            {
                string bestUrl = FetchBestPanelUrl();
                if (!string.IsNullOrEmpty(bestUrl))
                {
                    _webPanelUrl = bestUrl;
                }

                // Ensure config exists (ping initializes data/config.json if first launch)
                if (!File.Exists(_configPath))
                {
                    int pingCode; string pingBody; string pingErr;
                    ExecuteHttpGet(LocalApiUrl + "?action=ping", string.Empty, 3000, out pingCode, out pingBody, out pingErr);
                    LoadConfigFromDisk();
                }

                string apiKey;
                lock (_configLock) { apiKey = _apiKey; }

                int code; string body; string err;
                if (!string.IsNullOrEmpty(apiKey) &&
                    ExecuteHttpGet(LocalApiUrl + "?action=state", apiKey, 5000, out code, out body, out err))
                {
                    Dictionary<string, object> state = ParseJsonObject(body);
                    if (state != null)
                    {
                        lock (_configLock)
                        {
                            object apObj;
                            if (state.TryGetValue("active_preset", out apObj))
                            {
                                _activePreset = ToInt(apObj, _activePreset);
                            }

                            object presetsObj;
                            if (state.TryGetValue("presets", out presetsObj))
                            {
                                ApplyPresetsList(presetsObj as IEnumerable);
                            }

                            object netObj;
                            if (state.TryGetValue("network", out netObj))
                            {
                                Dictionary<string, object> net = netObj as Dictionary<string, object>;
                                if (net != null)
                                {
                                    object pUrl;
                                    if (net.TryGetValue("primary_url", out pUrl) && pUrl is string && !string.IsNullOrEmpty((string)pUrl))
                                    {
                                        _webPanelUrl = (string)pUrl;
                                    }
                                }
                            }
                        }

                        _uiSync.Post(delegate
                        {
                            if (!_disposed) RefreshMenuLabels();
                        }, null);

                        if (notifyOnSuccess)
                        {
                            PostBalloon("Configuration Reloaded", "Synced API key, presets, and LAN URL (" + _webPanelUrl + ").", ToolTipIcon.Info);
                        }
                        return;
                    }
                }

                if (notifyOnSuccess)
                {
                    PostBalloon("Configuration Reloaded",
                        File.Exists(_configPath)
                            ? "Loaded local config.json (API server offline or unreachable)."
                            : "Could not reach http://localhost/ptz/api.php. Ensure XAMPP Apache is running.",
                        ToolTipIcon.Warning);
                }
            });
        }

        private string FetchBestPanelUrl()
        {
            int code; string body; string err;
            if (ExecuteHttpGet(LocalApiUrl + "?action=network", string.Empty, 2500, out code, out body, out err))
            {
                Dictionary<string, object> obj = ParseJsonObject(body);
                if (obj != null)
                {
                    object primaryObj;
                    if (obj.TryGetValue("primary_url", out primaryObj) && primaryObj is string && !string.IsNullOrWhiteSpace((string)primaryObj))
                    {
                        _webPanelUrl = ((string)primaryObj).Trim();
                        return _webPanelUrl;
                    }
                    object netObj;
                    if (obj.TryGetValue("network", out netObj))
                    {
                        Dictionary<string, object> net = netObj as Dictionary<string, object>;
                        if (net != null && net.TryGetValue("primary_url", out primaryObj) && primaryObj is string && !string.IsNullOrWhiteSpace((string)primaryObj))
                        {
                            _webPanelUrl = ((string)primaryObj).Trim();
                            return _webPanelUrl;
                        }
                    }
                }
            }
            return string.IsNullOrEmpty(_webPanelUrl) ? DefaultWebUrl : _webPanelUrl;
        }

        private static bool ExecuteHttpGet(string url, string apiKey, int timeoutMs, out int statusCode, out string responseBody, out string errorText)
        {
            statusCode = 0;
            responseBody = null;
            errorText = null;

            try
            {
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create(url);
                req.Method = "GET";
                req.Timeout = timeoutMs;
                req.ReadWriteTimeout = timeoutMs;
                req.UserAgent = "PTZPro2-Desktop/1.0";
                req.Headers["X-PTZ-Source"] = "desktop";
                req.Proxy = null; // Bypass system proxy for fast localhost HTTP calls
                if (!string.IsNullOrEmpty(apiKey))
                {
                    req.Headers["X-API-Key"] = apiKey;
                }

                using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
                {
                    statusCode = (int)resp.StatusCode;
                    using (Stream stream = resp.GetResponseStream())
                    {
                        if (stream != null)
                        {
                            using (StreamReader reader = new StreamReader(stream, Encoding.UTF8))
                            {
                                responseBody = reader.ReadToEnd();
                            }
                        }
                    }
                    return statusCode >= 200 && statusCode < 300;
                }
            }
            catch (WebException wex)
            {
                HttpWebResponse errResp = wex.Response as HttpWebResponse;
                if (errResp != null)
                {
                    statusCode = (int)errResp.StatusCode;
                    try
                    {
                        using (Stream stream = errResp.GetResponseStream())
                        {
                            if (stream != null)
                            {
                                using (StreamReader reader = new StreamReader(stream, Encoding.UTF8))
                                {
                                    responseBody = reader.ReadToEnd();
                                }
                            }
                        }
                    }
                    catch { }
                    errResp.Close();
                }
                errorText = wex.Message;
                return false;
            }
            catch (Exception ex)
            {
                errorText = ex.Message;
                return false;
            }
        }

        private static Dictionary<string, object> ParseJsonObject(string raw)
        {
            if (string.IsNullOrWhiteSpace(raw)) return null;
            try
            {
                JavaScriptSerializer serializer = new JavaScriptSerializer();
                serializer.MaxJsonLength = 8 * 1024 * 1024;
                return serializer.Deserialize<Dictionary<string, object>>(raw);
            }
            catch
            {
                return null;
            }
        }

        private static int ToInt(object obj, int fallback)
        {
            if (obj == null) return fallback;
            if (obj is int) return (int)obj;
            if (obj is long) return (int)(long)obj;
            if (obj is double) return (int)(double)obj;
            int parsed;
            if (int.TryParse(obj.ToString(), NumberStyles.Integer, CultureInfo.InvariantCulture, out parsed))
            {
                return parsed;
            }
            return fallback;
        }

        private static bool ToBool(object obj, bool fallback)
        {
            if (obj == null) return fallback;
            if (obj is bool) return (bool)obj;
            string s = obj.ToString().Trim().ToLowerInvariant();
            if (s == "true" || s == "1") return true;
            if (s == "false" || s == "0") return false;
            return fallback;
        }

        #endregion

        #region Icon & Notifications

        private void PostBalloon(string title, string text, ToolTipIcon icon)
        {
            _uiSync.Post(delegate
            {
                if (!_disposed)
                {
                    ShowBalloon(title, text, icon);
                }
            }, null);
        }

        private void ShowBalloon(string title, string text, ToolTipIcon icon)
        {
            if (_trayIcon == null || !_trayIcon.Visible) return;
            _trayIcon.BalloonTipTitle = title;
            _trayIcon.BalloonTipText = text;
            _trayIcon.BalloonTipIcon = icon;
            _trayIcon.ShowBalloonTip(2500);
        }

        private static Icon CreateCameraIcon(bool active)
        {
            using (Bitmap bmp = new Bitmap(32, 32))
            using (Graphics g = Graphics.FromImage(bmp))
            {
                g.SmoothingMode = SmoothingMode.AntiAlias;
                g.Clear(Color.Transparent);

                Color bg = Color.FromArgb(255, 15, 23, 42);
                Color accent = active ? Color.FromArgb(255, 6, 182, 212) : Color.FromArgb(255, 100, 116, 139);
                Color tally = active ? Color.FromArgb(255, 16, 185, 129) : Color.FromArgb(255, 148, 163, 184);

                // Dark studio badge background
                using (SolidBrush bgBrush = new SolidBrush(bg))
                {
                    g.FillEllipse(bgBrush, 1, 1, 30, 30);
                }

                // Outer cyan/slate gimbal ring
                using (Pen ringPen = new Pen(accent, 2.5f))
                {
                    g.DrawEllipse(ringPen, 2.5f, 2.5f, 27f, 27f);
                }

                // PTZ camera dome & optical lens
                using (SolidBrush lensOuter = new SolidBrush(Color.FromArgb(255, 30, 41, 59)))
                {
                    g.FillEllipse(lensOuter, 8, 8, 16, 16);
                }
                using (Pen lensRing = new Pen(accent, 1.8f))
                {
                    g.DrawEllipse(lensRing, 9, 9, 14, 14);
                }
                using (SolidBrush pupil = new SolidBrush(Color.FromArgb(255, 224, 242, 254)))
                {
                    g.FillEllipse(pupil, 13.5f, 13.5f, 5f, 5f);
                }

                // Live tally indicator dot (top-right)
                using (SolidBrush dot = new SolidBrush(tally))
                {
                    g.FillEllipse(dot, 22, 4, 6, 6);
                }

                IntPtr hIcon = bmp.GetHicon();
                try
                {
                    using (Icon temp = Icon.FromHandle(hIcon))
                    {
                        return (Icon)temp.Clone();
                    }
                }
                finally
                {
                    NativeMethods.DestroyIcon(hIcon);
                }
            }
        }

        #endregion

        #region Shutdown & Dispose

        private void Shutdown()
        {
            if (_disposed) return;
            _disposed = true;

            UnregisterAllHotkeys();

            if (_configWatcher != null)
            {
                try { _configWatcher.EnableRaisingEvents = false; _configWatcher.Dispose(); } catch { }
                _configWatcher = null;
            }
            if (_watcherDebounce != null)
            {
                try { _watcherDebounce.Stop(); _watcherDebounce.Dispose(); } catch { }
                _watcherDebounce = null;
            }
            if (_trayIcon != null)
            {
                try { _trayIcon.Visible = false; _trayIcon.Dispose(); } catch { }
            }
            if (_menu != null)
            {
                try { _menu.Dispose(); } catch { }
            }
            if (_hotkeyWindow != null)
            {
                try { _hotkeyWindow.Dispose(); } catch { }
            }
            if (_iconActive != null)
            {
                try { _iconActive.Dispose(); } catch { }
            }
            if (_iconPaused != null)
            {
                try { _iconPaused.Dispose(); } catch { }
            }
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                Shutdown();
            }
            base.Dispose(disposing);
        }

        #endregion
    }

    internal static class Program
    {
        [STAThread]
        public static void Main()
        {
            bool createdNew;
            using (Mutex singleInstance = new Mutex(true, @"Local\PTZPro2DesktopTrayMutex", out createdNew))
            {
                if (!createdNew)
                {
                    MessageBox.Show(
                        "Logitech PTZ Pro 2 Desktop Companion is already running in your system tray.",
                        "PTZ Pro 2 Desktop Companion",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Information);
                    return;
                }

                ServicePointManager.DefaultConnectionLimit = 8;
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);

                using (PtzTrayContext ctx = new PtzTrayContext())
                {
                    Application.Run(ctx);
                }
            }
        }
    }
}
