using System;
using System.IO;
using System.Diagnostics;
using System.Threading;
using System.Windows.Forms;
using System.Drawing;
using System.Reflection;
using System.Runtime.InteropServices;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: AssemblyTitle("Yingluo Agent Desktop")]
[assembly: AssemblyCompany("qianyuyingluo")]
[assembly: AssemblyVersion("1.3.0.0")]

class Desktop : Form {
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    const string url = "http://127.0.0.1:5181/";
    readonly string key = Guid.NewGuid().ToString("N");
    readonly string data = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Yingluo Agent Desktop");
    readonly WebView2 view = new WebView2 { Dock = DockStyle.Fill };
    Process child;
    bool closing;

    Desktop() {
        Text = "Yingluo Agent";
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        StartPosition = FormStartPosition.CenterScreen;
        MinimumSize = new Size(480,420);
        var area = Screen.PrimaryScreen.WorkingArea;
        Size = new Size(Math.Min(1380,area.Width),Math.Min(900,area.Height));
        Controls.Add(view);
    }

    protected override async void OnShown(EventArgs e) {
        base.OnShown(e);
        try {
            var root = AppDomain.CurrentDomain.BaseDirectory;
            var start = new ProcessStartInfo(Path.Combine(root,"node.exe"),"server/start.mjs --installed");
            start.WorkingDirectory = root;
            start.UseShellExecute = false;
            start.RedirectStandardOutput = start.RedirectStandardInput = true;
            start.CreateNoWindow = true;
            start.EnvironmentVariables.Remove("NODE_OPTIONS");
            start.EnvironmentVariables["YINGLUO_PORT"] = "5181";
            start.EnvironmentVariables["YINGLUO_DESKTOP_SECRET"] = key;
            start.EnvironmentVariables["YINGLUO_DATA_DIR"] = Path.Combine(data,"data");
            child = Process.Start(start);
            var line = await child.StandardOutput.ReadLineAsync();
            if (closing) return;
            if (line == null || !line.Contains(url) || child.HasExited)
                throw new Exception("本地服务启动失败，请检查端口 5181 是否被占用。");
            var env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(data,"WebView"));
            if (closing) return;
            await view.EnsureCoreWebView2Async(env);
            if (closing) return;
            var core = view.CoreWebView2;
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.IsWebMessageEnabled = false;
            core.Settings.AreHostObjectsAllowed = false;
            core.AddWebResourceRequestedFilter(url+"*",CoreWebView2WebResourceContext.All);
            core.WebResourceRequested += (s,a) => {
                if (a.Request.Uri.StartsWith(url,StringComparison.Ordinal))
                    a.Request.Headers.SetHeader("X-Yingluo-Desktop",key);
            };
            core.NavigationStarting += (s,a) => { if (a.Uri != url) a.Cancel = true; };
            core.NewWindowRequested += (s,a) => {
                a.Handled = true;
                Uri link;
                if (a.IsUserInitiated && Uri.TryCreate(a.Uri,UriKind.Absolute,out link) &&
                    (link.Scheme == "https" || link.Scheme == "http") && !link.IsLoopback &&
                    MessageBox.Show(this,"用系统浏览器打开外部链接？\n"+link.AbsoluteUri,"Yingluo Agent",MessageBoxButtons.YesNo)==DialogResult.Yes)
                    Process.Start(new ProcessStartInfo(link.AbsoluteUri){ UseShellExecute=true });
            };
            core.DownloadStarting += (s,a) => { a.Cancel = true; };
            core.Navigate(url);
        } catch(Exception err) {
            if (!closing) {
                MessageBox.Show(this,err.Message,"Yingluo Agent 启动失败",MessageBoxButtons.OK,MessageBoxIcon.Error);
                Close();
            }
        }
    }

    protected override void OnFormClosed(FormClosedEventArgs e) {
        closing = true;
        view.Dispose();
        if (child != null) {
            if (!child.HasExited) {
                child.StandardInput.Close();
                child.WaitForExit(3000);
            }
            child.Dispose();
        }
        base.OnFormClosed(e);
    }

    [STAThread]
    static void Main() {
        SetProcessDPIAware();
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        bool first;
        using (var signal = new EventWaitHandle(false,EventResetMode.AutoReset,@"Local\YingluoDesktop.Show",out first)) {
            if (!first) { signal.Set(); return; }
            using(var app = new Desktop())
            using(var timer = new System.Windows.Forms.Timer { Interval=300 }) {
                timer.Tick += delegate {
                    if (signal.WaitOne(0)) {
                        if (app.WindowState==FormWindowState.Minimized) app.WindowState=FormWindowState.Normal;
                        app.Activate();
                    }
                    if (!app.closing && app.view.CoreWebView2 != null && app.child != null && app.child.HasExited) {
                        timer.Stop();
                        MessageBox.Show(app,"本地服务已停止，请重新打开应用。","Yingluo Agent");
                        app.Close();
                    }
                };
                timer.Start();
                Application.Run(app);
            }
        }
    }
}
