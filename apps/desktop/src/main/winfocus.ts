// Windows Focus assist (Windows 10) / Do not disturb (Windows 11), read without admin rights or a native addon:
// a PowerShell child reads the WNF state WNF_SHEL_QUIETHOURS_ACTIVE_PROFILE_CHANGED with ntdll!NtQueryWnfStateData
// and prints the profile (0 off, 1 priority only, 2 alarms only) each time it changes. The value is the effective
// one, so focus turned on by an automatic rule (full screen, a game, set hours) counts too. docs/WINDOWS-FOCUS.md.
import { spawn, type ChildProcess } from 'node:child_process';

const script = (parent: number) => `
$src = @'
using System;
using System.Runtime.InteropServices;
public static class DexFocus {
  [DllImport("ntdll.dll")]
  static extern int NtQueryWnfStateData(ref ulong stateName, IntPtr typeId, IntPtr scope, out uint changeStamp, byte[] buffer, ref uint bufferSize);
  public static int Profile() {
    ulong name = 0x0D83063EA3BF1C75UL;
    uint stamp; uint size = 4; byte[] buf = new byte[4];
    if (NtQueryWnfStateData(ref name, IntPtr.Zero, IntPtr.Zero, out stamp, buf, ref size) != 0) return -1;
    return size >= 4 ? BitConverter.ToInt32(buf, 0) : -1;
  }
}
'@
Add-Type -TypeDefinition $src
$last = -99
while ($true) {
  if (-not (Get-Process -Id ${parent} -ErrorAction SilentlyContinue)) { exit }
  $p = [DexFocus]::Profile()
  if ($p -ne $last) { [Console]::Out.WriteLine($p); [Console]::Out.Flush(); $last = $p }
  Start-Sleep -Milliseconds 1500
}
`;

/** Watch Windows focus; onProfile gets 0, 1, 2, or -1 when Windows will not say. Returns stop. */
export function watchWindowsFocus(onProfile: (profile: number) => void): () => void {
  let child: ChildProcess | null = null;
  let stopped = false;
  let restarts = 0;
  const start = () => {
    const encoded = Buffer.from(script(process.pid), 'utf16le').toString('base64');
    child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    let buf = '';
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (s: string) => {
      buf += s;
      let i: number;
      while ((i = buf.indexOf('\n')) >= 0) {
        const n = Number(buf.slice(0, i).trim());
        buf = buf.slice(i + 1);
        if (Number.isInteger(n)) onProfile(n);
      }
    });
    child.on('error', () => {});
    child.on('exit', () => {
      child = null;
      if (stopped) return;
      onProfile(-1);
      // started again a few times, then left off until the app restarts
      if (restarts++ < 3) setTimeout(() => { if (!stopped) start(); }, 30_000);
    });
  };
  start();
  return () => { stopped = true; child?.kill(); child = null; };
}
