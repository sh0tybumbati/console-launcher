# Controller + volume helper for the console launcher on Windows. Uses only what ships with
# Windows 10/11 (PowerShell 5.1, .NET Framework, XInput 1.4, Core Audio).
#  - Guide button (or Back+Start) -> prints "home" so the launcher comes back.
#  - Maps the pad to keyboard + mouse for every app (same layout as the Linux service):
#      d-pad / left stick = arrows   A = Enter   B = Esc   X = Space   Y = F
#      right stick = mouse           RB / R3 = left click    LB = right click
#      LT / RT = volume down / up (prints "vol" so the launcher shows its indicator)
# stdin:  "mode on" | "mode off" | "speed <px/s>" | "vol get" | "vol set <0-1>" | "vol step <+-d>" | "vol mute"
#         "audio outputs" | "audio set <endpoint id>" | "display list" | "display set <w> <h> <hz>" | "display reset"
# stdout: "ready mapper" | "ready nomapper" | "home" | "vol" | "volume <0-1> <0|1>"
#         "outputs <json>" | "display <json>" | "displayset <ok|error>"
# Tip: turn off Settings > Gaming > "Open Xbox Game Bar using this button on a controller",
# otherwise Windows also opens the Game Bar when you press Guide.
$ErrorActionPreference = 'Stop'
Add-Type -Language CSharp -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text;
using System.Runtime.InteropServices;
using System.Threading;

[ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioEndpointVolume {
  int RegisterControlChangeNotify(IntPtr p); int UnregisterControlChangeNotify(IntPtr p);
  int GetChannelCount(out uint n); int SetMasterVolumeLevel(float db, IntPtr ctx);
  int SetMasterVolumeLevelScalar(float level, IntPtr ctx);
  int GetMasterVolumeLevel(out float db);
  int GetMasterVolumeLevelScalar(out float level);
  int SetChannelVolumeLevel(uint c, float db, IntPtr ctx); int SetChannelVolumeLevelScalar(uint c, float l, IntPtr ctx);
  int GetChannelVolumeLevel(uint c, out float db); int GetChannelVolumeLevelScalar(uint c, out float l);
  int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, IntPtr ctx);
  int GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);
}
[StructLayout(LayoutKind.Sequential)] struct PropKey { public Guid fmtid; public int pid; }
[StructLayout(LayoutKind.Explicit)] struct PropVariant { [FieldOffset(0)] public short vt; [FieldOffset(8)] public IntPtr p; [FieldOffset(16)] public IntPtr p2; }
[ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IPropertyStore { int GetCount(out int n); int GetAt(int i, out PropKey k); int GetValue(ref PropKey k, out PropVariant v); }
[ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevice {
  int Activate(ref Guid iid, int ctx, IntPtr p, [MarshalAs(UnmanagedType.IUnknown)] out object o);
  int OpenPropertyStore(int access, out IPropertyStore store);
  int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
  int GetState(out int state);
}
[ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceCollection { int GetCount(out uint n); int Item(uint i, out IMMDevice dev); }
[ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumerator { int EnumAudioEndpoints(int flow, int mask, out IMMDeviceCollection devs); int GetDefaultAudioEndpoint(int flow, int role, out IMMDevice dev); }
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumerator {}
// Undocumented but stable since Windows 7; it's how every "switch audio device" tool sets the default output.
[ComImport, Guid("F8679F50-850A-41CF-9C72-430F290290C8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IPolicyConfig {
  int GetMixFormat(); int GetDeviceFormat(); int ResetDeviceFormat(); int SetDeviceFormat(); int GetProcessingPeriod();
  int SetProcessingPeriod(); int GetShareMode(); int SetShareMode(); int GetPropertyValue(); int SetPropertyValue();
  int SetDefaultEndpoint([MarshalAs(UnmanagedType.LPWStr)] string id, int role);
}
[ComImport, Guid("870AF99C-171D-4F9E-AF0D-E63DF40C2BC9")] class PolicyConfigClient {}

[StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
struct DEVMODE {
  [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmDeviceName;
  public short dmSpecVersion, dmDriverVersion, dmSize, dmDriverExtra; public int dmFields;
  public int dmPositionX, dmPositionY, dmDisplayOrientation, dmDisplayFixedOutput;
  public short dmColor, dmDuplex, dmYResolution, dmTTOption, dmCollate;
  [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmFormName;
  public short dmLogPixels; public int dmBitsPerPel, dmPelsWidth, dmPelsHeight, dmDisplayFlags, dmDisplayFrequency;
  public int dmICMMethod, dmICMIntent, dmMediaType, dmDitherType, dmReserved1, dmReserved2, dmPanningWidth, dmPanningHeight;
}

public static class ConsoleHelper {
  [StructLayout(LayoutKind.Sequential)]
  struct XState { public uint Packet; public ushort Buttons; public byte LT, RT; public short LX, LY, RX, RY; }
  [DllImport("xinput1_4.dll", EntryPoint = "#100")] static extern int XInputGetStateEx(int i, out XState s);   // includes Guide
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] static extern void mouse_event(uint flags, int dx, int dy, uint data, UIntPtr extra);
  [DllImport("user32.dll")] static extern uint MapVirtualKey(uint code, uint type);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool EnumDisplaySettings(string dev, int mode, ref DEVMODE dm);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int ChangeDisplaySettings(ref DEVMODE dm, int flags);
  [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "ChangeDisplaySettings")] static extern int ResetDisplaySettings(IntPtr dm, int flags);
  [DllImport("ole32.dll")] static extern int PropVariantClear(ref PropVariant v);

  const ushort UP = 0x1, DOWN = 0x2, LEFT = 0x4, RIGHT = 0x8, START = 0x10, BACK = 0x20, R3 = 0x80,
    LB = 0x100, RB = 0x200, GUIDE = 0x400, A = 0x1000, B = 0x2000, X = 0x4000, Y = 0x8000;
  const int VK_UP = 0x26, VK_DOWN = 0x28, VK_LEFT = 0x25, VK_RIGHT = 0x27, VK_ENTER = 0x0D, VK_ESC = 0x1B,
    VK_SPACE = 0x20, VK_F = 0x46, MOUSE_L = -1, MOUSE_R = -2;

  static readonly object outLock = new object();
  static volatile bool mapping = true;
  static double speed = 900;     // pixels/second at full deflection
  static readonly HashSet<int> held = new HashSet<int>();
  static readonly int[,] dir = new int[4, 2];   // per pad: left-stick x/y direction with hysteresis

  static void Say(string s) { lock (outLock) { Console.Out.WriteLine(s); Console.Out.Flush(); } }

  // ---- audio (fresh endpoint per call so a changed default device is picked up) ----
  static IAudioEndpointVolume Endpoint() {
    IMMDeviceEnumerator e = (IMMDeviceEnumerator)new MMDeviceEnumerator();
    IMMDevice d; Marshal.ThrowExceptionForHR(e.GetDefaultAudioEndpoint(0, 1, out d));
    Guid iid = typeof(IAudioEndpointVolume).GUID; object o;
    Marshal.ThrowExceptionForHR(d.Activate(ref iid, 23, IntPtr.Zero, out o));
    return (IAudioEndpointVolume)o;
  }
  static float GetVol() { float v; Endpoint().GetMasterVolumeLevelScalar(out v); return v; }
  static void SetVol(double v) { Endpoint().SetMasterVolumeLevelScalar((float)Math.Max(0, Math.Min(1, v)), IntPtr.Zero); }
  static bool GetMute() { bool m; Endpoint().GetMute(out m); return m; }
  static void Audio(string[] a) {
    try {
      if (a[1] == "get") Say("volume " + GetVol().ToString("0.000", CultureInfo.InvariantCulture) + " " + (GetMute() ? "1" : "0"));
      else if (a[1] == "set") SetVol(double.Parse(a[2], CultureInfo.InvariantCulture));
      else if (a[1] == "step") { SetVol(GetVol() + double.Parse(a[2], CultureInfo.InvariantCulture)); Endpoint().SetMute(false, IntPtr.Zero); }
      else if (a[1] == "mute") Endpoint().SetMute(!GetMute(), IntPtr.Zero);
    } catch (Exception ex) { Console.Error.WriteLine("audio: " + ex.Message); if (a[1] == "get") Say("volume 1 0"); }
  }

  static string J(string s) {   // JSON string
    StringBuilder b = new StringBuilder("\"");
    foreach (char c in s) { if (c == '"' || c == '\\') b.Append('\\').Append(c); else if (c < ' ') b.Append(' '); else b.Append(c); }
    return b.Append('"').ToString();
  }

  // ---- audio outputs ----
  static void Outputs() {
    StringBuilder b = new StringBuilder("[");
    try {
      IMMDeviceEnumerator e = (IMMDeviceEnumerator)new MMDeviceEnumerator();
      string def = null; IMMDevice d;
      if (e.GetDefaultAudioEndpoint(0, 1, out d) == 0) d.GetId(out def);
      IMMDeviceCollection all; Marshal.ThrowExceptionForHR(e.EnumAudioEndpoints(0, 1, out all));   // render, active
      uint n; all.GetCount(out n);
      PropKey name = new PropKey(); name.fmtid = new Guid("A45C254E-DF1C-4EFD-8020-67D146A850E0"); name.pid = 14;   // FriendlyName
      for (uint i = 0; i < n; i++) {
        IMMDevice dev; all.Item(i, out dev);
        string id; dev.GetId(out id);
        IPropertyStore ps; dev.OpenPropertyStore(0, out ps);
        PropVariant v; ps.GetValue(ref name, out v);
        string label = v.vt == 31 ? Marshal.PtrToStringUni(v.p) : id;
        PropVariantClear(ref v);
        if (b.Length > 1) b.Append(',');
        b.Append("{\"id\":").Append(J(id)).Append(",\"name\":").Append(J(label)).Append(",\"def\":").Append(id == def ? "true" : "false").Append('}');
      }
    } catch (Exception ex) { Console.Error.WriteLine("outputs: " + ex.Message); }
    Say("outputs " + b.Append(']').ToString());
  }
  static void SetOutput(string id) {
    try { IPolicyConfig p = (IPolicyConfig)new PolicyConfigClient(); for (int role = 0; role < 3; role++) p.SetDefaultEndpoint(id, role); }
    catch (Exception ex) { Console.Error.WriteLine("set output: " + ex.Message); }
  }

  // ---- display modes (primary display). Changes are temporary: Windows' own setting returns on reset/reboot ----
  static DEVMODE NewMode() { DEVMODE m = new DEVMODE(); m.dmSize = (short)Marshal.SizeOf(typeof(DEVMODE)); return m; }
  static void Displays() {
    DEVMODE cur = NewMode(); EnumDisplaySettings(null, -1, ref cur);
    StringBuilder b = new StringBuilder();
    b.Append("{\"id\":\"primary\",\"name\":").Append(J(cur.dmDeviceName ?? "Display"))
     .Append(",\"current\":{\"w\":").Append(cur.dmPelsWidth).Append(",\"h\":").Append(cur.dmPelsHeight).Append(",\"hz\":").Append(cur.dmDisplayFrequency).Append("},\"modes\":[");
    HashSet<string> seen = new HashSet<string>();
    DEVMODE m = NewMode();
    for (int i = 0; EnumDisplaySettings(null, i, ref m); i++) {
      if (m.dmBitsPerPel != 32 || m.dmPelsWidth < 640) continue;
      string k = m.dmPelsWidth + "x" + m.dmPelsHeight + "@" + m.dmDisplayFrequency;
      if (!seen.Add(k)) continue;
      if (seen.Count > 1) b.Append(',');
      b.Append("{\"w\":").Append(m.dmPelsWidth).Append(",\"h\":").Append(m.dmPelsHeight).Append(",\"hz\":").Append(m.dmDisplayFrequency).Append('}');
    }
    Say("display " + b.Append("]}").ToString());
  }
  static void SetDisplay(int w, int h, int hz) {
    DEVMODE m = NewMode(); EnumDisplaySettings(null, -1, ref m);
    m.dmPelsWidth = w; m.dmPelsHeight = h; m.dmDisplayFrequency = hz;
    m.dmFields = 0x80000 | 0x100000 | 0x400000;   // DM_PELSWIDTH | DM_PELSHEIGHT | DM_DISPLAYFREQUENCY
    int r = ChangeDisplaySettings(ref m, 0);      // 0 = this session only, not saved
    Say("displayset " + (r == 0 ? "ok" : "error " + r));
  }

  // ---- synthetic input ----
  static void Key(int k, bool down) {
    if (down == held.Contains(k)) return;
    if (down) held.Add(k); else held.Remove(k);
    if (k == MOUSE_L) mouse_event(down ? 0x2u : 0x4u, 0, 0, 0, UIntPtr.Zero);
    else if (k == MOUSE_R) mouse_event(down ? 0x8u : 0x10u, 0, 0, 0, UIntPtr.Zero);
    else {
      bool ext = k >= VK_LEFT && k <= VK_DOWN;   // arrows are extended keys
      keybd_event((byte)k, (byte)MapVirtualKey((uint)k, 0), (ext ? 1u : 0u) | (down ? 0u : 2u), UIntPtr.Zero);
    }
  }
  static void ReleaseAll() { foreach (int k in new List<int>(held)) Key(k, false); }

  static int Hyst(int cur, double v) {   // same thresholds as the Linux service
    if (cur == 0) return v <= -0.55 ? -1 : (v >= 0.55 ? 1 : 0);
    if (Math.Abs(v) < 0.35) return 0;
    return v > 0 ? 1 : -1;
  }
  static double Curve(double v) {
    if (Math.Abs(v) < 0.15) return 0;
    v = (Math.Abs(v) - 0.15) / 0.85 * Math.Sign(v); return v * Math.Abs(v);
  }

  static void PadLoop() {
    XState s;
    try { XInputGetStateEx(0, out s); Say("ready mapper"); }
    catch (Exception ex) { Console.Error.WriteLine("xinput unavailable: " + ex.Message); Say("ready nomapper"); return; }
    ushort[] prev = new ushort[4];
    DateTime lastHome = DateTime.MinValue, nextVol = DateTime.MinValue, last = DateTime.UtcNow;
    double accX = 0, accY = 0;
    while (true) {
      HashSet<int> want = new HashSet<int>();
      double mx = 0, my = 0; int trig = 0; bool any = false;
      for (int i = 0; i < 4; i++) {
        if (XInputGetStateEx(i, out s) != 0) { prev[i] = 0; dir[i, 0] = dir[i, 1] = 0; continue; }
        any = true;
        ushort b = s.Buttons, pressed = (ushort)(b & ~prev[i]); prev[i] = b;
        bool combo = (b & (BACK | START)) == (BACK | START) && (pressed & (BACK | START)) != 0;
        if (((pressed & GUIDE) != 0 || combo) && (DateTime.UtcNow - lastHome).TotalSeconds > 0.8) { lastHome = DateTime.UtcNow; Say("home"); }
        dir[i, 0] = Hyst(dir[i, 0], s.LX / 32768.0);
        dir[i, 1] = Hyst(dir[i, 1], -s.LY / 32768.0);      // XInput Y is up-positive
        if ((b & UP) != 0 || dir[i, 1] < 0) want.Add(VK_UP);
        if ((b & DOWN) != 0 || dir[i, 1] > 0) want.Add(VK_DOWN);
        if ((b & LEFT) != 0 || dir[i, 0] < 0) want.Add(VK_LEFT);
        if ((b & RIGHT) != 0 || dir[i, 0] > 0) want.Add(VK_RIGHT);
        if ((b & A) != 0) want.Add(VK_ENTER);
        if ((b & B) != 0) want.Add(VK_ESC);
        if ((b & X) != 0) want.Add(VK_SPACE);
        if ((b & Y) != 0) want.Add(VK_F);
        if ((b & (RB | R3)) != 0) want.Add(MOUSE_L);
        if ((b & LB) != 0) want.Add(MOUSE_R);
        mx += Curve(s.RX / 32768.0); my += Curve(-s.RY / 32768.0);
        trig += (s.RT > 76 ? 1 : 0) - (s.LT > 76 ? 1 : 0);
      }
      DateTime now = DateTime.UtcNow; double dt = (now - last).TotalSeconds; last = now;
      if (!mapping) { ReleaseAll(); }
      else {
        foreach (int k in new List<int>(held)) if (!want.Contains(k)) Key(k, false);
        foreach (int k in want) Key(k, true);
        accX += mx * speed * dt; accY += my * speed * dt;
        int sx = (int)accX, sy = (int)accY; accX -= sx; accY -= sy;
        if (sx != 0 || sy != 0) mouse_event(0x1, sx, sy, 0, UIntPtr.Zero);
        if (trig != 0 && now >= nextVol) {
          nextVol = now.AddMilliseconds(120);
          try { SetVol(GetVol() + 0.03 * Math.Sign(trig)); Endpoint().SetMute(false, IntPtr.Zero); Say("vol"); }
          catch (Exception ex) { Console.Error.WriteLine("audio: " + ex.Message); }
        }
      }
      Thread.Sleep(any ? 8 : 250);   // poll slowly while no pad is connected
    }
  }

  public static void Run() {
    Thread t = new Thread(PadLoop); t.IsBackground = true; t.SetApartmentState(ApartmentState.MTA); t.Start();
    string line;
    while ((line = Console.In.ReadLine()) != null) {     // null = launcher exited
      string[] a = line.Trim().Split(' ');
      if (a[0] == "mode" && a.Length > 1) mapping = a[1] == "on";
      else if (a[0] == "speed" && a.Length > 1) {
        double v; if (double.TryParse(a[1], NumberStyles.Float, CultureInfo.InvariantCulture, out v)) speed = Math.Max(200, Math.Min(3000, v));
      }
      else if (a[0] == "vol" && a.Length > 1) Audio(a);
      else if (a[0] == "audio" && a.Length > 1 && a[1] == "outputs") Outputs();
      else if (a[0] == "audio" && a.Length > 2 && a[1] == "set") SetOutput(line.Trim().Substring(10).Trim());
      else if (a[0] == "display" && a.Length > 1 && a[1] == "list") Displays();
      else if (a[0] == "display" && a.Length > 4 && a[1] == "set") {
        int w, h, hz;
        if (int.TryParse(a[2], out w) && int.TryParse(a[3], out h) && int.TryParse(a[4], out hz)) SetDisplay(w, h, hz); else Say("displayset error bad mode");
      }
      else if (a[0] == "display" && a.Length > 1 && a[1] == "reset") { ResetDisplaySettings(IntPtr.Zero, 0); Say("displayset ok"); }
    }
  }
}
'@
[ConsoleHelper]::Run()
