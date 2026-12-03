// Marquis Download Engine entry point.
//   (browser)  <launcher> chrome-extension://<id>/      Chromium host call   -> relay (see Host)
//              <launcher> <manifest.json> <extension id> Firefox host call    -> relay
//   serve                         the engine daemon: owns jobs and the native scheduler; runs with or without a browser
//   install [--chrome-id ID]... [--firefox] [--root DIR] [--autostart]   register the host for each browser (current user)
//   uninstall                     remove every registration (downloaded files stay)
//   status                        what is registered and whether the daemon runs
//   get <url> --dir DIR [--profile balanced|max|low] [--connections N] [--limit KBps] [--sha256 HEX] [--name NAME]
//       [--state FILE] [--pause-after BYTES]       one download in this process (tests and benchmarks); prints JSON
//   resume --state FILE --id ID --dir DIR          continue a download paused by get --pause-after
// The browser starts the launcher as a short-lived relay: it checks the caller, makes sure the daemon runs, and copies
// Native Messaging frames (4-byte little-endian length + UTF-8 JSON) both ways over a named pipe only this Windows user
// can open. Requests and replies: see native/README.md.
using System.Diagnostics;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json.Nodes;
using Marquis.Engine;

static class Program
{
    const string HostName = "com.marquis.download_engine";
    const string FirefoxId = "@marquis-of-meowan";
    static readonly string AppDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Marquis", "DownloadEngine");
    static readonly string ConfigFile = Path.Combine(AppDir, "config.json");
    static readonly string StateFile = Path.Combine(AppDir, "jobs.json");
    static string PipeName => "marquis-download-engine-" + new string(Environment.UserName.Where(char.IsAsciiLetterOrDigit).ToArray());

    static async Task<int> Main(string[] args)
    {
        try
        {
            if (args.Length > 0 && (args[0].StartsWith("chrome-extension://") || args[0].EndsWith(".json", StringComparison.OrdinalIgnoreCase))) return await Host(args);
            return args.FirstOrDefault() switch
            {
                "serve" => await Serve(),
                "install" => Install(args),
                "uninstall" => Uninstall(),
                "status" => Status(),
                "get" => await Get(args),
                "resume" => await Get(args),
                _ => Usage(),
            };
        }
        catch (Exception e) { Console.Error.WriteLine(e.Message); return 1; }
    }
    static int Usage() { Console.Error.WriteLine("Usage: serve | install [--chrome-id ID]... [--firefox] [--root DIR] [--autostart] | uninstall | status | get <url> --dir DIR"); return 2; }
    static string? Opt(string[] a, string name) { var i = Array.IndexOf(a, name); return i >= 0 && i + 1 < a.Length ? a[i + 1] : null; }

    // ---------- configuration ----------
    sealed record Config(string Root, string[] Origins, string[] Extensions)
    {
        public static Config Load()
        {
            var def = new Config(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Downloads", "Marquis"), [], []);
            if (!File.Exists(ConfigFile)) return def;
            var o = JsonNode.Parse(File.ReadAllText(ConfigFile)) as JsonObject;
            string[] Arr(string k) => (o?[k] as JsonArray)?.Select(x => x?.GetValue<string>() ?? "").Where(x => x != "").ToArray() ?? [];
            return new Config(o?["root"]?.GetValue<string>() is { Length: > 0 } r ? r : def.Root, Arr("allowedOrigins"), Arr("allowedExtensions"));
        }
        public void Save()
        {
            Directory.CreateDirectory(AppDir);
            File.WriteAllText(ConfigFile, new JsonObject { ["root"] = Root, ["allowedOrigins"] = new JsonArray(Origins.Select(x => (JsonNode)x).ToArray()),
                ["allowedExtensions"] = new JsonArray(Extensions.Select(x => (JsonNode)x).ToArray()) }.ToJsonString(new() { WriteIndented = true }));
        }
    }

