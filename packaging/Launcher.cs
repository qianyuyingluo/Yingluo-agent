using System;
using System.IO;
using System.Diagnostics;
using System.Threading;
using System.Windows.Forms;
using System.Drawing;
using System.Net;
using System.Reflection;

[assembly: AssemblyTitle("Yingluo Agent")]
[assembly: AssemblyCompany("qianyuyingluo")]
[assembly: AssemblyVersion("1.2.1.0")]

class Launcher {
    const string StopName = @"Local\YingluoAgent.Exit";
    static string url;
    static Process child;
    static void Open() {
        if (Environment.GetEnvironmentVariable("YINGLUO_NO_OPEN") != "1")
            Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
    }
    static bool Ready() {
        try {
            var req = (HttpWebRequest)WebRequest.Create(url);
            req.Proxy = null;
            req.AllowAutoRedirect = false;
            req.Timeout = 700;
            using (var res = req.GetResponse())
            using (var reader = new StreamReader(res.GetResponseStream()))
                return res.Headers["X-Yingluo-Edition"] == "installed" && reader.ReadToEnd().Contains("Yingluo Agent");
        } catch { return false; }
    }
    [STAThread]
    static int Main(string[] args) {
        if (Array.IndexOf(args,"--exit") >= 0) {
            try {
                using (var ev = EventWaitHandle.OpenExisting(StopName)) ev.Set();
            } catch (WaitHandleCannotBeOpenedException) {}
            return 0;
        }
        int port;
        if (!int.TryParse(Environment.GetEnvironmentVariable("YINGLUO_PORT"),out port) || port<1 || port>65535) port = 5180;
        url = "http://127.0.0.1:" + port + "/";
        bool owner;
        using (var stop = new EventWaitHandle(false,EventResetMode.ManualReset,StopName,out owner)) {
            if (!owner) {
                for (int i=0; i<50; i++) {
                    if (Ready()) { Open(); return 0; }
                    Thread.Sleep(200);
                }
                MessageBox.Show("已有实例未就绪，请从托盘退出旧版本后重试。", "Yingluo Agent");
                return 1;
            }
            try {
                if (Ready()) { Open(); return 0; }
                var root = AppDomain.CurrentDomain.BaseDirectory;
                var start = new ProcessStartInfo(Path.Combine(root,"node.exe"), "server/start.mjs --installed");
                start.WorkingDirectory = root;
                start.UseShellExecute = false;
                start.CreateNoWindow = true;
                start.EnvironmentVariables.Remove("NODE_OPTIONS");
                start.EnvironmentVariables["YINGLUO_PORT"] = port.ToString();
                child = Process.Start(start);
                bool ready = false;
                for (int i=0; i<100 && !child.HasExited && !stop.WaitOne(100); i++) {
                    if (Ready()) { ready = true; break; }
                }
                if (stop.WaitOne(0)) return 0;
                if (!ready || child.HasExited) throw new Exception("本地服务无法启动，请检查端口 " + port + " 是否已被占用。");
                Application.EnableVisualStyles();
                using (var tray = new NotifyIcon())
                using (var menu = new ContextMenuStrip())
                using (var timer = new System.Windows.Forms.Timer()) {
                    tray.Text = "Yingluo Agent";
                    tray.Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
                    menu.Items.Add("打开 Yingluo Agent",null,delegate { Open(); });
                    menu.Items.Add("退出",null,delegate { Application.Exit(); });
                    tray.ContextMenuStrip = menu;
                    tray.DoubleClick += delegate { Open(); };
                    tray.Visible = true;
                    timer.Interval = 300;
                    timer.Tick += delegate { if (stop.WaitOne(0) || child.HasExited) Application.Exit(); };
                    timer.Start();
                    Open();
                    Application.Run();
                    tray.Visible = false;
                }
                return 0;
            } catch(Exception ex) {
                MessageBox.Show(ex.Message,"Yingluo Agent",MessageBoxButtons.OK,MessageBoxIcon.Error);
                return 1;
            } finally {
                if (child != null) {
                    if (!child.HasExited) { child.Kill(); child.WaitForExit(3000); }
                    child.Dispose();
                }
            }
        }
    }
}
