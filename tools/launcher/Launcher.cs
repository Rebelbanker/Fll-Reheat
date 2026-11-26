using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("Strike Fighters 2 Modern")]
[assembly: AssemblyProduct("Strike Fighters 2 Modern")]
[assembly: AssemblyDescription("One-click launcher for Strike Fighters 2 Modern")]
[assembly: AssemblyVersion("1.0.0.0")]
[assembly: AssemblyFileVersion("1.0.0.0")]

namespace SF2ModernLauncher
{
    internal static class NativeMethods
    {
        public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

        [DllImport("user32.dll")]
        public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

        [DllImport("user32.dll")]
        public static extern int GetWindowTextLength(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern bool IsWindowVisible(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern bool IsIconic(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

        [DllImport("user32.dll")]
        public static extern bool SetForegroundWindow(IntPtr hWnd);

        public const int SW_RESTORE = 9;
    }

    internal sealed class StaticGameServer : IDisposable
    {
        private const int PreferredPort = 41731;
        private const int MaxHeaderBytes = 16384;
        private const int ReceiveTimeoutMs = 10000;
        private const int CopyBufferSize = 65536;

        private readonly string _distDirFull;
        private readonly string _distDirPrefix;
        private readonly string _worldDirFull;
        private readonly string _worldDirPrefix;
        private readonly string _singleHtmlPath;
        private readonly bool _singleFileMode;

        private TcpListener _listener;
        private Thread _acceptThread;
        private volatile bool _running;

        public int Port { get; private set; }

        public StaticGameServer(string distDir, string worldDir, string singleHtmlPath, bool singleFileMode)
        {
            _distDirFull = Path.GetFullPath(distDir);
            _distDirPrefix = EnsureTrailingSeparator(_distDirFull);
            _worldDirFull = Path.GetFullPath(worldDir);
            _worldDirPrefix = EnsureTrailingSeparator(_worldDirFull);
            _singleHtmlPath = Path.GetFullPath(singleHtmlPath);
            _singleFileMode = singleFileMode;
        }

        public void Start()
        {
            try
            {
                _listener = new TcpListener(IPAddress.Loopback, PreferredPort);
                _listener.Start();
            }
            catch (SocketException)
            {
                _listener = new TcpListener(IPAddress.Loopback, 0);
                _listener.Start();
            }

            Port = ((IPEndPoint)_listener.LocalEndpoint).Port;
            _running = true;

            _acceptThread = new Thread(AcceptLoop);
            _acceptThread.IsBackground = true;
            _acceptThread.Name = "SF2ServerAccept";
            _acceptThread.Start();
        }

        private void AcceptLoop()
        {
            while (_running)
            {
                try
                {
                    TcpClient client = _listener.AcceptTcpClient();
                    ThreadPool.QueueUserWorkItem(HandleClientCallback, client);
                }
                catch (SocketException)
                {
                    if (!_running) break;
                }
                catch (ObjectDisposedException)
                {
                    break;
                }
                catch
                {
                    if (!_running) break;
                }
            }
        }

        private void HandleClientCallback(object state)
        {
            TcpClient client = (TcpClient)state;
            try
            {
                client.ReceiveTimeout = ReceiveTimeoutMs;
                client.SendTimeout = 30000;
                client.NoDelay = true;

                using (client)
                using (NetworkStream stream = client.GetStream())
                {
                    ServeConnection(stream);
                }
            }
            catch
            {
                // Ignore closed/aborted client sockets.
            }
        }

        private void ServeConnection(NetworkStream stream)
        {
            byte[] readBuf = new byte[4096];
            int buffered = 0;
            byte[] headerBuf = new byte[MaxHeaderBytes];

            while (_running)
            {
                int headerEnd = FindHeaderEnd(headerBuf, buffered);
                while (headerEnd < 0)
                {
                    if (buffered >= MaxHeaderBytes)
                    {
                        SendSimpleResponse(stream, 431, "Request Header Fields Too Large", false);
                        return;
                    }
                    int read = stream.Read(readBuf, 0, Math.Min(readBuf.Length, MaxHeaderBytes - buffered));
                    if (read <= 0) return;
                    Buffer.BlockCopy(readBuf, 0, headerBuf, buffered, read);
                    buffered += read;
                    headerEnd = FindHeaderEnd(headerBuf, buffered);
                }

                string headerText = Encoding.ASCII.GetString(headerBuf, 0, headerEnd);
                int leftover = buffered - headerEnd;
                if (leftover > 0)
                {
                    Buffer.BlockCopy(headerBuf, headerEnd, headerBuf, 0, leftover);
                }
                buffered = leftover;

                string[] lines = headerText.Split(new string[] { "\r\n" }, StringSplitOptions.None);
                if (lines.Length == 0 || string.IsNullOrEmpty(lines[0]))
                {
                    SendSimpleResponse(stream, 400, "Bad Request", false);
                    return;
                }

                string[] reqParts = lines[0].Split(' ');
                if (reqParts.Length < 3)
                {
                    SendSimpleResponse(stream, 400, "Bad Request", false);
                    return;
                }

                string method = reqParts[0].ToUpperInvariant();
                string rawTarget = reqParts[1];
                string version = reqParts[2].ToUpperInvariant();

                bool keepAlive = (version == "HTTP/1.1");
                for (int i = 1; i < lines.Length; i++)
                {
                    string line = lines[i];
                    if (line.Length == 0) break;
                    int colon = line.IndexOf(':');
                    if (colon <= 0) continue;
                    string hName = line.Substring(0, colon).Trim();
                    string hVal = line.Substring(colon + 1).Trim();
                    if (string.Equals(hName, "Connection", StringComparison.OrdinalIgnoreCase))
                    {
                        if (hVal.IndexOf("close", StringComparison.OrdinalIgnoreCase) >= 0)
                        {
                            keepAlive = false;
                        }
                        else if (hVal.IndexOf("keep-alive", StringComparison.OrdinalIgnoreCase) >= 0)
                        {
                            keepAlive = true;
                        }
                    }
                }

                if (method != "GET" && method != "HEAD")
                {
                    SendSimpleResponse(stream, 405, "Method Not Allowed", keepAlive);
                    if (!keepAlive) return;
                    continue;
                }

                bool headOnly = (method == "HEAD");
                HandleRequest(stream, rawTarget, headOnly, keepAlive);

                if (!keepAlive) return;
            }
        }

        private void HandleRequest(NetworkStream stream, string rawTarget, bool headOnly, bool keepAlive)
        {
            int qIndex = rawTarget.IndexOf('?');
            string rawPath = qIndex >= 0 ? rawTarget.Substring(0, qIndex) : rawTarget;

            string decodedPath;
            try
            {
                decodedPath = Uri.UnescapeDataString(rawPath);
            }
            catch
            {
                SendSimpleResponse(stream, 400, "Bad Request", keepAlive);
                return;
            }

            decodedPath = decodedPath.Replace('\\', '/');
            if (!decodedPath.StartsWith("/"))
            {
                SendSimpleResponse(stream, 400, "Bad Request", keepAlive);
                return;
            }

            if (decodedPath == "/" || string.Equals(decodedPath, "/index.html", StringComparison.OrdinalIgnoreCase))
            {
                string indexPath = _singleFileMode
                    ? _singleHtmlPath
                    : Path.Combine(_distDirFull, "index.html");
                ServeFile(stream, indexPath, headOnly, keepAlive);
                return;
            }

            if (decodedPath.StartsWith("/world/", StringComparison.OrdinalIgnoreCase))
            {
                if (!Directory.Exists(_worldDirFull))
                {
                    SendSimpleResponse(stream, 404, "Not Found", keepAlive);
                    return;
                }

                string rel = decodedPath.Substring("/world/".Length).TrimStart('/');
                if (rel.Length == 0)
                {
                    SendSimpleResponse(stream, 404, "Not Found", keepAlive);
                    return;
                }

                string candidate;
                try
                {
                    candidate = Path.GetFullPath(Path.Combine(_worldDirFull, rel.Replace('/', Path.DirectorySeparatorChar)));
                }
                catch
                {
                    SendSimpleResponse(stream, 400, "Bad Request", keepAlive);
                    return;
                }

                if (!candidate.StartsWith(_worldDirPrefix, StringComparison.OrdinalIgnoreCase))
                {
                    SendSimpleResponse(stream, 403, "Forbidden", keepAlive);
                    return;
                }

                ServeFile(stream, candidate, headOnly, keepAlive);
                return;
            }

            if (_singleFileMode)
            {
                SendSimpleResponse(stream, 404, "Not Found", keepAlive);
                return;
            }

            string distRel = decodedPath.TrimStart('/');
            if (distRel.Length == 0)
            {
                SendSimpleResponse(stream, 404, "Not Found", keepAlive);
                return;
            }

            string distCandidate;
            try
            {
                distCandidate = Path.GetFullPath(Path.Combine(_distDirFull, distRel.Replace('/', Path.DirectorySeparatorChar)));
            }
            catch
            {
                SendSimpleResponse(stream, 400, "Bad Request", keepAlive);
                return;
            }

            if (!distCandidate.StartsWith(_distDirPrefix, StringComparison.OrdinalIgnoreCase))
            {
                SendSimpleResponse(stream, 403, "Forbidden", keepAlive);
                return;
            }

            ServeFile(stream, distCandidate, headOnly, keepAlive);
        }

        private void ServeFile(NetworkStream stream, string filePath, bool headOnly, bool keepAlive)
        {
            if (!File.Exists(filePath))
            {
                SendSimpleResponse(stream, 404, "Not Found", keepAlive);
                return;
            }

            FileInfo info = new FileInfo(filePath);
            string mime = GetMimeType(Path.GetExtension(filePath));
            string connHeader = keepAlive ? "keep-alive" : "close";

            StringBuilder headers = new StringBuilder();
            headers.Append("HTTP/1.1 200 OK\r\n");
            headers.Append("Content-Type: ").Append(mime).Append("\r\n");
            headers.Append("Content-Length: ").Append(info.Length).Append("\r\n");
            headers.Append("Cache-Control: no-cache\r\n");
            headers.Append("Connection: ").Append(connHeader).Append("\r\n\r\n");

            byte[] headerBytes = Encoding.ASCII.GetBytes(headers.ToString());
            stream.Write(headerBytes, 0, headerBytes.Length);

            if (!headOnly && info.Length > 0)
            {
                using (FileStream fs = new FileStream(filePath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
                {
                    byte[] buf = new byte[CopyBufferSize];
                    int n;
                    while ((n = fs.Read(buf, 0, buf.Length)) > 0)
                    {
                        stream.Write(buf, 0, n);
                    }
                }
            }
            stream.Flush();
        }

        private static void SendSimpleResponse(NetworkStream stream, int code, string reason, bool keepAlive)
        {
            string bodyText = code + " " + reason + "\n";
            byte[] bodyBytes = Encoding.UTF8.GetBytes(bodyText);
            string connHeader = keepAlive ? "keep-alive" : "close";

            StringBuilder sb = new StringBuilder();
            sb.Append("HTTP/1.1 ").Append(code).Append(" ").Append(reason).Append("\r\n");
            sb.Append("Content-Type: text/plain; charset=utf-8\r\n");
            sb.Append("Content-Length: ").Append(bodyBytes.Length).Append("\r\n");
            sb.Append("Cache-Control: no-cache\r\n");
            sb.Append("Connection: ").Append(connHeader).Append("\r\n\r\n");

            byte[] headerBytes = Encoding.ASCII.GetBytes(sb.ToString());
            stream.Write(headerBytes, 0, headerBytes.Length);
            stream.Write(bodyBytes, 0, bodyBytes.Length);
            stream.Flush();
        }

        private static int FindHeaderEnd(byte[] buf, int length)
        {
            for (int i = 3; i < length; i++)
            {
                if (buf[i - 3] == '\r' && buf[i - 2] == '\n' && buf[i - 1] == '\r' && buf[i] == '\n')
                {
                    return i + 1;
                }
            }
            return -1;
        }

        private static string EnsureTrailingSeparator(string path)
        {
            if (string.IsNullOrEmpty(path)) return path;
            char last = path[path.Length - 1];
            if (last == Path.DirectorySeparatorChar || last == Path.AltDirectorySeparatorChar)
            {
                return path;
            }
            return path + Path.DirectorySeparatorChar;
        }

        private static string GetMimeType(string ext)
        {
            if (string.IsNullOrEmpty(ext)) return "application/octet-stream";
            switch (ext.ToLowerInvariant())
            {
                case ".html":
                case ".htm":
                    return "text/html; charset=utf-8";
                case ".js":
                case ".mjs":
                    return "text/javascript; charset=utf-8";
                case ".css":
                    return "text/css; charset=utf-8";
                case ".json":
                    return "application/json; charset=utf-8";
                case ".glb":
                    return "model/gltf-binary";
                case ".jpg":
                case ".jpeg":
                    return "image/jpeg";
                case ".png":
                    return "image/png";
                case ".webp":
                    return "image/webp";
                case ".svg":
                    return "image/svg+xml";
                case ".ico":
                    return "image/x-icon";
                case ".wasm":
                    return "application/wasm";
                case ".f32":
                case ".bin":
                default:
                    return "application/octet-stream";
            }
        }

        public void Dispose()
        {
            _running = false;
            if (_listener != null)
            {
                try { _listener.Stop(); } catch { }
            }
        }
    }

    internal static class Program
    {
        private const string MutexName = "Local\\SF2ModernLauncher_Running";

        [STAThread]
        private static int Main(string[] args)
        {
            bool serveOnly = false;
            List<string> queryParts = new List<string>();

            if (args != null)
            {
                for (int i = 0; i < args.Length; i++)
                {
                    string arg = args[i];
                    if (string.Equals(arg, "--serve-only", StringComparison.OrdinalIgnoreCase))
                    {
                        serveOnly = true;
                    }
                    else if (!string.IsNullOrEmpty(arg))
                    {
                        queryParts.Add(arg);
                    }
                }
            }

            Mutex singleInstanceMutex = null;
            if (!serveOnly)
            {
                bool createdNew;
                singleInstanceMutex = new Mutex(true, MutexName, out createdNew);
                if (!createdNew)
                {
                    FocusExistingGameWindow();
                    singleInstanceMutex.Dispose();
                    return 0;
                }
            }

            try
            {
                string baseDir = AppDomain.CurrentDomain.BaseDirectory;
                string distDir = Path.Combine(baseDir, "dist");
                string distIndex = Path.Combine(distDir, "index.html");
                string singleHtml = Path.Combine(baseDir, "Play-SF2-Modern.html");
                string worldDir = Path.Combine(baseDir, "world");

                bool hasDist = File.Exists(distIndex);
                bool hasSingle = File.Exists(singleHtml);

                if (!hasDist && !hasSingle)
                {
                    MessageBox.Show(
                        "Could not find the game files next to Play-SF2-Modern.exe.\n\n" +
                        "Expected either:\n" +
                        "  - dist\\index.html\n" +
                        "  - Play-SF2-Modern.html\n\n" +
                        "Run `npm run build` or `npm run play` first, or keep Play-SF2-Modern.exe in the game folder.",
                        "Strike Fighters 2 Modern",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Error
                    );
                    return 1;
                }

                bool singleFileMode = false;
                if (!hasDist)
                {
                    singleFileMode = true;
                }
                else if (hasSingle)
                {
                    DateTime distTime = File.GetLastWriteTimeUtc(distIndex);
                    DateTime singleTime = File.GetLastWriteTimeUtc(singleHtml);
                    if (distTime < singleTime.AddSeconds(-5))
                    {
                        singleFileMode = true;
                    }
                }

                using (StaticGameServer server = new StaticGameServer(distDir, worldDir, singleHtml, singleFileMode))
                {
                    server.Start();

                    string query = NormalizeQuery(queryParts);
                    string launchUrl = "http://127.0.0.1:" + server.Port + "/" + query;

                    if (serveOnly)
                    {
                        Console.WriteLine("READY " + launchUrl);
                        Console.Out.Flush();
                        Thread.Sleep(Timeout.Infinite);
                        return 0;
                    }

                    string browserPath = FindChromiumBrowser();
                    if (!string.IsNullOrEmpty(browserPath))
                    {
                        string profileDir = Path.Combine(
                            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                            "SF2Modern",
                            "BrowserProfile"
                        );
                        Directory.CreateDirectory(profileDir);

                        ProcessStartInfo psi = new ProcessStartInfo();
                        psi.FileName = browserPath;
                        psi.Arguments = string.Format(
                            "--app=\"{0}\" --user-data-dir=\"{1}\" --start-maximized --no-first-run --no-default-browser-check --disable-features=msEdgeFRE",
                            launchUrl,
                            profileDir
                        );
                        psi.UseShellExecute = false;

                        using (Process proc = Process.Start(psi))
                        {
                            if (proc != null)
                            {
                                proc.WaitForExit();
                            }
                        }
                    }
                    else
                    {
                        Process.Start(new ProcessStartInfo(launchUrl) { UseShellExecute = true });
                        RunFallbackControlForm(launchUrl);
                    }
                }

                return 0;
            }
            catch (Exception ex)
            {
                if (serveOnly)
                {
                    Console.Error.WriteLine("ERROR: " + ex.Message);
                    Console.Error.Flush();
                }
                else
                {
                    MessageBox.Show(
                        "Failed to start Strike Fighters 2 Modern:\n\n" + ex.Message,
                        "Strike Fighters 2 Modern",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Error
                    );
                }
                return 1;
            }
            finally
            {
                if (singleInstanceMutex != null)
                {
                    GC.KeepAlive(singleInstanceMutex);
                    try { singleInstanceMutex.ReleaseMutex(); } catch { }
                    singleInstanceMutex.Dispose();
                }
            }
        }

        private static string NormalizeQuery(List<string> queryParts)
        {
            if (queryParts.Count == 0) return string.Empty;
            string combined = string.Join("&", queryParts.ToArray()).Trim();
            if (combined.Length == 0) return string.Empty;
            if (combined.StartsWith("?")) return combined;
            return "?" + combined;
        }

        private static void FocusExistingGameWindow()
        {
            NativeMethods.EnumWindows(delegate(IntPtr hWnd, IntPtr lParam)
            {
                if (!NativeMethods.IsWindowVisible(hWnd)) return true;
                int len = NativeMethods.GetWindowTextLength(hWnd);
                if (len <= 0) return true;

                StringBuilder sb = new StringBuilder(len + 1);
                NativeMethods.GetWindowText(hWnd, sb, sb.Capacity);
                string title = sb.ToString();
                if (title.IndexOf("Strike Fighters 2 Modern", StringComparison.OrdinalIgnoreCase) >= 0)
                {
                    if (NativeMethods.IsIconic(hWnd))
                    {
                        NativeMethods.ShowWindow(hWnd, NativeMethods.SW_RESTORE);
                    }
                    NativeMethods.SetForegroundWindow(hWnd);
                    return false;
                }
                return true;
            }, IntPtr.Zero);
        }

        private static string FindChromiumBrowser()
        {
            string pf86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
            string pf = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
            string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);

            string[] candidates = new string[]
            {
                Path.Combine(pf86, "Microsoft\\Edge\\Application\\msedge.exe"),
                Path.Combine(pf, "Microsoft\\Edge\\Application\\msedge.exe"),
                Path.Combine(local, "Microsoft\\Edge\\Application\\msedge.exe"),
                Path.Combine(pf, "Google\\Chrome\\Application\\chrome.exe"),
                Path.Combine(pf86, "Google\\Chrome\\Application\\chrome.exe"),
                Path.Combine(local, "Google\\Chrome\\Application\\chrome.exe"),
                Path.Combine(pf, "BraveSoftware\\Brave-Browser\\Application\\brave.exe"),
                Path.Combine(local, "BraveSoftware\\Brave-Browser\\Application\\brave.exe")
            };

            for (int i = 0; i < candidates.Length; i++)
            {
                if (!string.IsNullOrEmpty(candidates[i]) && File.Exists(candidates[i]))
                {
                    return candidates[i];
                }
            }
            return null;
        }

        private static void RunFallbackControlForm(string url)
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            Form form = new Form();
            form.Text = "Strike Fighters 2 Modern — Server Running";
            form.ClientSize = new Size(420, 140);
            form.FormBorderStyle = FormBorderStyle.FixedDialog;
            form.MaximizeBox = false;
            form.StartPosition = FormStartPosition.CenterScreen;

            Label label = new Label();
            label.Text = "Local game server is running at:\n" + url + "\n\nKeep this window open while playing.";
            label.Location = new Point(16, 16);
            label.Size = new Size(388, 64);

            Button openBtn = new Button();
            openBtn.Text = "Open Game";
            openBtn.Location = new Point(16, 92);
            openBtn.Size = new Size(120, 32);
            openBtn.Click += delegate
            {
                Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
            };

            Button stopBtn = new Button();
            stopBtn.Text = "Stop Server && Exit";
            stopBtn.Location = new Point(254, 92);
            stopBtn.Size = new Size(150, 32);
            stopBtn.Click += delegate
            {
                form.Close();
            };

            form.Controls.Add(label);
            form.Controls.Add(openBtn);
            form.Controls.Add(stopBtn);

            Application.Run(form);
        }
    }
}