    // ---------- framing ----------
    static async Task<JsonObject?> ReadFrame(Stream s, CancellationToken ct = default)
    {
        var head = new byte[4];
        if (!await ReadExact(s, head, ct)) return null;
        var len = BitConverter.ToInt32(head, 0);
        if (len <= 0 || len > 4 * 1024 * 1024) throw new InvalidDataException("Frame too large");
        var body = new byte[len];
        if (!await ReadExact(s, body, ct)) return null;
        return JsonNode.Parse(body) as JsonObject;
    }
    static async Task<bool> ReadExact(Stream s, byte[] buf, CancellationToken ct)
    {
        var got = 0;
        while (got < buf.Length) { var n = await s.ReadAsync(buf.AsMemory(got), ct); if (n == 0) return false; got += n; }
        return true;
    }
    static async Task WriteFrame(Stream s, JsonObject o, SemaphoreSlim gate)
    {
        var body = Encoding.UTF8.GetBytes(o.ToJsonString());
        if (body.Length > 1024 * 1024) body = Encoding.UTF8.GetBytes(new JsonObject { ["id"] = o["id"]?.DeepClone(), ["ok"] = false, ["error"] = "Reply too large" }.ToJsonString());
        await gate.WaitAsync();
        try { await s.WriteAsync(BitConverter.GetBytes(body.Length)); await s.WriteAsync(body); await s.FlushAsync(); }
        finally { gate.Release(); }
    }

    // ---------- relay started by the browser ----------
    static async Task<int> Host(string[] args)
    {
        var cfg = Config.Load();
        var stdout = Console.OpenStandardOutput();
        var gate = new SemaphoreSlim(1, 1);
        var caller = args[0].StartsWith("chrome-extension://") ? args[0] : (args.Length > 1 ? args[1] : "");
        var allowed = cfg.Origins.Contains(caller, StringComparer.OrdinalIgnoreCase) || cfg.Extensions.Contains(caller);
        if (!allowed) { await WriteFrame(stdout, new JsonObject { ["event"] = "error", ["error"] = $"This extension ({caller}) is not allowed by the engine's install" }, gate); return 1; }
        var pipe = await ConnectDaemon(TimeSpan.FromSeconds(10));
        if (pipe == null) { await WriteFrame(stdout, new JsonObject { ["event"] = "error", ["error"] = "The engine did not start" }, gate); return 1; }
        using (pipe)
        {
            var stdin = Console.OpenStandardInput();
            var up = stdin.CopyToAsync(pipe);
            var down = pipe.CopyToAsync(stdout);
            await Task.WhenAny(up, down); // the browser closed the port, or the daemon went away
        }
        return 0;
    }

