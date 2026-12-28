// Launchpad.exe: the Windows host of Launchpad. It starts the app (node app.mjs) and draws the app's own window
// with WebView2, the Edge engine that is part of Windows, so the window is Launchpad's own: Task Manager lists it as
// "Launchpad", with the engine's helper processes under it.
//
// The host contract (the same on every system; a Mac or Linux host only has to keep it, everything else is Node):
//   1. The host runs `node app.mjs` with LAUNCHPAD_HOST=<its own process id>, reading the app's output.
//   2. When the app answers, it prints one line: @window {"url":"http://127.0.0.1:4477/"}. The host opens that page in
//      its window. The app adopts the host as its window: a restart keeps it, Quit closes it (WM_CLOSE).
//   3. Closing the window keeps Launchpad in the tray; Exit in the tray menu ends it (a warning first when an export is
//      running). The host then writes app-window-wv2\exit-<pid>.txt: the app cancels the export, saves and ends. The
//      app's own Quit writes quit-<pid>.txt, so its WM_CLOSE ends the host instead of hiding it.
//   4. The host and everything it starts are one Windows job: when the host is gone, for any reason, all of it is.
//   5. One Launchpad per port: opening it again shows the window that is already there.
//   Before a window opens, the app's exit code says what went wrong: 2 the port is taken, 4 an error (app-window.log).
// Without a host (node app.mjs alone) the app draws its window with a browser in app mode, as before.
//
// C# 5 (the compiler that ships with Windows, launcher\build.ps1). WebView2's files: launcher\webview2-sdk.
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: AssemblyTitle("Launchpad")]
[assembly: AssemblyProduct("Launchpad")]
[assembly: AssemblyDescription("Launchpad")]
[assembly: AssemblyVersion("0.2.0.0")]
[assembly: AssemblyFileVersion("0.2.0.0")]

static class Program
{
    public static string Here;
    public static string Library;
    static string ResolveLibrary()
    {
        string env = Environment.GetEnvironmentVariable("LAUNCHPAD_DATA");
        if (!String.IsNullOrWhiteSpace(env)) return Path.GetFullPath(Path.Combine(Here, env));
        string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        if (String.IsNullOrWhiteSpace(local)) throw new DirectoryNotFoundException();
        return Path.Combine(local, "Launchpad");
    }
    public static string Sdk;

