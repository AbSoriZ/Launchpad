// The system's own "choose a folder" window, for the places that used to ask for a typed path.
// Windows and Mac only; elsewhere the caller keeps its text field.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { workerEnv } from './credentials.mjs';
import { httpError } from './store.mjs';

export const canChooseFolder = (platform = process.platform) => platform === 'darwin' || platform === 'win32';

const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
/** Where the window opens: the given folder, else the nearest one above it that exists, else the home folder. */
export function startFolder(from, home = os.homedir()) {
  let dir = typeof from === 'string' && path.isAbsolute(from) ? from : '';
  while (dir && !isDir(dir) && path.dirname(dir) !== dir) dir = path.dirname(dir);
  return dir && isDir(dir) ? dir : home;
}

// Keep paths out of the scripts: they travel as an argument (Mac) or in the environment (Windows).
const MAC = `on run argv
  tell current application to activate
  try
    set chosen to choose folder with prompt (item 1 of argv) default location ((POSIX file (item 2 of argv)) as alias)
    return POSIX path of chosen
  on error number -128
    return ""
  end try
end run`;
// The folder window of Windows Vista and later (IFileOpenDialog with "pick folders"). PowerShell's own
// FolderBrowserDialog is the small tree from Windows XP; it is the fallback when the newer one cannot be made.
const WIN = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
try {
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class LpFolder {
  [ComImport, Guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7")] class Dialog { }
  [ComImport, Guid("42f85136-db7e-439c-85f1-e4075d135fc8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IDialog {
    [PreserveSig] int Show(IntPtr owner);
    void SetFileTypes(uint n, IntPtr specs); void SetFileTypeIndex(uint i); void GetFileTypeIndex(out uint i);
    void Advise(IntPtr sink, out uint cookie); void Unadvise(uint cookie);
    void SetOptions(uint options); void GetOptions(out uint options);
    void SetDefaultFolder(IItem item); void SetFolder(IItem item); void GetFolder(out IItem item); void GetCurrentSelection(out IItem item);
    void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string name); void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string name);
    void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string title); void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string text);
    void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string text);
    void GetResult(out IItem item);
  }
  [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IItem {
    void BindToHandler(IntPtr ctx, ref Guid handler, ref Guid iid, out IntPtr result); void GetParent(out IItem parent);
    void GetDisplayName(uint kind, [MarshalAs(UnmanagedType.LPWStr)] out string name);
  }
  [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
  static extern void SHCreateItemFromParsingName(string path, IntPtr ctx, ref Guid iid, [MarshalAs(UnmanagedType.Interface)] out IItem item);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  public static string Pick(string title, string start) {
    IDialog d = (IDialog)new Dialog();
    d.SetOptions(0x20 | 0x40 | 0x800);   // pick folders, file system only, the path must exist
    d.SetTitle(title);
    try { Guid iid = typeof(IItem).GUID; IItem at; SHCreateItemFromParsingName(start, IntPtr.Zero, ref iid, out at); d.SetFolder(at); } catch { }
    if (d.Show(GetForegroundWindow()) != 0) return "";
    IItem item; d.GetResult(out item); string path; item.GetDisplayName(0x80058000, out path);
    return path;
  }
}
'@
  [Console]::Write([LpFolder]::Pick($env:LP_TITLE, $env:LP_FOLDER))
} catch {
  Add-Type -AssemblyName System.Windows.Forms
  $d = New-Object System.Windows.Forms.FolderBrowserDialog
  $d.Description = $env:LP_TITLE
  $d.SelectedPath = $env:LP_FOLDER
  if ($d.ShowDialog() -eq 'OK') { [Console]::Write($d.SelectedPath) }
}`;

/** Opens the folder window and gives { folder } ('' when it was cancelled). */
export function chooseFolder(from, title = 'Choose a folder', platform = process.platform) {
  if (!canChooseFolder(platform)) throw httpError(400, 'Enter the folder directly on this platform.');
  const dir = startFolder(from), prompt = String(title).replace(/[\r\n]/g, ' ').slice(0, 120);
  const failed = () => httpError(500, 'Could not open the folder window. Enter the folder directly.');
  return new Promise((resolve, reject) => {
    const done = (err, out) => (err ? reject(failed()) : resolve({ folder: String(out).replace(/\r?\n$/, '').replace(/(.)[\\/]$/, '$1') }));
    if (platform === 'darwin') execFile('/usr/bin/osascript', ['-e', MAC, prompt, dir], done);
    else execFile('powershell.exe', ['-NoProfile', '-STA', '-Command', WIN], { windowsHide: true, env: { ...workerEnv(), LP_TITLE: prompt, LP_FOLDER: dir } }, done);
  });
}