    static async Task<NamedPipeClientStream?> ConnectDaemon(TimeSpan wait)
    {
        var started = false;
        var sw = Stopwatch.StartNew();
        while (sw.Elapsed < wait)
        {
            var c = new NamedPipeClientStream(".", PipeName, PipeDirection.InOut, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
            try { await c.ConnectAsync(300); return c; }
            catch (Exception) { c.Dispose(); }
            if (!started) { StartDaemon(); started = true; }
            await Task.Delay(200);
        }
        return null;
    }

    // The daemon must outlive this relay (and the browser): on Windows it leaves the browser's job object when allowed.
    static void StartDaemon()
    {
        var exe = Environment.ProcessPath!;
        var dll = Path.Combine(AppContext.BaseDirectory, "MarquisDownloadEngine.dll");
        var viaDotnet = Path.GetFileNameWithoutExtension(exe).Equals("dotnet", StringComparison.OrdinalIgnoreCase);
        var cmd = viaDotnet ? $"\"{exe}\" \"{dll}\" serve" : $"\"{exe}\" serve";
        if (!OperatingSystem.IsWindows()) { Process.Start(new ProcessStartInfo(exe) { Arguments = viaDotnet ? $"\"{dll}\" serve" : "serve", UseShellExecute = false }); return; }
        const uint CREATE_NO_WINDOW = 0x08000000, CREATE_BREAKAWAY_FROM_JOB = 0x01000000, CREATE_NEW_PROCESS_GROUP = 0x00000200, CREATE_UNICODE_ENVIRONMENT = 0x00000400;
        foreach (var flags in new[] { CREATE_NO_WINDOW | CREATE_BREAKAWAY_FROM_JOB | CREATE_NEW_PROCESS_GROUP | CREATE_UNICODE_ENVIRONMENT, CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP | CREATE_UNICODE_ENVIRONMENT })
        {
            var si = new Win32.STARTUPINFO { cb = Marshal.SizeOf<Win32.STARTUPINFO>() };
            var line = new StringBuilder(cmd);
            if (Win32.CreateProcess(null, line, IntPtr.Zero, IntPtr.Zero, false, flags, IntPtr.Zero, AppContext.BaseDirectory, ref si, out var pi))
            { Win32.CloseHandle(pi.hProcess); Win32.CloseHandle(pi.hThread); return; }
        }
        throw new InvalidOperationException($"Could not start the engine (error {Marshal.GetLastWin32Error()})");
    }

    // ---------- daemon ----------
    sealed class Client(Stream s) { public readonly Stream S = s; public readonly SemaphoreSlim Gate = new(1, 1); }

    static async Task<int> Serve()
    {
        using var single = new Mutex(true, @"Local\MarquisDownloadEngine", out var first);
        if (!first) return 0; // already running
        var cfg = Config.Load();
        var engine = new Engine(cfg.Root, StateFile) { Installed = () => File.Exists(ConfigFile) };
        var clients = new List<Client>();
        var stop = new CancellationTokenSource();
        engine.Changed += job =>
        {
            var msg = new JsonObject { ["event"] = "job", ["job"] = job.ToJson() };
            Client[] all; lock (clients) all = [.. clients];
            foreach (var c in all) _ = WriteFrame(c.S, (JsonObject)msg.DeepClone(), c.Gate).ContinueWith(_ => { });
        };
        var runner = engine.RunAsync(stop.Token);
        var idleSince = Stopwatch.StartNew();
        _ = Task.Run(async () => // stays up while a browser is connected or any job waits (native scheduler); quits 60 s after that
        {
            while (!stop.IsCancellationRequested)
            {
                await Task.Delay(5000);
                bool connected; lock (clients) connected = clients.Count > 0;
                if (connected || engine.Busy()) idleSince.Restart();
                else if (idleSince.Elapsed > TimeSpan.FromSeconds(60)) stop.Cancel();
            }
        });
        while (!stop.IsCancellationRequested)
        {
            var server = new NamedPipeServerStream(PipeName, PipeDirection.InOut, NamedPipeServerStream.MaxAllowedServerInstances, PipeTransmissionMode.Byte, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
            try { await server.WaitForConnectionAsync(stop.Token); }
            catch (OperationCanceledException) { server.Dispose(); break; }
            var client = new Client(server);
            lock (clients) clients.Add(client);
            _ = Task.Run(async () =>
            {
                try
                {
                    while (await ReadFrame(server) is { } req) await WriteFrame(server, Handle(engine, req), client.Gate);
                }
                catch (Exception e) { Console.Error.WriteLine($"Client: {e.Message}"); }
                finally { lock (clients) clients.Remove(client); server.Dispose(); }
            });
        }
        await runner;
        return 0;
    }

    static JsonObject Handle(Engine engine, JsonObject req)
    {
        var reply = new JsonObject { ["id"] = req["id"]?.DeepClone(), ["ok"] = true };
        try
        {
            var cmd = req["cmd"]?.GetValue<string>() ?? "";
            Job Need() => engine.Get(req["jobId"]?.GetValue<string>() ?? "") ?? throw new EngineException("NO_JOB", "No such download in the engine");
            if (cmd is "hello" or "add") engine.Root = Config.Load().Root;
            switch (cmd)
            {
                case "hello":
                    reply["version"] = Engine.Version; reply["protocol"] = 1; reply["root"] = engine.Root; reply["settings"] = engine.Settings();
                    reply["capabilities"] = new JsonObject { ["segmented"] = true, ["resume"] = true, ["bandwidth"] = true, ["scheduler"] = true, ["checksum"] = true, ["reveal"] = true,
                        ["proxy"] = true, ["auth"] = "basic,digest", ["quotas"] = true, ["segmentLists"] = true,
                        ["ffmpeg"] = engine.FfmpegPath != "" && File.Exists(engine.FfmpegPath), ["defender"] = Engine.DefenderPath() != null };
                    break;
                case "add": reply["job"] = engine.Add(req["job"] as JsonObject ?? throw new EngineException("BAD_REQUEST", "No job")).ToJson(); break;
                case "pause": engine.Pause(Need()); break;
                case "resume": engine.Resume(Need()); break;
                case "cancel": engine.Cancel(Need()); break;
                case "remove": engine.Cancel(Need(), remove: true); break;
                case "reveal": engine.Reveal(Need()); break;
                case "list": reply["jobs"] = new JsonArray(engine.All().OrderByDescending(j => j.CreatedAt).Take(500).Select(j => (JsonNode)j.ToJson()).ToArray()); break;
                case "settings": if (req["settings"] is JsonObject s) engine.ApplySettings(s); reply["settings"] = engine.Settings(); break;
                case "ping": break;
                default: throw new EngineException("BAD_REQUEST", $"Unknown command {cmd}");
            }
        }
        catch (EngineException e) { reply["ok"] = false; reply["code"] = e.Code; reply["error"] = e.Message; }
        catch (Exception e) { reply["ok"] = false; reply["code"] = "ERROR"; reply["error"] = e.Message; }
        return reply;
    }

    // ---------- install / uninstall ----------
    static readonly string[] ChromiumKeys = [@"Software\Google\Chrome", @"Software\Microsoft\Edge", @"Software\BraveSoftware\Brave-Browser", @"Software\Chromium", @"Software\Vivaldi"];
    const string FirefoxKey = @"Software\Mozilla";
    static string Launcher()
    {
        var exe = Environment.ProcessPath!;
        if (!Path.GetFileNameWithoutExtension(exe).Equals("dotnet", StringComparison.OrdinalIgnoreCase)) return exe;
        // Framework-dependent build: browsers start hosts through cmd.exe on Windows, so a .cmd launcher works.
        var cmd = Path.Combine(AppDir, "marquis-download-engine.cmd");
        Directory.CreateDirectory(AppDir);
        File.WriteAllText(cmd, $"@echo off\r\n\"{exe}\" \"{Path.Combine(AppContext.BaseDirectory, "MarquisDownloadEngine.dll")}\" %*\r\n");
        return cmd;
    }
    static int Install(string[] a)
    {
        if (!OperatingSystem.IsWindows()) { Console.Error.WriteLine("Registration is automated on Windows only; see native/README.md for Linux and macOS paths."); return 1; }
        var ids = a.Select((x, i) => x == "--chrome-id" && i + 1 < a.Length ? a[i + 1] : null).Where(x => x != null).Select(x => x!.Trim()).ToArray();
        if (ids.Any(id => id.Length != 32 || id.Any(c => c < 'a' || c > 'p'))) { Console.Error.WriteLine("A Chromium extension id is 32 letters a-p (see chrome://extensions)."); return 2; }
        var firefox = a.Contains("--firefox");
        if (ids.Length == 0 && !firefox) { Console.Error.WriteLine("Give at least one --chrome-id <id> or --firefox."); return 2; }
        var old = Config.Load();
        var root = Path.GetFullPath(Opt(a, "--root") ?? old.Root);
        var cfg = new Config(root, [.. old.Origins.Union(ids.Select(id => $"chrome-extension://{id}/"))], firefox ? [.. old.Extensions.Union([FirefoxId])] : old.Extensions);
        cfg.Save();
        Directory.CreateDirectory(root);
        var launcher = Launcher();
        var desc = "Marquis Download Engine: segmented downloads for the Marquis extension";
        if (cfg.Origins.Length > 0)
        {
            var mf = Path.Combine(AppDir, "chromium-host.json");
            File.WriteAllText(mf, new JsonObject { ["name"] = HostName, ["description"] = desc, ["path"] = launcher, ["type"] = "stdio",
                ["allowed_origins"] = new JsonArray(cfg.Origins.Select(x => (JsonNode)x).ToArray()) }.ToJsonString(new() { WriteIndented = true }));
            foreach (var k in ChromiumKeys) Win32.SetDefault($@"{k}\NativeMessagingHosts\{HostName}", mf);
        }
        if (cfg.Extensions.Length > 0)
        {
            var mf = Path.Combine(AppDir, "firefox-host.json");
            File.WriteAllText(mf, new JsonObject { ["name"] = HostName, ["description"] = desc, ["path"] = launcher, ["type"] = "stdio",
                ["allowed_extensions"] = new JsonArray(cfg.Extensions.Select(x => (JsonNode)x).ToArray()) }.ToJsonString(new() { WriteIndented = true }));
            Win32.SetDefault($@"{FirefoxKey}\NativeMessagingHosts\{HostName}", mf);
        }
        if (a.Contains("--autostart")) // pending native jobs and schedules resume after sign-in, browser open or not
            Process.Start(new ProcessStartInfo("schtasks.exe") { ArgumentList = { "/Create", "/F", "/SC", "ONLOGON", "/TN", "Marquis Download Engine", "/TR", $"\"{launcher}\" serve" }, UseShellExecute = false })?.WaitForExit();
        Console.WriteLine(new JsonObject { ["ok"] = true, ["root"] = root, ["launcher"] = launcher, ["origins"] = new JsonArray(cfg.Origins.Select(x => (JsonNode)x).ToArray()), ["firefox"] = cfg.Extensions.Length > 0 }.ToJsonString());
        return 0;
    }
    static int Uninstall()
    {
        if (OperatingSystem.IsWindows())
        {
            foreach (var k in ChromiumKeys.Append(FirefoxKey)) Win32.Delete($@"{k}\NativeMessagingHosts\{HostName}");
            Process.Start(new ProcessStartInfo("schtasks.exe") { ArgumentList = { "/Delete", "/F", "/TN", "Marquis Download Engine" }, UseShellExecute = false, RedirectStandardError = true, RedirectStandardOutput = true })?.WaitForExit();
        }
        foreach (var f in new[] { "chromium-host.json", "firefox-host.json", "marquis-download-engine.cmd", "config.json", "jobs.json" }) try { File.Delete(Path.Combine(AppDir, f)); } catch { /* not there */ }
        Console.WriteLine("{\"ok\":true}");
        return 0;
    }
    static int Status()
    {
        var cfg = Config.Load();
        var running = false;
        using (var c = new NamedPipeClientStream(".", PipeName, PipeDirection.InOut, PipeOptions.CurrentUserOnly)) { try { c.Connect(300); running = true; } catch { /* not running */ } }
        var reg = new JsonObject();
        if (OperatingSystem.IsWindows()) foreach (var k in ChromiumKeys.Append(FirefoxKey)) reg[k] = Win32.GetDefault($@"{k}\NativeMessagingHosts\{HostName}");
        Console.WriteLine(new JsonObject { ["version"] = Engine.Version, ["root"] = cfg.Root, ["daemon"] = running, ["registered"] = reg }.ToJsonString(new() { WriteIndented = true }));
        return 0;
    }

    // ---------- one download in this process (tests, benchmarks) ----------
    static async Task<int> Get(string[] a)
    {
        var dir = Opt(a, "--dir") ?? throw new ArgumentException("--dir is required");
        var state = Opt(a, "--state") ?? Path.Combine(Path.GetTempPath(), $"marquis-engine-{Guid.NewGuid():n}.json");
        var engine = new Engine(dir, state);
        // Engine settings, as the extension sends them (see native/README.md), plus test shortcuts.
        var set = Opt(a, "--settings") is { } js ? (JsonNode.Parse(js) as JsonObject ?? []) : new JsonObject();
        if (Opt(a, "--limit") is { } lim) set["limitKBps"] = long.Parse(lim);
        set["maxPerServer"] = int.TryParse(Opt(a, "--per-server"), out var ps) ? ps : 16;
        engine.ApplySettings(set);
        Job job;
        if (a[0] == "resume") { job = engine.Get(Opt(a, "--id") ?? "") ?? throw new ArgumentException("No such job in the state file"); engine.Resume(job); }
        else
        {
            var o = new JsonObject { ["id"] = Opt(a, "--id") ?? "cli", ["url"] = a[1], ["profile"] = Opt(a, "--profile") ?? "balanced", ["sha256"] = Opt(a, "--sha256"), ["fileName"] = Opt(a, "--name") };
            if (Opt(a, "--connections") is { } c) o["maxConnections"] = int.Parse(c);
            if (Opt(a, "--limit-job") is { } lj) o["limitKBps"] = long.Parse(lj);
            if (Opt(a, "--user") is { } user) o["auth"] = new JsonObject { ["user"] = user, ["password"] = Opt(a, "--pass") ?? "" };
            if (Opt(a, "--headers") is { } hd) o["headers"] = JsonNode.Parse(hd);
            if (Opt(a, "--tracks") is { } tf) { o["tracks"] = JsonNode.Parse(File.ReadAllText(tf)); o["container"] = Opt(a, "--container") ?? "mp4"; }
            job = engine.Add(o);
        }
        var pauseAfter = long.TryParse(Opt(a, "--pause-after"), out var pa) ? pa : -1;
        var peak = 0;
        var sw = Stopwatch.StartNew();
        // The real scheduler loop runs the job (queue, quotas and their automatic hold/resume included). It ends when the
        // job finishes, or is paused by the user (a quota hold keeps waiting for its window).
        using var stop = new CancellationTokenSource();
        var loop = engine.RunAsync(stop.Token);
        while (!(job.Status is "completed" or "failed" or "canceled" || job.Status == "paused" && job.HeldBy == "" && job.Cts?.IsCancellationRequested != false))
        {
            peak = Math.Max(peak, job.Connections);
            if (pauseAfter >= 0 && job.Received >= pauseAfter && job.Status == "active") engine.Pause(job);
            await Task.Delay(20);
        }
        await Task.Delay(100);
        stop.Cancel();
        await loop;
        var r = job.ToJson();
        r["ms"] = sw.ElapsedMilliseconds; r["peakConnections"] = peak; r["state"] = state; r["peakWorkingSetMB"] = Process.GetCurrentProcess().PeakWorkingSet64 / (1024 * 1024);
        Console.WriteLine(r.ToJsonString());
        return job.Status is "completed" or "paused" ? 0 : 3;
    }
}

static class Win32
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct STARTUPINFO
    {
        public int cb; public string? lpReserved, lpDesktop, lpTitle; public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
        public short wShowWindow, cbReserved2; public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
    }
    [StructLayout(LayoutKind.Sequential)] public struct PROCESS_INFORMATION { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; }
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    public static extern bool CreateProcess(string? app, StringBuilder cmd, IntPtr pa, IntPtr ta, bool inherit, uint flags, IntPtr env, string? dir, ref STARTUPINFO si, out PROCESS_INFORMATION pi);
    [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr h);

    public static void SetDefault(string key, string value)
    {
        if (!OperatingSystem.IsWindows()) return;
        using var k = Microsoft.Win32.Registry.CurrentUser.CreateSubKey(key);
        k.SetValue("", value);
    }
    public static void Delete(string key) { if (OperatingSystem.IsWindows()) Microsoft.Win32.Registry.CurrentUser.DeleteSubKeyTree(key, false); }
    public static string? GetDefault(string key)
    {
        if (!OperatingSystem.IsWindows()) return null;
        using var k = Microsoft.Win32.Registry.CurrentUser.OpenSubKey(key);
        return k?.GetValue("") as string;
    }
}