    public static void Say(string text, MessageBoxIcon icon)
    {
        MessageBox.Show(text, "Launchpad", MessageBoxButtons.OK, icon);
    }

    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr value);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();

    [STAThread]
    static int Main(string[] args)
    {
        // sharp at any display scaling: without this Windows draws the window at 100% and stretches it (blurry text)
        try { if (!SetProcessDpiAwarenessContext(new IntPtr(-4))) SetProcessDPIAware(); } catch (Exception) { try { SetProcessDPIAware(); } catch (Exception) { } }
        Here = Path.GetDirectoryName(Application.ExecutablePath);
        Sdk = Path.Combine(Here, "launcher", "webview2-sdk");
        AppDomain.CurrentDomain.AssemblyResolve += (s, e) =>
        {
            string f = Path.Combine(Sdk, new AssemblyName(e.Name).Name + ".dll");
            return File.Exists(f) ? Assembly.LoadFrom(f) : null;
        };
        return Run(args.Length > 0 && args[0] == "--exit");
    }

    [MethodImpl(MethodImplOptions.NoInlining)]
    static int Run(bool exit)
    {
        string app = Path.Combine(Here, "app.mjs");
        if (!File.Exists(app))
        {
            Say("Launchpad.exe has to stay in the Launchpad folder, next to app.mjs.\nTo start it from somewhere else, make a shortcut to it.", MessageBoxIcon.Warning);
            return 1;
        }
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        try { CoreWebView2Environment.SetLoaderDllFolderPath(Sdk); } catch (Exception) { }
        string version = null;
        try { version = CoreWebView2Environment.GetAvailableBrowserVersionString(); } catch (Exception) { }
        if (version == null)
        {
            Say("Launchpad draws its window with Microsoft Edge WebView2, which was not found on this PC.", MessageBoxIcon.Warning);
            return 3;
        }

        // one Launchpad: a second start shows the first one's window (or waits while that one is ending)
        string port = Environment.GetEnvironmentVariable("LAUNCHPAD_PORT"); if (string.IsNullOrEmpty(port)) port = "4477";
        if (exit)   // Launchpad.exe --exit: the same as Exit in the tray menu
        {
            EventWaitHandle ask; if (EventWaitHandle.TryOpenExisting("Local\\Launchpad.Exit." + port, out ask)) ask.Set();
            return 0;
        }
        bool mine; var only = new Mutex(true, "Local\\Launchpad.Host." + port, out mine);
        for (int i = 0; !mine; i++)
        {
            EventWaitHandle first;
            if (EventWaitHandle.TryOpenExisting("Local\\Launchpad.Show." + port, out first)) { first.Set(); return 0; }
            try { mine = only.WaitOne(500); } catch (AbandonedMutexException) { mine = true; }
            if (!mine && i > 40) { Say("Launchpad is still closing. Try again in a moment.", MessageBoxIcon.Information); return 1; }
        }
        try { Library = ResolveLibrary(); }
        catch (Exception) { Say("Launchpad cannot open your library. Check the folder permissions.", MessageBoxIcon.Warning); return 1; }
        Job.Join();
        var host = new Host(port);
        var start = new ProcessStartInfo("node", "\"" + app + "\"");
        start.WorkingDirectory = Here;
        start.EnvironmentVariables["LAUNCHPAD_DATA"] = Library;
        start.UseShellExecute = false;
        start.CreateNoWindow = true;
        start.RedirectStandardOutput = true;
        start.StandardOutputEncoding = Encoding.UTF8;
        start.EnvironmentVariables["LAUNCHPAD_HOST"] = Process.GetCurrentProcess().Id.ToString();
        Process node;
        try { node = Process.Start(start); }
        catch (Exception)
        {
            Say("Launchpad needs Node.js 20 or newer, and it was not found on this PC.", MessageBoxIcon.Warning);
            return 1;
        }
        // the app's output: only the @window line matters; everything else is read and dropped (a full pipe would stop the app)
        var reader = new Thread(() =>
        {
            string line;
            try
            {
                while ((line = node.StandardOutput.ReadLine()) != null)
                {
                    if (!line.StartsWith("@window ")) continue;
                    var m = Regex.Match(line, "\"url\"\\s*:\\s*\"([^\"]+)\"");
                    if (m.Success) { string url = m.Groups[1].Value; host.Post(() => host.OpenMain(url)); }
                }
            }
            catch (Exception) { }
            node.WaitForExit();
            int code = node.ExitCode;
            host.Post(() => host.AppEnded(code));
        });
        reader.IsBackground = true;
        reader.Start();
        Application.Run(host);
        host.Gone();
        GC.KeepAlive(only);
        return host.ExitCode;
    }
}

/** This process and all it starts from now on (the app, exports, WebView2) end together: Windows closes the job with the host. */
static class Job
{
    [StructLayout(LayoutKind.Sequential)] struct Limits
    {
        public long perProcess, perJob; public uint flags; public UIntPtr min, max; public uint active; public UIntPtr affinity; public uint priority, scheduling;
        public ulong r1, r2, r3, r4, r5, r6; public UIntPtr m1, m2, m3, m4;
    }
    [DllImport("kernel32", CharSet = CharSet.Unicode)] static extern IntPtr CreateJobObject(IntPtr sa, string name);
    [DllImport("kernel32")] static extern bool SetInformationJobObject(IntPtr job, int what, ref Limits l, int size);
    [DllImport("kernel32")] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    static IntPtr handle;   // never closed by hand: its end is this process's end
    public static void Join()
    {
        handle = CreateJobObject(IntPtr.Zero, null);
        var l = new Limits(); l.flags = 0x2000;   // kill on job close
        if (SetInformationJobObject(handle, 9, ref l, Marshal.SizeOf(typeof(Limits)))) AssignProcessToJobObject(handle, Process.GetCurrentProcess().Handle);
    }
}

/** The windows: the main window (closing it leaves Launchpad in the tray) and the pop-up windows its pages open (monitors). */
class Host : ApplicationContext
{
    public int ExitCode;
    Control sync = new Control();
    CoreWebView2Environment env;
    bool opened;

    readonly string port;
    volatile bool exiting;
    NotifyIcon tray;
    bool asking;
    readonly System.Collections.Generic.List<Form> hidden = new System.Collections.Generic.List<Form>();

