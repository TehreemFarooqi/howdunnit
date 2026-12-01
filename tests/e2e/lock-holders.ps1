# Who holds files in a folder: the Restart Manager list of processes, the files that cannot be opened exclusively, and the Electron
# processes still alive. Used by removeTempDir in helpers.ts when a test folder cannot be deleted, so the cause is recorded.
param([string]$Dir)
Add-Type -TypeDefinition @'
using System; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class RmLocks {
  [StructLayout(LayoutKind.Sequential)] struct RM_UNIQUE_PROCESS { public int dwProcessId; public System.Runtime.InteropServices.ComTypes.FILETIME ProcessStartTime; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct RM_PROCESS_INFO {
    public RM_UNIQUE_PROCESS Process;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string strAppName;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string strServiceShortName;
    public int ApplicationType; public uint AppStatus; public uint TSSessionId; [MarshalAs(UnmanagedType.Bool)] public bool bRestartable; }
  [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)] static extern int RmStartSession(out uint h, int f, string key);
  [DllImport("rstrtmgr.dll")] static extern int RmEndSession(uint h);
  [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)] static extern int RmRegisterResources(uint h, uint n, string[] files, uint a, IntPtr b, uint c, string[] d);
  [DllImport("rstrtmgr.dll")] static extern int RmGetList(uint h, out uint needed, ref uint n, [In, Out] RM_PROCESS_INFO[] info, ref uint reasons);
  public static List<string> Who(string[] files) {
    var r = new List<string>(); uint h; if (RmStartSession(out h, 0, Guid.NewGuid().ToString()) != 0) return r;
    try {
      if (RmRegisterResources(h, (uint)files.Length, files, 0, IntPtr.Zero, 0, null) != 0) return r;
      uint need = 0, n = 0, why = 0; RmGetList(h, out need, ref n, null, ref why);
      if (need == 0) return r;
      var info = new RM_PROCESS_INFO[need]; n = need;
      if (RmGetList(h, out need, ref n, info, ref why) == 0) for (int i = 0; i < n; i++) r.Add(info[i].Process.dwProcessId + " " + info[i].strAppName + " type=" + info[i].ApplicationType);
    } finally { RmEndSession(h); }
    return r;
  }
}
'@
$files = @(Get-ChildItem -LiteralPath $Dir -Recurse -File -Force -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName })
"FILES $($files.Count)"
if ($files.Count -gt 0) { [RmLocks]::Who($files) | ForEach-Object { "HOLDER $_" } }
# which files are still open: try opening each for exclusive delete
$busy = foreach ($f in $files) { try { $s = [IO.File]::Open($f, 'Open', 'ReadWrite', 'None'); $s.Close() } catch { $f.Substring($Dir.Length) } }
"BUSY " + (($busy | Select-Object -First 8) -join ', ')
Get-CimInstance Win32_Process -Filter "Name='electron.exe' or Name='howdunnit.exe'" | ForEach-Object {
  $t = if ($_.CommandLine -match '--type=([a-z-]+)') { $Matches[1] } else { 'browser' }
  $u = if ($_.CommandLine -match '--utility-sub-type=([A-Za-z.]+)') { $Matches[1] } else { '' }
  "ELECTRON $($_.ProcessId) parent=$($_.ParentProcessId) $t $u started=$($_.CreationDate)"
}
