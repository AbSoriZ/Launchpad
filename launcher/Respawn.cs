// respawn.exe <parent pid> <log file> <program> [arguments]: starts a program as a child of another running process.
// A restart (server.mjs respawn) uses it so the new app.mjs belongs to Launchpad.exe, not to the old app.mjs, which
// ends: Task Manager can then list the app and its exports under "Launchpad". Prints "pid <n>", then waits and
// returns the program's exit code. Exit code 125: nothing was started. C# 5, built by launcher\build.ps1.
using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

static class Respawn
{
    [StructLayout(LayoutKind.Sequential)] struct SA { public int len; public IntPtr sd; public int inherit; }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct SI
    {
        public int cb; public string r1, desktop, title; public int x, y, xs, ys, xc, yc, fill, flags; public short show, r2;
        public IntPtr r3, input, output, error; public IntPtr attributes;
    }
    [StructLayout(LayoutKind.Sequential)] struct PI { public IntPtr process, thread; public int pid, tid; }
    [DllImport("kernel32", SetLastError = true)] static extern IntPtr OpenProcess(int access, bool inherit, int pid);
    [DllImport("kernel32", SetLastError = true, CharSet = CharSet.Unicode)] static extern IntPtr CreateFile(string f, uint access, int share, IntPtr sa, int how, int flags, IntPtr t);
    [DllImport("kernel32", SetLastError = true)] static extern bool DuplicateHandle(IntPtr fromP, IntPtr h, IntPtr toP, out IntPtr res, int access, bool inherit, int options);
    [DllImport("kernel32", SetLastError = true)] static extern bool InitializeProcThreadAttributeList(IntPtr l, int n, int f, ref IntPtr size);
    [DllImport("kernel32", SetLastError = true)] static extern bool UpdateProcThreadAttribute(IntPtr l, int f, IntPtr a, IntPtr v, IntPtr size, IntPtr p, IntPtr r);
    [DllImport("kernel32", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool CreateProcess(string app, StringBuilder cmd, IntPtr pa, IntPtr ta, bool inherit, int flags, IntPtr env, string dir, ref SI si, out PI pi);
    [DllImport("kernel32")] static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32")] static extern int WaitForSingleObject(IntPtr h, int ms);
    [DllImport("kernel32")] static extern bool GetExitCodeProcess(IntPtr h, out int code);

    static void Check(bool ok) { if (!ok) throw new Win32Exception(); }
    /** One argument, quoted as Windows programs read it back. */
    static string Quote(string a)
    {
        var s = new StringBuilder("\""); int slashes = 0;
        foreach (char c in a)
        {
            if (c == '\\') { slashes++; continue; }
            s.Append('\\', c == '"' ? slashes * 2 + 1 : slashes); slashes = 0; s.Append(c);
        }
        return s.Append('\\', slashes * 2).Append('"').ToString();
    }

    static int Main(string[] a)
    {
        try
        {
            // create process, duplicate handle
            IntPtr parent = OpenProcess(0x0080 | 0x0040, false, int.Parse(a[0])); Check(parent != IntPtr.Zero);
            // the output handles have to exist in the parent: a child inherits from the process that counts as its parent
            IntPtr log = CreateFile(a[1], 0x40000000, 7, IntPtr.Zero, 2, 0x80, IntPtr.Zero); Check(log != new IntPtr(-1));
            IntPtr theirs; Check(DuplicateHandle(GetCurrentProcess(), log, parent, out theirs, 0, true, 2));
            PI pi;
            try
            {
                IntPtr size = IntPtr.Zero; InitializeProcThreadAttributeList(IntPtr.Zero, 2, 0, ref size);
                IntPtr list = Marshal.AllocHGlobal(size); Check(InitializeProcThreadAttributeList(list, 2, 0, ref size));
                IntPtr pp = Marshal.AllocHGlobal(IntPtr.Size), hh = Marshal.AllocHGlobal(IntPtr.Size);
                Marshal.WriteIntPtr(pp, parent); Marshal.WriteIntPtr(hh, theirs);
                Check(UpdateProcThreadAttribute(list, 0, new IntPtr(0x20000), pp, new IntPtr(IntPtr.Size), IntPtr.Zero, IntPtr.Zero));   // the parent
                Check(UpdateProcThreadAttribute(list, 0, new IntPtr(0x20002), hh, new IntPtr(IntPtr.Size), IntPtr.Zero, IntPtr.Zero));   // the only handle passed on
                var si = new SI(); si.cb = Marshal.SizeOf(typeof(SI)); si.flags = 0x100; si.output = theirs; si.error = theirs; si.attributes = list;
                var cmd = new StringBuilder(); for (int i = 2; i < a.Length; i++) cmd.Append(i > 2 ? " " : "").Append(Quote(a[i]));
                Check(CreateProcess(a[2], cmd, IntPtr.Zero, IntPtr.Zero, true, 0x80000 | 0x08000000, IntPtr.Zero, Directory.GetCurrentDirectory(), ref si, out pi));   // no console window
            }
            finally { IntPtr mine; DuplicateHandle(parent, theirs, GetCurrentProcess(), out mine, 0, false, 1 | 2); }   // take the parent's copy back
            Console.WriteLine("pid " + pi.pid); Console.Out.Flush();
            WaitForSingleObject(pi.process, -1);
            int code; GetExitCodeProcess(pi.process, out code); return code;
        }
        catch (Exception e) { Console.Error.WriteLine(e.Message); return 125; }
    }
}
