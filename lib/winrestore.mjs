// Brings the app's other windows (by their title) up with the one in front: un-minimized, and just under it, without taking the focus (Windows only).
// The browser blocks window.focus() on another window unless the page had a click, so the editor asks this:
// one PowerShell kept running (Add-Type compiles once), a JSON line of titles per request on its stdin, the count back on stdout.
import { spawn } from 'node:child_process';

const PS = String.raw`
Add-Type @"
using System; using System.Text; using System.Runtime.InteropServices;
public static class LpWin {
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint f);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  public static int Restore(string[] titles) {
    int n = 0; IntPtr fg = GetForegroundWindow();
    EnumWindows((h, l) => {
      if (h == fg || !IsWindowVisible(h)) return true;
      var sb = new StringBuilder(512); GetWindowText(h, sb, 512); var t = sb.ToString();
      foreach (var w in titles) if (w.Length > 0 && t.StartsWith(w)) { if (IsIconic(h)) ShowWindow(h, 4); SetWindowPos(h, fg, 0, 0, 0, 0, 0x0013); n++; break; }   // un-minimized without the focus, then just under the window in front (the editor): over every other app
      return true;
    }, IntPtr.Zero);
    return n;
  }
}
"@
while ($true) { $l = [Console]::In.ReadLine(); if ($l -eq $null) { break }; try { $n = [LpWin]::Restore(($l | ConvertFrom-Json)) } catch { $n = -1 }; [Console]::Out.WriteLine($n); [Console]::Out.Flush() }
`;

let ps = null, queue = [], buf = '';
function helper() {
  if (ps && ps.exitCode == null && !ps.killed) return ps;
  ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(PS, 'utf16le').toString('base64')], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  buf = ''; queue = [];
  ps.stdout.setEncoding('utf8');
  ps.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (/^-?\d+$/.test(line)) { const r = queue.shift(); if (r) r(+line); } } });
  ps.on('exit', () => { for (const r of queue.splice(0)) r(-1); ps = null; });
  return ps;
}
/** the windows whose title starts with one of `titles` come up under the window in front; resolves to how many (-1: failed) */
export function restoreWindows(titles) {
  if (process.platform !== 'win32') return Promise.resolve(0);
  const list = (titles || []).map((t) => String(t).slice(0, 200)).filter(Boolean).slice(0, 8); if (!list.length) return Promise.resolve(0);
  const p = helper();
  return new Promise((res) => { const tm = setTimeout(() => { const i = queue.indexOf(done); if (i >= 0) queue.splice(i, 1); res(-1); }, 8000); function done(n) { clearTimeout(tm); res(n); } queue.push(done); p.stdin.write(JSON.stringify(list) + '\n'); });
}
export function stopHelper() { try { ps?.stdin.end(); ps?.kill(); } catch { /* gone */ } }
