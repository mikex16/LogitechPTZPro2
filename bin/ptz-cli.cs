using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

namespace PtzPro2Cli
{
    #region DirectShow & KS COM Interop

    [ComImport]
    [Guid("29840822-5B84-11D0-BD3B-00A0C911CE86")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface ICreateDevEnum
    {
        [PreserveSig]
        int CreateClassEnumerator(
            [In] ref Guid pType,
            [Out] out IEnumMoniker ppEnumMoniker,
            [In] int dwFlags);
    }

    [ComImport]
    [Guid("55272A00-42CB-11CE-8135-00AA004BB851")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IPropertyBag
    {
        [PreserveSig]
        int Read(
            [In, MarshalAs(UnmanagedType.LPWStr)] string pszPropName,
            [In, Out, MarshalAs(UnmanagedType.Struct)] ref object pVar,
            [In] IntPtr pErrorLog);

        [PreserveSig]
        int Write(
            [In, MarshalAs(UnmanagedType.LPWStr)] string pszPropName,
            [In, MarshalAs(UnmanagedType.Struct)] ref object pVar);
    }

    [ComImport]
    [Guid("C6E13370-30AC-11D0-A18C-00A0C9118956")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IAMCameraControl
    {
        [PreserveSig]
        int GetRange(
            [In] int Property,
            [Out] out int pMin,
            [Out] out int pMax,
            [Out] out int pSteppingDelta,
            [Out] out int pDefault,
            [Out] out int pCapsFlags);

        [PreserveSig]
        int Set(
            [In] int Property,
            [In] int lValue,
            [In] int Flags);

        [PreserveSig]
        int Get(
            [In] int Property,
            [Out] out int lValue,
            [Out] out int Flags);
    }

    [ComImport]
    [Guid("C6E13360-30AC-11D0-A18C-00A0C9118956")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IAMVideoProcAmp
    {
        [PreserveSig]
        int GetRange(
            [In] int Property,
            [Out] out int pMin,
            [Out] out int pMax,
            [Out] out int pSteppingDelta,
            [Out] out int pDefault,
            [Out] out int pCapsFlags);

        [PreserveSig]
        int Set(
            [In] int Property,
            [In] int lValue,
            [In] int Flags);

        [PreserveSig]
        int Get(
            [In] int Property,
            [Out] out int lValue,
            [Out] out int Flags);
    }

    [ComImport]
    [Guid("720D4AC0-7533-11D0-A5D6-28DB04C10000")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IKsTopologyInfo
    {
        [PreserveSig]
        int get_NumCategories([Out] out uint pdwNumCategories);

        [PreserveSig]
        int get_Category([In] uint dwIndex, [Out] out Guid pCategory);

        [PreserveSig]
        int get_NumConnections([Out] out uint pdwNumConnections);

        [PreserveSig]
        int get_ConnectionInfo([In] uint dwIndex, [In] IntPtr pConnectionInfo);

        [PreserveSig]
        int get_NodeName(
            [In] uint dwNodeId,
            [In] IntPtr pwchNodeName,
            [In] uint dwBufSize,
            [Out] out uint pdwNameLen);

        [PreserveSig]
        int get_NumNodes([Out] out uint pdwNumNodes);

        [PreserveSig]
        int get_NodeType([In] uint dwNodeId, [Out] out Guid pNodeType);

        [PreserveSig]
        int CreateNodeInstance(
            [In] uint dwNodeId,
            [In] ref Guid iid,
            [Out, MarshalAs(UnmanagedType.IUnknown)] out object ppvObject);
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct KSP_NODE
    {
        public Guid Set;
        public uint Id;
        public uint Flags;
        public uint NodeId;
        public uint Reserved;
    }

    [ComImport]
    [Guid("28F54685-06FD-11D2-B27A-00A0C9223196")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IKsControl
    {
        [PreserveSig]
        int KsProperty(
            [In] ref KSP_NODE Property,
            [In] uint PropertyLength,
            [In, Out] IntPtr PropertyData,
            [In] uint DataLength,
            [Out] out uint BytesReturned);

        [PreserveSig]
        int KsMethod(
            [In] IntPtr Method,
            [In] uint MethodLength,
            [In, Out] IntPtr MethodData,
            [In] uint DataLength,
            [Out] out uint BytesReturned);

        [PreserveSig]
        int KsEvent(
            [In] IntPtr Event,
            [In] uint EventLength,
            [In, Out] IntPtr EventData,
            [In] uint DataLength,
            [Out] out uint BytesReturned);
    }

    #endregion

    #region Data Models & JSON Writer

    internal sealed class DeviceEntry
    {
        public int Index;
        public string Name;
        public string Path;
        public string Vid;
        public string Pid;
        public bool IsPtzPro2;
        public IMoniker Moniker;
    }

    internal sealed class PropState
    {
        public bool Supported;
        public int Value;
        public int Min;
        public int Max;
        public int Step;
        public int Default;
        public bool Auto;
        public int Caps;
    }

    internal sealed class XuMap
    {
        public int PeripheralNode = -1;
        public int VideoPipeNode = -1;
        public int DeviceInfoNode = -1;
        public string FirmwareVersion = null;
    }

    internal static class JsonHelper
    {
        public static string Escape(string s)
        {
            if (s == null) return "null";
            StringBuilder sb = new StringBuilder(s.Length + 8);
            sb.Append('"');
            for (int i = 0; i < s.Length; i++)
            {
                char c = s[i];
                switch (c)
                {
                    case '"': sb.Append("\\\""); break;
                    case '\\': sb.Append("\\\\"); break;
                    case '\b': sb.Append("\\b"); break;
                    case '\f': sb.Append("\\f"); break;
                    case '\n': sb.Append("\\n"); break;
                    case '\r': sb.Append("\\r"); break;
                    case '\t': sb.Append("\\t"); break;
                    default:
                        if (c < 0x20)
                        {
                            sb.Append("\\u");
                            sb.Append(((int)c).ToString("x4", CultureInfo.InvariantCulture));
                        }
                        else
                        {
                            sb.Append(c);
                        }
                        break;
                }
            }
            sb.Append('"');
            return sb.ToString();
        }

        public static string Bool(bool v)
        {
            return v ? "true" : "false";
        }

        public static string Int(long v)
        {
            return v.ToString(CultureInfo.InvariantCulture);
        }

        public static string FormatProp(PropState p)
        {
            if (p == null || !p.Supported)
            {
                return "null";
            }
            StringBuilder sb = new StringBuilder(128);
            sb.Append('{');
            sb.Append("\"value\":").Append(Int(p.Value)).Append(',');
            sb.Append("\"min\":").Append(Int(p.Min)).Append(',');
            sb.Append("\"max\":").Append(Int(p.Max)).Append(',');
            sb.Append("\"step\":").Append(Int(p.Step)).Append(',');
            sb.Append("\"default\":").Append(Int(p.Default)).Append(',');
            sb.Append("\"auto\":").Append(Bool(p.Auto)).Append(',');
            sb.Append("\"caps\":").Append(Int(p.Caps));
            sb.Append('}');
            return sb.ToString();
        }

        public static string Error(string message)
        {
            return "{\"ok\":false,\"error\":" + Escape(message) + "}";
        }
    }

    #endregion

    internal static class Program
    {
        // DirectShow CLSIDs / IIDs
        private static readonly Guid CLSID_SystemDeviceEnum = new Guid("62BE5D10-60EB-11D0-BD3B-00A0C911CE86");
        private static readonly Guid CLSID_VideoInputDeviceCategory = new Guid("860BB310-5D01-11D0-BD3B-00A0C911CE86");
        private static readonly Guid IID_IBaseFilter = new Guid("56A86895-0AD4-11CE-B03A-0020AF0BA770");
        private static readonly Guid IID_IPropertyBag = new Guid("55272A00-42CB-11CE-8135-00AA004BB851");

        // UVC Extension Unit node type & Logitech XU GUIDs
        private static readonly Guid KSNODETYPE_DEV_SPECIFIC = new Guid("941C7AC0-C559-11D0-8A2B-00A0C9255AC1");
        private static readonly Guid LOGITECH_XU_PERIPHERAL_CONTROL = new Guid("FFE52D21-8030-4E2C-82D9-F587D00540BD");
        private static readonly Guid LOGITECH_XU_VIDEOPIPE_CONTROL = new Guid("49E40215-F434-47FE-B158-0E885023E51B");
        private static readonly Guid LOGITECH_XU_DEVICE_INFORMATION = new Guid("69678EE4-410F-40DB-A850-7420D7D8240E");

        // KSPROPERTY flags
        private const uint KSPROPERTY_TYPE_GET = 0x00000001;
        private const uint KSPROPERTY_TYPE_SET = 0x00000002;
        private const uint KSPROPERTY_TYPE_SETSUPPORT = 0x00000100;
        private const uint KSPROPERTY_TYPE_BASICSUPPORT = 0x00000200;
        private const uint KSPROPERTY_TYPE_TOPOLOGY = 0x10000000;

        // DirectShow CameraControl / VideoProcAmp flags
        private const int FLAG_AUTO = 0x0001;
        private const int FLAG_MANUAL = 0x0002;

        // IAMCameraControl property IDs
        private const int CC_ZOOM = 3;
        private const int CC_EXPOSURE = 4;
        private const int CC_FOCUS = 6;
        private const int CC_PAN_RELATIVE = 10;
        private const int CC_TILT_RELATIVE = 11;
        private const int CC_AUTO_EXPOSURE_PRIORITY = 19;

        // IAMVideoProcAmp property IDs
        private const int VPA_BRIGHTNESS = 0;
        private const int VPA_CONTRAST = 1;
        private const int VPA_SATURATION = 3;
        private const int VPA_SHARPNESS = 4;
        private const int VPA_WHITE_BALANCE = 7;
        private const int VPA_BACKLIGHT_COMP = 8;
        private const int VPA_GAIN = 9;

        // Logitech XU property IDs
        private const uint XU_PERIPHERAL_PANTILT_MODE = 0x02;
        private const uint XU_VIDEO_FW_ZOOM_CONTROL = 0x06;
        private const uint XU_DEVINFO_VERSION = 0x01;

        private const int MUTEX_TIMEOUT_MS = 3000;

        [STAThread]
        public static int Main(string[] args)
        {
            Console.OutputEncoding = new UTF8Encoding(false);

            int deviceOverride = -1;
            List<string> positional = new List<string>();

            for (int i = 0; i < args.Length; i++)
            {
                string a = args[i];
                if (string.Equals(a, "--device", StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(a, "-d", StringComparison.OrdinalIgnoreCase))
                {
                    if (i + 1 >= args.Length)
                    {
                        WriteLine(JsonHelper.Error("Missing value for --device"));
                        return 1;
                    }
                    int parsed;
                    if (!int.TryParse(args[i + 1], NumberStyles.Integer, CultureInfo.InvariantCulture, out parsed) || parsed < 0)
                    {
                        WriteLine(JsonHelper.Error("Invalid --device index: " + args[i + 1]));
                        return 1;
                    }
                    deviceOverride = parsed;
                    i++;
                }
                else
                {
                    positional.Add(a);
                }
            }

            if (positional.Count == 0)
            {
                WriteLine(JsonHelper.Error("Usage: ptz-cli.exe [--device <index>] <devices|status|move_start|stop|move_step|zoom_set|zoom_step|home|preset_save|preset_recall|set_prop|reset_image> [args...]"));
                return 1;
            }

            string cmd = positional[0].ToLowerInvariant();
            Mutex mutex = null;
            bool acquired = false;

            try
            {
                mutex = OpenOrCreateMutex();
                try
                {
                    acquired = mutex.WaitOne(MUTEX_TIMEOUT_MS);
                }
                catch (AbandonedMutexException)
                {
                    // Previous holder exited unexpectedly; we now own the mutex.
                    acquired = true;
                }

                if (!acquired)
                {
                    WriteLine(JsonHelper.Error("Camera busy (mutex timeout after " + MUTEX_TIMEOUT_MS + "ms)"));
                    return 1;
                }

                return ExecuteCommand(cmd, positional, deviceOverride);
            }
            catch (Exception ex)
            {
                WriteLine(JsonHelper.Error(ex.Message));
                return 1;
            }
            finally
            {
                if (mutex != null)
                {
                    if (acquired)
                    {
                        try { mutex.ReleaseMutex(); } catch { }
                    }
                    try { mutex.Close(); } catch { }
                }
            }
        }

        private static void WriteLine(string json)
        {
            Console.WriteLine(json);
        }

        private static Mutex OpenOrCreateMutex()
        {
            MutexSecurity security = new MutexSecurity();
            SecurityIdentifier everyone = new SecurityIdentifier(WellKnownSidType.WorldSid, null);
            security.AddAccessRule(new MutexAccessRule(everyone, MutexRights.FullControl, AccessControlType.Allow));

            bool createdNew;
            try
            {
                return new Mutex(false, @"Global\PTZPro2ControlMutex", out createdNew, security);
            }
            catch (UnauthorizedAccessException)
            {
                try
                {
                    return Mutex.OpenExisting(@"Global\PTZPro2ControlMutex");
                }
                catch
                {
                    return new Mutex(false, @"Local\PTZPro2ControlMutex", out createdNew);
                }
            }
            catch
            {
                return new Mutex(false, @"Local\PTZPro2ControlMutex", out createdNew);
            }
        }

        private static int ExecuteCommand(string cmd, List<string> args, int deviceOverride)
        {
            List<DeviceEntry> devices = EnumerateVideoDevices();
            try
            {
                if (cmd == "devices")
                {
                    return HandleDevices(devices, deviceOverride);
                }

                DeviceEntry selected = SelectDevice(devices, deviceOverride);
                if (selected == null)
                {
                    if (cmd == "status")
                    {
                        string errMsg = deviceOverride >= 0
                            ? "Camera device index " + deviceOverride + " not found"
                            : "No UVC camera device found";
                        WriteLine("{\"ok\":false,\"connected\":false,\"error\":" + JsonHelper.Escape(errMsg) + ",\"device\":null,\"camera\":null,\"image\":null}");
                        return 1;
                    }
                    WriteLine(JsonHelper.Error(deviceOverride >= 0
                        ? "Camera device index " + deviceOverride + " not found"
                        : "No UVC camera device found"));
                    return 1;
                }

                object filterObj = null;
                try
                {
                    Guid iidFilter = IID_IBaseFilter;
                    selected.Moniker.BindToObject(null, null, ref iidFilter, out filterObj);
                    if (filterObj == null)
                    {
                        WriteLine(JsonHelper.Error("Failed to bind DirectShow filter for " + selected.Name));
                        return 1;
                    }

                    IAMCameraControl cam = filterObj as IAMCameraControl;
                    IAMVideoProcAmp vpa = filterObj as IAMVideoProcAmp;
                    IKsTopologyInfo topo = filterObj as IKsTopologyInfo;
                    IKsControl ks = filterObj as IKsControl;

                    switch (cmd)
                    {
                        case "status":
                            return HandleStatus(selected, cam, vpa, topo, ks);
                        case "move_start":
                            return HandleMoveStart(args, cam);
                        case "stop":
                            return HandleStop(cam);
                        case "move_step":
                            return HandleMoveStep(args, cam);
                        case "zoom_set":
                            return HandleZoomSet(args, cam);
                        case "zoom_step":
                            return HandleZoomStep(args, cam);
                        case "home":
                            return HandleHome(cam, topo, ks);
                        case "preset_save":
                            return HandlePreset(args, topo, ks, false);
                        case "preset_recall":
                            return HandlePreset(args, topo, ks, true);
                        case "set_prop":
                            return HandleSetProp(args, cam, vpa);
                        case "reset_image":
                            return HandleResetImage(cam, vpa);
                        default:
                            WriteLine(JsonHelper.Error("Unknown command: " + cmd));
                            return 1;
                    }
                }
                finally
                {
                    if (filterObj != null && Marshal.IsComObject(filterObj))
                    {
                        try { Marshal.ReleaseComObject(filterObj); } catch { }
                    }
                }
            }
            finally
            {
                for (int i = 0; i < devices.Count; i++)
                {
                    if (devices[i].Moniker != null && Marshal.IsComObject(devices[i].Moniker))
                    {
                        try { Marshal.ReleaseComObject(devices[i].Moniker); } catch { }
                    }
                }
            }
        }

        #region Device Enumeration & Selection

        private static List<DeviceEntry> EnumerateVideoDevices()
        {
            List<DeviceEntry> list = new List<DeviceEntry>();
            Type devEnumType = Type.GetTypeFromCLSID(CLSID_SystemDeviceEnum);
            if (devEnumType == null) return list;

            object devEnumObj = null;
            IEnumMoniker enumMoniker = null;
            try
            {
                devEnumObj = Activator.CreateInstance(devEnumType);
                ICreateDevEnum devEnum = (ICreateDevEnum)devEnumObj;

                Guid cat = CLSID_VideoInputDeviceCategory;
                int hr = devEnum.CreateClassEnumerator(ref cat, out enumMoniker, 0);
                if (hr != 0 || enumMoniker == null)
                {
                    return list;
                }

                IMoniker[] monikers = new IMoniker[1];
                int index = 0;
                while (enumMoniker.Next(1, monikers, IntPtr.Zero) == 0 && monikers[0] != null)
                {
                    IMoniker mon = monikers[0];
                    monikers[0] = null;

                    string name = string.Empty;
                    string path = string.Empty;
                    object bagObj = null;
                    try
                    {
                        Guid iidBag = IID_IPropertyBag;
                        mon.BindToStorage(null, null, ref iidBag, out bagObj);
                        IPropertyBag bag = bagObj as IPropertyBag;
                        if (bag != null)
                        {
                            name = ReadBagString(bag, "FriendlyName");
                            if (string.IsNullOrEmpty(name))
                            {
                                name = ReadBagString(bag, "Description");
                            }
                            path = ReadBagString(bag, "DevicePath");
                        }
                    }
                    catch
                    {
                        // Continue with whatever metadata was available.
                    }
                    finally
                    {
                        if (bagObj != null && Marshal.IsComObject(bagObj))
                        {
                            try { Marshal.ReleaseComObject(bagObj); } catch { }
                        }
                    }

                    string vid = ExtractUsbHex(path, "vid_");
                    string pid = ExtractUsbHex(path, "pid_");
                    bool isPtz = (string.Equals(vid, "046D", StringComparison.OrdinalIgnoreCase) &&
                                  string.Equals(pid, "085F", StringComparison.OrdinalIgnoreCase)) ||
                                 (name != null && name.IndexOf("PTZ Pro 2", StringComparison.OrdinalIgnoreCase) >= 0);

                    DeviceEntry entry = new DeviceEntry();
                    entry.Index = index;
                    entry.Name = name ?? string.Empty;
                    entry.Path = path ?? string.Empty;
                    entry.Vid = vid ?? string.Empty;
                    entry.Pid = pid ?? string.Empty;
                    entry.IsPtzPro2 = isPtz;
                    entry.Moniker = mon;
                    list.Add(entry);
                    index++;
                }
            }
            finally
            {
                if (enumMoniker != null && Marshal.IsComObject(enumMoniker))
                {
                    try { Marshal.ReleaseComObject(enumMoniker); } catch { }
                }
                if (devEnumObj != null && Marshal.IsComObject(devEnumObj))
                {
                    try { Marshal.ReleaseComObject(devEnumObj); } catch { }
                }
            }

            return list;
        }

        private static string ReadBagString(IPropertyBag bag, string propName)
        {
            object val = null;
            int hr = bag.Read(propName, ref val, IntPtr.Zero);
            if (hr == 0 && val != null)
            {
                return val.ToString();
            }
            return string.Empty;
        }

        private static string ExtractUsbHex(string path, string prefix)
        {
            if (string.IsNullOrEmpty(path)) return string.Empty;
            Match m = Regex.Match(path, Regex.Escape(prefix) + "([0-9a-fA-F]{4})", RegexOptions.IgnoreCase);
            return m.Success ? m.Groups[1].Value.ToUpperInvariant() : string.Empty;
        }

        private static DeviceEntry SelectDevice(List<DeviceEntry> devices, int overrideIndex)
        {
            if (devices == null || devices.Count == 0) return null;
            if (overrideIndex >= 0)
            {
                return (overrideIndex < devices.Count) ? devices[overrideIndex] : null;
            }

            // Priority 1: Exact VID_046D & PID_085F
            for (int i = 0; i < devices.Count; i++)
            {
                if (string.Equals(devices[i].Vid, "046D", StringComparison.OrdinalIgnoreCase) &&
                    string.Equals(devices[i].Pid, "085F", StringComparison.OrdinalIgnoreCase))
                {
                    return devices[i];
                }
            }

            // Priority 2: FriendlyName contains "PTZ Pro 2"
            for (int i = 0; i < devices.Count; i++)
            {
                if (devices[i].Name.IndexOf("PTZ Pro 2", StringComparison.OrdinalIgnoreCase) >= 0)
                {
                    return devices[i];
                }
            }

            // Fallback: First UVC video capture device
            return devices[0];
        }

        #endregion

        #region Extension Units (UVC XU)

        private static XuMap ProbeExtensionUnits(IKsTopologyInfo topo, IKsControl ks, bool readFirmware)
        {
            XuMap map = new XuMap();
            if (topo == null || ks == null) return map;

            uint numNodes;
            if (topo.get_NumNodes(out numNodes) != 0 || numNodes == 0)
            {
                return map;
            }

            for (uint nodeId = 0; nodeId < numNodes; nodeId++)
            {
                Guid nodeType;
                if (topo.get_NodeType(nodeId, out nodeType) != 0)
                {
                    continue;
                }
                if (nodeType != KSNODETYPE_DEV_SPECIFIC)
                {
                    continue;
                }

                if (map.PeripheralNode < 0 && ProbeXuGuid(ks, nodeId, LOGITECH_XU_PERIPHERAL_CONTROL, XU_PERIPHERAL_PANTILT_MODE))
                {
                    map.PeripheralNode = (int)nodeId;
                }
                else if (map.VideoPipeNode < 0 && ProbeXuGuid(ks, nodeId, LOGITECH_XU_VIDEOPIPE_CONTROL, XU_VIDEO_FW_ZOOM_CONTROL))
                {
                    map.VideoPipeNode = (int)nodeId;
                }
                else if (map.DeviceInfoNode < 0 && ProbeXuGuid(ks, nodeId, LOGITECH_XU_DEVICE_INFORMATION, XU_DEVINFO_VERSION))
                {
                    map.DeviceInfoNode = (int)nodeId;
                }
            }

            if (readFirmware && map.DeviceInfoNode >= 0)
            {
                map.FirmwareVersion = TryReadFirmwareVersion(ks, (uint)map.DeviceInfoNode);
            }

            return map;
        }

        private static bool ProbeXuGuid(IKsControl ks, uint nodeId, Guid xuGuid, uint testPropId)
        {
            uint bytesReturned;

            // Method 1: KSPROPERTY_TYPE_SETSUPPORT | KSPROPERTY_TYPE_TOPOLOGY (standard UVC XU set probe)
            KSP_NODE nodeSetSupport = new KSP_NODE();
            nodeSetSupport.Set = xuGuid;
            nodeSetSupport.Id = 0;
            nodeSetSupport.Flags = KSPROPERTY_TYPE_SETSUPPORT | KSPROPERTY_TYPE_TOPOLOGY;
            nodeSetSupport.NodeId = nodeId;
            nodeSetSupport.Reserved = 0;

            int hr = ks.KsProperty(ref nodeSetSupport, (uint)Marshal.SizeOf(typeof(KSP_NODE)), IntPtr.Zero, 0, out bytesReturned);
            if (hr == 0)
            {
                return true;
            }

            // Method 2: KSPROPERTY_TYPE_BASICSUPPORT (0x200) | KSPROPERTY_TYPE_TOPOLOGY with 4-byte flags buffer
            IntPtr buf = Marshal.AllocHGlobal(4);
            try
            {
                Marshal.WriteInt32(buf, 0);
                KSP_NODE nodeBasic = new KSP_NODE();
                nodeBasic.Set = xuGuid;
                nodeBasic.Id = testPropId;
                nodeBasic.Flags = KSPROPERTY_TYPE_BASICSUPPORT | KSPROPERTY_TYPE_TOPOLOGY;
                nodeBasic.NodeId = nodeId;
                nodeBasic.Reserved = 0;

                hr = ks.KsProperty(ref nodeBasic, (uint)Marshal.SizeOf(typeof(KSP_NODE)), buf, 4, out bytesReturned);
                if (hr == 0)
                {
                    return true;
                }

                // Also try BASICSUPPORT with Id=0 / empty buffer (some ksproxy builds report S_OK here)
                nodeBasic.Id = 0;
                hr = ks.KsProperty(ref nodeBasic, (uint)Marshal.SizeOf(typeof(KSP_NODE)), IntPtr.Zero, 0, out bytesReturned);
                if (hr == 0)
                {
                    return true;
                }
            }
            finally
            {
                Marshal.FreeHGlobal(buf);
            }

            return false;
        }

        private static bool SetXuDword(IKsControl ks, int nodeId, Guid xuGuid, uint propId, uint value, out int hresult)
        {
            hresult = -1;
            if (ks == null || nodeId < 0) return false;

            IntPtr buf = Marshal.AllocHGlobal(4);
            try
            {
                Marshal.WriteInt32(buf, unchecked((int)value));
                KSP_NODE ksp = new KSP_NODE();
                ksp.Set = xuGuid;
                ksp.Id = propId;
                ksp.Flags = KSPROPERTY_TYPE_SET | KSPROPERTY_TYPE_TOPOLOGY;
                ksp.NodeId = (uint)nodeId;
                ksp.Reserved = 0;

                uint bytesReturned;
                hresult = ks.KsProperty(ref ksp, (uint)Marshal.SizeOf(typeof(KSP_NODE)), buf, 4, out bytesReturned);
                return hresult == 0;
            }
            finally
            {
                Marshal.FreeHGlobal(buf);
            }
        }

        private static string TryReadFirmwareVersion(IKsControl ks, uint nodeId)
        {
            // Read-only GET of Logitech XU_DEVINFO_VERSION (prop 0x01, typically 8 bytes: major, minor, build)
            IntPtr buf = Marshal.AllocHGlobal(16);
            try
            {
                byte[] zero = new byte[16];
                Marshal.Copy(zero, 0, buf, 16);

                KSP_NODE ksp = new KSP_NODE();
                ksp.Set = LOGITECH_XU_DEVICE_INFORMATION;
                ksp.Id = XU_DEVINFO_VERSION;
                ksp.Flags = KSPROPERTY_TYPE_GET | KSPROPERTY_TYPE_TOPOLOGY;
                ksp.NodeId = nodeId;
                ksp.Reserved = 0;

                uint bytesReturned;
                int hr = ks.KsProperty(ref ksp, (uint)Marshal.SizeOf(typeof(KSP_NODE)), buf, 8, out bytesReturned);
                if (hr == 0 && bytesReturned >= 4)
                {
                    byte[] data = new byte[bytesReturned];
                    Marshal.Copy(buf, data, 0, (int)bytesReturned);
                    if (bytesReturned == 4)
                    {
                        int major = data[1];
                        int minor = data[0];
                        int build = data[2] | (data[3] << 8);
                        return string.Format(CultureInfo.InvariantCulture, "{0}.{1}.{2}", major, minor, build);
                    }
                    else
                    {
                        ushort major = (ushort)(data[0] | (data[1] << 8));
                        ushort minor = (ushort)(data[2] | (data[3] << 8));
                        if (bytesReturned >= 8)
                        {
                            uint build = (uint)(data[4] | (data[5] << 8) | (data[6] << 16) | (data[7] << 24));
                            return string.Format(CultureInfo.InvariantCulture, "{0}.{1}.{2}", major, minor, build);
                        }
                        return string.Format(CultureInfo.InvariantCulture, "{0}.{1}", major, minor);
                    }
                }
            }
            catch
            {
                // Safely ignore optional firmware read failures.
            }
            finally
            {
                Marshal.FreeHGlobal(buf);
            }
            return null;
        }

        #endregion

        #region DirectShow Property Helpers

        private static PropState ReadCamProp(IAMCameraControl cam, int propId, bool allowFallbackRange)
        {
            PropState ps = new PropState();
            if (cam == null) return ps;

            int min, max, step, defVal, caps;
            int hrRange = cam.GetRange(propId, out min, out max, out step, out defVal, out caps);
            int val, flags;
            int hrGet = cam.Get(propId, out val, out flags);

            if (hrRange == 0)
            {
                ps.Supported = true;
                if (allowFallbackRange && min == 0 && max == 0)
                {
                    // UVC AutoExposurePriority (low-light) reports 0..0 range on Windows ksproxy; normalize to boolean 0..1
                    ps.Min = 0;
                    ps.Max = 1;
                    ps.Step = 1;
                    ps.Default = 1;
                    ps.Caps = FLAG_MANUAL;
                }
                else
                {
                    ps.Min = min;
                    ps.Max = max;
                    ps.Step = step;
                    ps.Default = defVal;
                    ps.Caps = caps;
                }

                if (hrGet == 0)
                {
                    ps.Value = val;
                    ps.Auto = (flags & FLAG_AUTO) != 0;
                }
                else
                {
                    ps.Value = ps.Default;
                    ps.Auto = (ps.Caps == FLAG_AUTO);
                }
                return ps;
            }

            if (allowFallbackRange && hrGet == 0)
            {
                ps.Supported = true;
                ps.Value = val;
                ps.Min = 0;
                ps.Max = 1;
                ps.Step = 1;
                ps.Default = 1;
                ps.Caps = FLAG_MANUAL;
                ps.Auto = (flags & FLAG_AUTO) != 0;
                return ps;
            }

            return ps;
        }

        private static PropState ReadVpaProp(IAMVideoProcAmp vpa, int propId)
        {
            PropState ps = new PropState();
            if (vpa == null) return ps;

            int min, max, step, defVal, caps;
            int hrRange = vpa.GetRange(propId, out min, out max, out step, out defVal, out caps);
            if (hrRange != 0) return ps;

            ps.Supported = true;
            ps.Min = min;
            ps.Max = max;
            ps.Step = step;
            ps.Default = defVal;
            ps.Caps = caps;

            int val, flags;
            if (vpa.Get(propId, out val, out flags) == 0)
            {
                ps.Value = val;
                ps.Auto = (flags & FLAG_AUTO) != 0;
            }
            else
            {
                ps.Value = defVal;
                ps.Auto = (caps == FLAG_AUTO);
            }
            return ps;
        }

        private static bool HasMechanicalPanTilt(IAMCameraControl cam, XuMap xu)
        {
            if (cam != null)
            {
                int min, max, step, defVal, caps;
                int hrPan = cam.GetRange(CC_PAN_RELATIVE, out min, out max, out step, out defVal, out caps);
                int hrTilt = cam.GetRange(CC_TILT_RELATIVE, out min, out max, out step, out defVal, out caps);
                if (hrPan == 0 && hrTilt == 0)
                {
                    return true;
                }
            }
            return xu != null && xu.PeripheralNode >= 0;
        }

        private static int Clamp(int value, int min, int max)
        {
            if (value < min) return min;
            if (value > max) return max;
            return value;
        }

        private static bool ParseDirection(string raw, out int dir)
        {
            if (!int.TryParse(raw, NumberStyles.Integer, CultureInfo.InvariantCulture, out dir))
            {
                return false;
            }
            return dir == -1 || dir == 0 || dir == 1;
        }

        private static void StopPanTilt(IAMCameraControl cam)
        {
            if (cam == null) return;
            try { cam.Set(CC_PAN_RELATIVE, 0, FLAG_MANUAL); } catch { }
            try { cam.Set(CC_TILT_RELATIVE, 0, FLAG_MANUAL); } catch { }
        }

        private static string BuildCameraJson(IAMCameraControl cam)
        {
            PropState zoom = ReadCamProp(cam, CC_ZOOM, false);
            PropState exposure = ReadCamProp(cam, CC_EXPOSURE, false);
            PropState focus = ReadCamProp(cam, CC_FOCUS, false);
            PropState lowLight = ReadCamProp(cam, CC_AUTO_EXPOSURE_PRIORITY, true);

            StringBuilder sb = new StringBuilder(512);
            sb.Append('{');
            sb.Append("\"zoom\":").Append(JsonHelper.FormatProp(zoom)).Append(',');
            sb.Append("\"exposure\":").Append(JsonHelper.FormatProp(exposure)).Append(',');
            sb.Append("\"focus\":").Append(JsonHelper.FormatProp(focus)).Append(',');
            sb.Append("\"low_light\":").Append(JsonHelper.FormatProp(lowLight));
            sb.Append('}');
            return sb.ToString();
        }

        private static string BuildImageJson(IAMVideoProcAmp vpa)
        {
            PropState brightness = ReadVpaProp(vpa, VPA_BRIGHTNESS);
            PropState contrast = ReadVpaProp(vpa, VPA_CONTRAST);
            PropState saturation = ReadVpaProp(vpa, VPA_SATURATION);
            PropState sharpness = ReadVpaProp(vpa, VPA_SHARPNESS);
            PropState whiteBalance = ReadVpaProp(vpa, VPA_WHITE_BALANCE);
            PropState backlightComp = ReadVpaProp(vpa, VPA_BACKLIGHT_COMP);
            PropState gain = ReadVpaProp(vpa, VPA_GAIN);

            StringBuilder sb = new StringBuilder(768);
            sb.Append('{');
            sb.Append("\"brightness\":").Append(JsonHelper.FormatProp(brightness)).Append(',');
            sb.Append("\"contrast\":").Append(JsonHelper.FormatProp(contrast)).Append(',');
            sb.Append("\"saturation\":").Append(JsonHelper.FormatProp(saturation)).Append(',');
            sb.Append("\"sharpness\":").Append(JsonHelper.FormatProp(sharpness)).Append(',');
            sb.Append("\"white_balance\":").Append(JsonHelper.FormatProp(whiteBalance)).Append(',');
            sb.Append("\"backlight_comp\":").Append(JsonHelper.FormatProp(backlightComp)).Append(',');
            sb.Append("\"gain\":").Append(JsonHelper.FormatProp(gain));
            sb.Append('}');
            return sb.ToString();
        }

        #endregion

        #region Command Handlers

        private static int HandleDevices(List<DeviceEntry> devices, int overrideIndex)
        {
            DeviceEntry selected = SelectDevice(devices, overrideIndex);
            int selectedIndex = selected != null ? selected.Index : -1;

            StringBuilder sb = new StringBuilder(512);
            sb.Append("{\"ok\":true,\"count\":").Append(JsonHelper.Int(devices.Count));
            sb.Append(",\"selected_index\":").Append(JsonHelper.Int(selectedIndex));
            sb.Append(",\"devices\":[");
            for (int i = 0; i < devices.Count; i++)
            {
                if (i > 0) sb.Append(',');
                DeviceEntry d = devices[i];
                sb.Append('{');
                sb.Append("\"index\":").Append(JsonHelper.Int(d.Index)).Append(',');
                sb.Append("\"name\":").Append(JsonHelper.Escape(d.Name)).Append(',');
                sb.Append("\"path\":").Append(JsonHelper.Escape(d.Path)).Append(',');
                sb.Append("\"vid\":").Append(JsonHelper.Escape(d.Vid)).Append(',');
                sb.Append("\"pid\":").Append(JsonHelper.Escape(d.Pid)).Append(',');
                sb.Append("\"is_ptz_pro2\":").Append(JsonHelper.Bool(d.IsPtzPro2));
                sb.Append('}');
            }
            sb.Append("]}");
            WriteLine(sb.ToString());
            return 0;
        }

        private static int HandleStatus(DeviceEntry selected, IAMCameraControl cam, IAMVideoProcAmp vpa, IKsTopologyInfo topo, IKsControl ks)
        {
            XuMap xu = ProbeExtensionUnits(topo, ks, true);
            bool mechPt = HasMechanicalPanTilt(cam, xu);

            StringBuilder sb = new StringBuilder(1536);
            sb.Append("{\"ok\":true,\"connected\":true,\"device\":{");
            sb.Append("\"index\":").Append(JsonHelper.Int(selected.Index)).Append(',');
            sb.Append("\"name\":").Append(JsonHelper.Escape(selected.Name)).Append(',');
            sb.Append("\"path\":").Append(JsonHelper.Escape(selected.Path)).Append(',');
            sb.Append("\"vid\":").Append(JsonHelper.Escape(selected.Vid)).Append(',');
            sb.Append("\"pid\":").Append(JsonHelper.Escape(selected.Pid)).Append(',');
            sb.Append("\"xu_peripheral\":").Append(JsonHelper.Bool(xu.PeripheralNode >= 0)).Append(',');
            sb.Append("\"xu_videopipe\":").Append(JsonHelper.Bool(xu.VideoPipeNode >= 0)).Append(',');
            sb.Append("\"xu_device_info\":").Append(JsonHelper.Bool(xu.DeviceInfoNode >= 0)).Append(',');
            if (xu.FirmwareVersion != null)
            {
                sb.Append("\"firmware\":").Append(JsonHelper.Escape(xu.FirmwareVersion)).Append(',');
            }
            sb.Append("\"mechanical_pt\":").Append(JsonHelper.Bool(mechPt));
            sb.Append("},\"camera\":").Append(BuildCameraJson(cam));
            sb.Append(",\"image\":").Append(BuildImageJson(vpa));
            sb.Append('}');

            WriteLine(sb.ToString());
            return 0;
        }

        private static int HandleMoveStart(List<string> args, IAMCameraControl cam)
        {
            if (args.Count < 3)
            {
                WriteLine(JsonHelper.Error("Usage: move_start <pan:-1|0|1> <tilt:-1|0|1>"));
                return 1;
            }
            if (cam == null)
            {
                WriteLine(JsonHelper.Error("IAMCameraControl interface not supported by device"));
                return 1;
            }

            int pan, tilt;
            if (!ParseDirection(args[1], out pan) || !ParseDirection(args[2], out tilt))
            {
                WriteLine(JsonHelper.Error("pan and tilt must be -1, 0, or 1"));
                return 1;
            }

            int hrPan = cam.Set(CC_PAN_RELATIVE, pan, FLAG_MANUAL);
            int hrTilt = cam.Set(CC_TILT_RELATIVE, tilt, FLAG_MANUAL);
            if (hrPan != 0 && hrTilt != 0)
            {
                WriteLine(JsonHelper.Error(string.Format(CultureInfo.InvariantCulture,
                    "Failed to start motion (pan hr=0x{0:X8}, tilt hr=0x{1:X8})", hrPan, hrTilt)));
                return 1;
            }

            WriteLine("{\"ok\":true,\"action\":\"move_start\",\"pan\":" + JsonHelper.Int(pan) + ",\"tilt\":" + JsonHelper.Int(tilt) + "}");
            return 0;
        }

        private static int HandleStop(IAMCameraControl cam)
        {
            if (cam == null)
            {
                WriteLine(JsonHelper.Error("IAMCameraControl interface not supported by device"));
                return 1;
            }

            int hrPan = cam.Set(CC_PAN_RELATIVE, 0, FLAG_MANUAL);
            int hrTilt = cam.Set(CC_TILT_RELATIVE, 0, FLAG_MANUAL);
            if (hrPan != 0 && hrTilt != 0)
            {
                WriteLine(JsonHelper.Error(string.Format(CultureInfo.InvariantCulture,
                    "Failed to stop motors (pan hr=0x{0:X8}, tilt hr=0x{1:X8})", hrPan, hrTilt)));
                return 1;
            }

            WriteLine("{\"ok\":true,\"action\":\"stop\",\"pan\":0,\"tilt\":0}");
            return 0;
        }

        private static int HandleMoveStep(List<string> args, IAMCameraControl cam)
        {
            if (args.Count < 3)
            {
                WriteLine(JsonHelper.Error("Usage: move_step <pan:-1|0|1> <tilt:-1|0|1> [duration_ms:40..1500]"));
                return 1;
            }
            if (cam == null)
            {
                WriteLine(JsonHelper.Error("IAMCameraControl interface not supported by device"));
                return 1;
            }

            int pan, tilt;
            if (!ParseDirection(args[1], out pan) || !ParseDirection(args[2], out tilt))
            {
                WriteLine(JsonHelper.Error("pan and tilt must be -1, 0, or 1"));
                return 1;
            }

            int durationMs = 120;
            if (args.Count >= 4)
            {
                int parsedMs;
                if (!int.TryParse(args[3], NumberStyles.Integer, CultureInfo.InvariantCulture, out parsedMs))
                {
                    WriteLine(JsonHelper.Error("Invalid duration_ms: " + args[3]));
                    return 1;
                }
                durationMs = Clamp(parsedMs, 40, 1500);
            }

            if (pan == 0 && tilt == 0)
            {
                StopPanTilt(cam);
                WriteLine("{\"ok\":true,\"action\":\"move_step\",\"pan\":0,\"tilt\":0,\"duration_ms\":0,\"elapsed_ms\":0}");
                return 0;
            }

            Stopwatch sw = Stopwatch.StartNew();
            int hrPan = 0;
            int hrTilt = 0;
            try
            {
                if (pan != 0) hrPan = cam.Set(CC_PAN_RELATIVE, pan, FLAG_MANUAL);
                else cam.Set(CC_PAN_RELATIVE, 0, FLAG_MANUAL);

                if (tilt != 0) hrTilt = cam.Set(CC_TILT_RELATIVE, tilt, FLAG_MANUAL);
                else cam.Set(CC_TILT_RELATIVE, 0, FLAG_MANUAL);

                if ((pan == 0 || hrPan != 0) && (tilt == 0 || hrTilt != 0))
                {
                    WriteLine(JsonHelper.Error(string.Format(CultureInfo.InvariantCulture,
                        "Failed to start move_step (pan hr=0x{0:X8}, tilt hr=0x{1:X8})", hrPan, hrTilt)));
                    return 1;
                }

                while (sw.ElapsedMilliseconds < durationMs)
                {
                    long remaining = durationMs - sw.ElapsedMilliseconds;
                    if (remaining > 15)
                    {
                        Thread.Sleep((int)(remaining - 10));
                    }
                    else if (remaining > 2)
                    {
                        Thread.Sleep(1);
                    }
                    else
                    {
                        Thread.SpinWait(50);
                    }
                }
            }
            finally
            {
                StopPanTilt(cam);
            }
            sw.Stop();

            WriteLine("{\"ok\":true,\"action\":\"move_step\",\"pan\":" + JsonHelper.Int(pan) +
                      ",\"tilt\":" + JsonHelper.Int(tilt) +
                      ",\"duration_ms\":" + JsonHelper.Int(durationMs) +
                      ",\"elapsed_ms\":" + JsonHelper.Int(sw.ElapsedMilliseconds) + "}");
            return 0;
        }

        private static int HandleZoomSet(List<string> args, IAMCameraControl cam)
        {
            if (args.Count < 2)
            {
                WriteLine(JsonHelper.Error("Usage: zoom_set <value:100..1000>"));
                return 1;
            }
            if (cam == null)
            {
                WriteLine(JsonHelper.Error("IAMCameraControl interface not supported by device"));
                return 1;
            }

            int requested;
            if (!int.TryParse(args[1], NumberStyles.Integer, CultureInfo.InvariantCulture, out requested))
            {
                WriteLine(JsonHelper.Error("Invalid zoom value: " + args[1]));
                return 1;
            }

            PropState range = ReadCamProp(cam, CC_ZOOM, false);
            if (!range.Supported)
            {
                WriteLine(JsonHelper.Error("Zoom is not supported by this device"));
                return 1;
            }

            int target = Clamp(requested, range.Min, range.Max);
            int hr = cam.Set(CC_ZOOM, target, FLAG_MANUAL);
            if (hr != 0)
            {
                WriteLine(JsonHelper.Error(string.Format(CultureInfo.InvariantCulture, "Failed to set zoom (hr=0x{0:X8})", hr)));
                return 1;
            }

            PropState after = ReadCamProp(cam, CC_ZOOM, false);
            int actual = after.Supported ? after.Value : target;
            WriteLine("{\"ok\":true,\"action\":\"zoom_set\",\"value\":" + JsonHelper.Int(actual) +
                      ",\"requested\":" + JsonHelper.Int(requested) +
                      ",\"min\":" + JsonHelper.Int(range.Min) +
                      ",\"max\":" + JsonHelper.Int(range.Max) + "}");
            return 0;
        }

        private static int HandleZoomStep(List<string> args, IAMCameraControl cam)
        {
            if (args.Count < 2)
            {
                WriteLine(JsonHelper.Error("Usage: zoom_step <delta:-500..500>"));
                return 1;
            }
            if (cam == null)
            {
                WriteLine(JsonHelper.Error("IAMCameraControl interface not supported by device"));
                return 1;
            }

            int rawDelta;
            if (!int.TryParse(args[1], NumberStyles.Integer, CultureInfo.InvariantCulture, out rawDelta))
            {
                WriteLine(JsonHelper.Error("Invalid zoom delta: " + args[1]));
                return 1;
            }
            int delta = Clamp(rawDelta, -500, 500);

            PropState current = ReadCamProp(cam, CC_ZOOM, false);
            if (!current.Supported)
            {
                WriteLine(JsonHelper.Error("Zoom is not supported by this device"));
                return 1;
            }

            int target = Clamp(current.Value + delta, current.Min, current.Max);
            int hr = cam.Set(CC_ZOOM, target, FLAG_MANUAL);
            if (hr != 0)
            {
                WriteLine(JsonHelper.Error(string.Format(CultureInfo.InvariantCulture, "Failed to step zoom (hr=0x{0:X8})", hr)));
                return 1;
            }

            PropState after = ReadCamProp(cam, CC_ZOOM, false);
            int actual = after.Supported ? after.Value : target;
            WriteLine("{\"ok\":true,\"action\":\"zoom_step\",\"previous\":" + JsonHelper.Int(current.Value) +
                      ",\"delta\":" + JsonHelper.Int(delta) +
                      ",\"value\":" + JsonHelper.Int(actual) +
                      ",\"min\":" + JsonHelper.Int(current.Min) +
                      ",\"max\":" + JsonHelper.Int(current.Max) + "}");
            return 0;
        }

        private static int HandleHome(IAMCameraControl cam, IKsTopologyInfo topo, IKsControl ks)
        {
            XuMap xu = ProbeExtensionUnits(topo, ks, false);
            if (xu.PeripheralNode < 0)
            {
                WriteLine(JsonHelper.Error("Logitech Peripheral XU not detected; cannot execute hardware Home"));
                return 1;
            }

            bool zoomXuOk = false;
            bool zoomCamOk = false;
            int hrZoomXu;
            if (xu.VideoPipeNode >= 0)
            {
                zoomXuOk = SetXuDword(ks, xu.VideoPipeNode, LOGITECH_XU_VIDEOPIPE_CONTROL, XU_VIDEO_FW_ZOOM_CONTROL, 0, out hrZoomXu);
            }

            if (cam != null)
            {
                PropState zRange = ReadCamProp(cam, CC_ZOOM, false);
                int homeZoom = zRange.Supported ? zRange.Min : 100;
                zoomCamOk = (cam.Set(CC_ZOOM, homeZoom, FLAG_MANUAL) == 0);
            }

            int hrHome;
            bool homeOk = SetXuDword(ks, xu.PeripheralNode, LOGITECH_XU_PERIPHERAL_CONTROL, XU_PERIPHERAL_PANTILT_MODE, 3, out hrHome);
            if (!homeOk)
            {
                WriteLine(JsonHelper.Error(string.Format(CultureInfo.InvariantCulture,
                    "Failed to send hardware Home command (hr=0x{0:X8})", hrHome)));
                return 1;
            }

            WriteLine("{\"ok\":true,\"action\":\"home\",\"mode_value\":3,\"zoom_xu\":" + JsonHelper.Bool(zoomXuOk) +
                      ",\"zoom_reset\":" + JsonHelper.Bool(zoomCamOk) + "}");
            return 0;
        }

        private static int HandlePreset(List<string> args, IKsTopologyInfo topo, IKsControl ks, bool recall)
        {
            string actionName = recall ? "preset_recall" : "preset_save";
            if (args.Count < 2)
            {
                WriteLine(JsonHelper.Error("Usage: " + actionName + " <slot:1..8>"));
                return 1;
            }

            int slot;
            if (!int.TryParse(args[1], NumberStyles.Integer, CultureInfo.InvariantCulture, out slot) || slot < 1 || slot > 8)
            {
                WriteLine(JsonHelper.Error("Preset slot must be an integer from 1 to 8"));
                return 1;
            }

            XuMap xu = ProbeExtensionUnits(topo, ks, false);
            if (xu.PeripheralNode < 0)
            {
                WriteLine(JsonHelper.Error("Logitech Peripheral XU not detected; hardware presets unavailable"));
                return 1;
            }

            uint modeVal = recall ? (uint)((slot - 1) + 12) : (uint)((slot - 1) + 4);
            int hr;
            if (!SetXuDword(ks, xu.PeripheralNode, LOGITECH_XU_PERIPHERAL_CONTROL, XU_PERIPHERAL_PANTILT_MODE, modeVal, out hr))
            {
                WriteLine(JsonHelper.Error(string.Format(CultureInfo.InvariantCulture,
                    "Hardware {0} slot {1} failed (hr=0x{2:X8})", actionName, slot, hr)));
                return 1;
            }

            WriteLine("{\"ok\":true,\"action\":" + JsonHelper.Escape(actionName) +
                      ",\"slot\":" + JsonHelper.Int(slot) +
                      ",\"mode_value\":" + JsonHelper.Int(modeVal) + "}");
            return 0;
        }

        private static int HandleSetProp(List<string> args, IAMCameraControl cam, IAMVideoProcAmp vpa)
        {
            if (args.Count < 3)
            {
                WriteLine(JsonHelper.Error("Usage: set_prop <name> <value> [auto:0|1]"));
                return 1;
            }

            string rawName = args[1].Trim().ToLowerInvariant();
            string canonical;
            bool isCamera;
            int propId;

            if (!ResolveProperty(rawName, out canonical, out isCamera, out propId))
            {
                WriteLine(JsonHelper.Error("Unsupported property: " + args[1]));
                return 1;
            }

            bool explicitAuto = false;
            bool wantAuto = false;
            int parsedVal = 0;
            bool hasValue = false;

            if (string.Equals(args[2], "auto", StringComparison.OrdinalIgnoreCase))
            {
                explicitAuto = true;
                wantAuto = true;
            }
            else if (!int.TryParse(args[2], NumberStyles.Integer, CultureInfo.InvariantCulture, out parsedVal))
            {
                WriteLine(JsonHelper.Error("Invalid property value: " + args[2]));
                return 1;
            }
            else
            {
                hasValue = true;
            }

            if (args.Count >= 4)
            {
                string autoArg = args[3].Trim().ToLowerInvariant();
                if (autoArg == "1" || autoArg == "true" || autoArg == "auto")
                {
                    explicitAuto = true;
                    wantAuto = true;
                }
                else if (autoArg == "0" || autoArg == "false" || autoArg == "manual")
                {
                    explicitAuto = true;
                    wantAuto = false;
                }
                else
                {
                    WriteLine(JsonHelper.Error("Invalid auto flag (expected 0 or 1): " + args[3]));
                    return 1;
                }
            }

            if (isCamera)
            {
                if (cam == null)
                {
                    WriteLine(JsonHelper.Error("IAMCameraControl interface not supported"));
                    return 1;
                }

                PropState current = ReadCamProp(cam, propId, propId == CC_AUTO_EXPOSURE_PRIORITY);
                if (!current.Supported)
                {
                    WriteLine(JsonHelper.Error("Property '" + canonical + "' is not supported by this camera"));
                    return 1;
                }

                if (explicitAuto && wantAuto && (current.Caps & FLAG_AUTO) == 0)
                {
                    WriteLine(JsonHelper.Error("Property '" + canonical + "' does not support Auto mode"));
                    return 1;
                }

                int flags = wantAuto ? FLAG_AUTO : ((current.Caps & FLAG_MANUAL) != 0 ? FLAG_MANUAL : FLAG_AUTO);
                int targetVal = hasValue ? Clamp(parsedVal, current.Min, current.Max) : current.Value;

                int hr = cam.Set(propId, targetVal, flags);
                if (hr != 0)
                {
                    WriteLine(JsonHelper.Error(string.Format(CultureInfo.InvariantCulture,
                        "Failed to set {0} (hr=0x{1:X8})", canonical, hr)));
                    return 1;
                }

                PropState updated = ReadCamProp(cam, propId, propId == CC_AUTO_EXPOSURE_PRIORITY);
                WriteLine("{\"ok\":true,\"action\":\"set_prop\",\"name\":" + JsonHelper.Escape(canonical) +
                          ",\"property\":" + JsonHelper.FormatProp(updated) + "}");
                return 0;
            }
            else
            {
                if (vpa == null)
                {
                    WriteLine(JsonHelper.Error("IAMVideoProcAmp interface not supported"));
                    return 1;
                }

                PropState current = ReadVpaProp(vpa, propId);
                if (!current.Supported)
                {
                    WriteLine(JsonHelper.Error("Property '" + canonical + "' is not supported by this camera"));
                    return 1;
                }

                if (explicitAuto && wantAuto && (current.Caps & FLAG_AUTO) == 0)
                {
                    WriteLine(JsonHelper.Error("Property '" + canonical + "' does not support Auto mode"));
                    return 1;
                }

                int flags = wantAuto ? FLAG_AUTO : ((current.Caps & FLAG_MANUAL) != 0 ? FLAG_MANUAL : FLAG_AUTO);
                int targetVal = hasValue ? Clamp(parsedVal, current.Min, current.Max) : current.Value;

                int hr = vpa.Set(propId, targetVal, flags);
                if (hr != 0)
                {
                    WriteLine(JsonHelper.Error(string.Format(CultureInfo.InvariantCulture,
                        "Failed to set {0} (hr=0x{1:X8})", canonical, hr)));
                    return 1;
                }

                PropState updated = ReadVpaProp(vpa, propId);
                WriteLine("{\"ok\":true,\"action\":\"set_prop\",\"name\":" + JsonHelper.Escape(canonical) +
                          ",\"property\":" + JsonHelper.FormatProp(updated) + "}");
                return 0;
            }
        }

        private static bool ResolveProperty(string name, out string canonical, out bool isCamera, out int propId)
        {
            canonical = null;
            isCamera = false;
            propId = -1;

            switch (name)
            {
                case "zoom":
                    canonical = "zoom"; isCamera = true; propId = CC_ZOOM; return true;
                case "exposure":
                    canonical = "exposure"; isCamera = true; propId = CC_EXPOSURE; return true;
                case "focus":
                    canonical = "focus"; isCamera = true; propId = CC_FOCUS; return true;
                case "low_light":
                case "lowlight":
                case "auto_exposure_priority":
                    canonical = "low_light"; isCamera = true; propId = CC_AUTO_EXPOSURE_PRIORITY; return true;
                case "brightness":
                    canonical = "brightness"; isCamera = false; propId = VPA_BRIGHTNESS; return true;
                case "contrast":
                    canonical = "contrast"; isCamera = false; propId = VPA_CONTRAST; return true;
                case "saturation":
                    canonical = "saturation"; isCamera = false; propId = VPA_SATURATION; return true;
                case "sharpness":
                    canonical = "sharpness"; isCamera = false; propId = VPA_SHARPNESS; return true;
                case "white_balance":
                case "whitebalance":
                case "wb":
                    canonical = "white_balance"; isCamera = false; propId = VPA_WHITE_BALANCE; return true;
                case "backlight_comp":
                case "backlight":
                case "backlight_compensation":
                    canonical = "backlight_comp"; isCamera = false; propId = VPA_BACKLIGHT_COMP; return true;
                case "gain":
                    canonical = "gain"; isCamera = false; propId = VPA_GAIN; return true;
                default:
                    return false;
            }
        }

        private static int HandleResetImage(IAMCameraControl cam, IAMVideoProcAmp vpa)
        {
            List<string> resetProps = new List<string>();

            if (vpa != null)
            {
                ResetVpaProp(vpa, VPA_BRIGHTNESS, "brightness", false, resetProps);
                ResetVpaProp(vpa, VPA_CONTRAST, "contrast", false, resetProps);
                ResetVpaProp(vpa, VPA_SATURATION, "saturation", false, resetProps);
                ResetVpaProp(vpa, VPA_SHARPNESS, "sharpness", false, resetProps);
                ResetVpaProp(vpa, VPA_WHITE_BALANCE, "white_balance", true, resetProps);
                ResetVpaProp(vpa, VPA_BACKLIGHT_COMP, "backlight_comp", false, resetProps);
                ResetVpaProp(vpa, VPA_GAIN, "gain", false, resetProps);
            }

            if (cam != null)
            {
                ResetCamProp(cam, CC_EXPOSURE, "exposure", true, false, resetProps);
                ResetCamProp(cam, CC_FOCUS, "focus", true, false, resetProps);
                ResetCamProp(cam, CC_AUTO_EXPOSURE_PRIORITY, "low_light", false, true, resetProps);
            }

            StringBuilder sb = new StringBuilder(1024);
            sb.Append("{\"ok\":true,\"action\":\"reset_image\",\"reset\":[");
            for (int i = 0; i < resetProps.Count; i++)
            {
                if (i > 0) sb.Append(',');
                sb.Append(JsonHelper.Escape(resetProps[i]));
            }
            sb.Append("],\"camera\":").Append(BuildCameraJson(cam));
            sb.Append(",\"image\":").Append(BuildImageJson(vpa));
            sb.Append('}');
            WriteLine(sb.ToString());
            return 0;
        }

        private static void ResetVpaProp(IAMVideoProcAmp vpa, int propId, string name, bool preferAuto, List<string> resetList)
        {
            PropState ps = ReadVpaProp(vpa, propId);
            if (!ps.Supported) return;

            int flags = (preferAuto && (ps.Caps & FLAG_AUTO) != 0) ? FLAG_AUTO : FLAG_MANUAL;
            if (vpa.Set(propId, ps.Default, flags) == 0)
            {
                resetList.Add(name);
            }
        }

        private static void ResetCamProp(IAMCameraControl cam, int propId, string name, bool preferAuto, bool allowFallbackRange, List<string> resetList)
        {
            PropState ps = ReadCamProp(cam, propId, allowFallbackRange);
            if (!ps.Supported) return;

            int flags = (preferAuto && (ps.Caps & FLAG_AUTO) != 0) ? FLAG_AUTO : FLAG_MANUAL;
            if (cam.Set(propId, ps.Default, flags) == 0)
            {
                resetList.Add(name);
            }
        }

        #endregion
    }
}