    public Host(string port)
    {
        this.port = port;
        sync.CreateControl();
        var show = new EventWaitHandle(false, EventResetMode.AutoReset, "Local\\Launchpad.Show." + port);
        var ask = new EventWaitHandle(false, EventResetMode.AutoReset, "Local\\Launchpad.Exit." + port);
        // once this one is ending the events go, so opening Launchpad again waits for the end and then starts it
        var t = new Thread(() =>
        {
            while (!exiting) { int w = WaitHandle.WaitAny(new WaitHandle[] { show, ask }, 200); if (w == 0) Post(ShowAll); else if (w == 1) Post(AskExit); }
            show.Dispose(); ask.Dispose();
        });
        t.IsBackground = true; t.Start();
        foreach (string f in new[] { ExitFile, QuitFile }) try { File.Delete(f); } catch (Exception) { }
        // the app's own Quit: it reaches a window hidden in the tray too
        var quit = new System.Windows.Forms.Timer(); quit.Interval = 500;
        quit.Tick += (s, e) => { if (!exiting && File.Exists(QuitFile)) Leave(); };
        quit.Start();
    }

    string Signal(string what) { return Path.Combine(DataDir, what + "-" + Process.GetCurrentProcess().Id + ".txt"); }
    string ExitFile { get { return Signal("exit"); } }
    string QuitFile { get { return Signal("quit"); } }

    // ---------- the tray ----------
    void MakeTray()
    {
        if (tray != null) return;
        var menu = new ContextMenuStrip();
        var open = menu.Items.Add("Open Launchpad", null, (s, e) => ShowAll());
        open.Font = new Font(open.Font, FontStyle.Bold);
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("Exit Launchpad", null, (s, e) => AskExit());
        tray = new NotifyIcon();
        try { tray.Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch (Exception) { tray.Icon = SystemIcons.Application; }
        tray.Text = "Launchpad"; tray.ContextMenuStrip = menu; tray.Visible = true;
        tray.MouseClick += (s, e) => { if (e.Button == MouseButtons.Left) ShowAll(); };
        tray.BalloonTipClicked += (s, e) => ShowAll();
    }
    static void Mute(Form f, bool on) { try { var w = f.Tag as WebView2; if (w != null && w.CoreWebView2 != null) w.CoreWebView2.IsMuted = on; } catch (Exception) { } }
    void HideAll()
    {
        var all = new System.Collections.Generic.List<Form>(); foreach (Form x in Application.OpenForms) if (x.Visible && x.Tag is WebView2) all.Add(x);
        foreach (Form x in all) { Mute(x, true); x.Hide(); hidden.Add(x); }
        string told = Path.Combine(DataDir, "tray-told.txt");
        if (File.Exists(told)) return;
        try { File.WriteAllText(told, "1"); tray.ShowBalloonTip(6000, "Launchpad is still running", "It stays here in the tray. Right-click its icon and choose Exit to close it for good.", ToolTipIcon.Info); } catch (Exception) { }
    }
    void ShowAll()
    {
        if (exiting) return;
        foreach (Form x in hidden.ToArray()) if (!x.IsDisposed) { x.Show(); Mute(x, false); }
        hidden.Clear();
        foreach (Form x in Application.OpenForms) if (x.Name == "main") { if (x.WindowState == FormWindowState.Minimized) x.WindowState = FormWindowState.Normal; x.Activate(); }
    }

    // ---------- the end ----------
    /** The app's answer to /api/ping, or null when it does not answer. */
    string Ping()
    {
        try
        {
            var r = (System.Net.HttpWebRequest)System.Net.WebRequest.Create("http://127.0.0.1:" + port + "/api/ping"); r.Proxy = null; r.Timeout = 2500;
            using (var a = r.GetResponse()) using (var s = new StreamReader(a.GetResponseStream())) return s.ReadToEnd();
        }
        catch (Exception) { return null; }
    }
    /** Exit in the tray: warns when an export is running, then ends everything. */
    void AskExit()
    {
        if (asking || exiting) return;
        asking = true;
        var m = Regex.Match(Ping() ?? "", "\"exporting\"\\s*:\\s*(\\d+)");
        bool go = !m.Success || MessageBox.Show("An export is still running (" + m.Groups[1].Value + "% done).\n\nExiting now cancels it, and the unfinished video is removed. Exit anyway?", "Launchpad",
            MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2) == DialogResult.Yes;
        asking = false;
        if (go) Leave();
    }
    /** Ends for good: the windows go at once, the app saves and ends, then this process and whatever is left. */
    void Leave()
    {
        if (exiting) return;
        exiting = true;
        try { File.WriteAllText(ExitFile, "1"); } catch (Exception) { }
        foreach (Form x in Application.OpenForms) { if (x.Tag is WebView2) { try { ((WebView2)x.Tag).CoreWebView2.ExecuteScriptAsync("window.launchpadLeaving && window.launchpadLeaving()"); } catch (Exception) { } x.Hide(); } }
        if (tray != null) tray.Visible = false;
        var t = new Thread(() => { for (int i = 0; i < 60 && Ping() != null; i++) Thread.Sleep(250); Post(ExitThread); });
        t.IsBackground = true; t.Start();
    }
    public void Gone()
    {
        if (tray != null) { tray.Visible = false; tray.Dispose(); }
        foreach (string f in new[] { ExitFile, QuitFile }) try { File.Delete(f); } catch (Exception) { }
    }
    public void Post(Action a) { try { sync.BeginInvoke(a); } catch (Exception) { } }

    string DataDir { get { return Path.Combine(Program.Library, "app-window-wv2"); } }

    /** The app ended. Before a window opened, its code says why; after, a restart's old process ending is normal. */
    public void AppEnded(int code)
    {
        if (opened) return;
        ExitCode = code;
        if (code == 2) Program.Say("Another program is using the port Launchpad needs (4477), so it could not start.\nClose that program and open Launchpad again.", MessageBoxIcon.Warning);
        else if (code != 0) Program.Say("Launchpad stopped because of an error. Details are in:\n" + Path.Combine(Program.Library, "app-window.log"), MessageBoxIcon.Warning);
        ExitThread();
    }

    async System.Threading.Tasks.Task<CoreWebView2Environment> Env()
    {
        if (env != null) return env;
        Directory.CreateDirectory(DataDir);
        CarryOverStorage();
        var o = new CoreWebView2EnvironmentOptions("--autoplay-policy=no-user-gesture-required");   // sound without a click first: a monitor in its own window is a new page that never had one
        env = await CoreWebView2Environment.CreateAsync(null, DataDir, o);
        return env;
    }

    /** Once: the page's saved settings (panel sizes, zoom, layouts) come over from the browser-drawn window's profile. */
    void CarryOverStorage()
    {
        string from = Path.Combine(Program.Library, "app-window", "Default"), to = Path.Combine(DataDir, "EBWebView", "Default");
        if (!Directory.Exists(from) || Directory.Exists(to)) return;
        foreach (string d in new[] { "Local Storage", "IndexedDB" })
            try { if (Directory.Exists(Path.Combine(from, d))) Copy(Path.Combine(from, d), Path.Combine(to, d)); } catch (Exception) { }
    }
    static void Copy(string a, string b)
    {
        Directory.CreateDirectory(b);
        foreach (string f in Directory.GetFiles(a)) { if (Path.GetFileName(f) == "LOCK") continue; File.Copy(f, Path.Combine(b, Path.GetFileName(f)), true); }
        foreach (string d in Directory.GetDirectories(a)) Copy(d, Path.Combine(b, Path.GetFileName(d)));
    }

    public async void OpenMain(string url)
    {
        opened = true;
        var f = NewForm(true);
        string place = Path.Combine(DataDir, "window.txt");
        Place.Load(f, place);
        MakeTray();
        f.FormClosing += (s, e) =>
        {
            if (!hidden.Contains(f)) Place.Save(f, place);
            if (exiting) return;
            if (File.Exists(QuitFile)) { e.Cancel = true; Leave(); return; }
            if (e.CloseReason == CloseReason.TaskManagerClosing) { e.Cancel = true; Leave(); return; }   // End task: no question, but it still saves
            if (e.CloseReason == CloseReason.WindowsShutDown)
            {
                try { File.WriteAllText(ExitFile, "1"); } catch (Exception) { }
                for (int i = 0; i < 16 && Ping() != null; i++) Thread.Sleep(250);   // Windows waits about 5 s
                return;
            }
            e.Cancel = true; HideAll();
        };
        f.FormClosed += (s, e) => { if (!AnyMain()) ExitThread(); };
        f.Show();
        try
        {
            var web = (WebView2)f.Tag;
            await web.EnsureCoreWebView2Async(await Env());
            Wire(f, web);
            web.CoreWebView2.Navigate(url);
        }
        catch (Exception err)
        {
            Program.Say("Launchpad could not draw its window: " + err.Message, MessageBoxIcon.Warning);
            Leave();
        }
    }
    bool AnyMain() { foreach (Form x in Application.OpenForms) if (x.Name == "main" && !x.IsDisposed && x.Visible) return true; return false; }

    Form NewForm(bool isMain)
    {
        var f = new Form();
        f.Name = isMain ? "main" : "pop";
        f.Text = "Launchpad";
        try { f.Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch (Exception) { }
        f.ClientSize = Px(f, isMain ? 1560 : 980, isMain ? 960 : 620);
        f.StartPosition = FormStartPosition.WindowsDefaultLocation;
        f.BackColor = Color.FromArgb(18, 18, 22);
        var web = new WebView2();
        web.Dock = DockStyle.Fill;
        web.DefaultBackgroundColor = Color.FromArgb(18, 18, 22);
        f.Controls.Add(web);
        f.Tag = web;
        return f;
    }

    /** CSS pixels -> this screen's pixels (125%, 150% scaling). */
    static Size Px(Form f, int w, int h)
    {
        float k = 1f; try { using (var g = f.CreateGraphics()) k = g.DpiX / 96f; } catch (Exception) { }
        return new Size((int)Math.Round(w * k), (int)Math.Round(h * k));
    }

    /** What every window does: its title is the page's, window.close() closes it, full screen fills the screen, pop-ups get windows of their own. */
    void Wire(Form f, WebView2 web)
    {
        var core = web.CoreWebView2;
        core.Settings.IsStatusBarEnabled = false;
        core.DocumentTitleChanged += (s, e) => { f.Text = string.IsNullOrEmpty(core.DocumentTitle) ? "Launchpad" : core.DocumentTitle; };
        core.WindowCloseRequested += (s, e) => f.Close();
        FormBorderStyle border = f.FormBorderStyle; FormWindowState state = f.WindowState;
        core.ContainsFullScreenElementChanged += (s, e) =>
        {
            if (core.ContainsFullScreenElement) { border = f.FormBorderStyle; state = f.WindowState; f.FormBorderStyle = FormBorderStyle.None; f.WindowState = FormWindowState.Normal; f.WindowState = FormWindowState.Maximized; }
            else { f.FormBorderStyle = border; f.WindowState = state; }
        };
        core.NewWindowRequested += async (s, e) =>
        {
            var deferral = e.GetDeferral();
            try
            {
                var p = NewForm(false);
                var wf = e.WindowFeatures;
                if (wf.HasSize) p.ClientSize = Px(p, (int)wf.Width, (int)wf.Height);   // the page's sizes are CSS pixels
                if (wf.HasPosition) { p.StartPosition = FormStartPosition.Manual; p.Location = new Point((int)wf.Left, (int)wf.Top); }
                p.Show();
                var pw = (WebView2)p.Tag;
                await pw.EnsureCoreWebView2Async(await Env());
                Wire(p, pw);
                e.NewWindow = pw.CoreWebView2;
                e.Handled = true;
            }
            catch (Exception) { }
            finally { deferral.Complete(); }
        };
    }
}

/** The main window's place and size, kept between runs (and left to Windows if that screen is gone). */
static class Place
{
    public static void Load(Form f, string file)
    {
        try
        {
            var v = File.ReadAllText(file).Split(',');
            var r = new Rectangle(int.Parse(v[0]), int.Parse(v[1]), int.Parse(v[2]), int.Parse(v[3]));
            bool seen = false; foreach (Screen sc in Screen.AllScreens) if (sc.WorkingArea.IntersectsWith(r)) seen = true;
            if (!seen) return;
            f.StartPosition = FormStartPosition.Manual; f.Bounds = r;
            if (v.Length > 4 && v[4] == "max") f.WindowState = FormWindowState.Maximized;
        }
        catch (Exception) { }
    }
    public static void Save(Form f, string file)
    {
        try
        {
            var r = f.WindowState == FormWindowState.Normal ? f.Bounds : f.RestoreBounds;
            File.WriteAllText(file, r.X + "," + r.Y + "," + r.Width + "," + r.Height + (f.WindowState == FormWindowState.Maximized ? ",max" : ""));
        }
        catch (Exception) { }
    }
}
