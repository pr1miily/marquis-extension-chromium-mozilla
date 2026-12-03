// Marquis Download Engine, second part: limits, quotas, network settings, media segment lists, virus scan.
//   Limits      global, per server (overrides), per queue ("group") and per download, all token buckets on bytes read.
//   Quotas      rolling windows (bytes per N seconds, up to a day): over a quota, running downloads are held (paused
//               with HeldBy = "quota") and nothing new starts; they continue by themselves once the window allows.
//   Network     system proxy, no proxy, HTTP or SOCKS5 proxy (optional proxy credentials), Basic/Digest credentials per
//               download (own connections, dropped when it ends). Credentials live in memory only: never in jobs.json,
//               events or logs.
//   Lists       Kind "list": ordered URL lists per track (HLS segments, DASH init + segments) appended in order to one
//               part file per track; resumes after the last complete item. Two tracks are joined with FFmpeg when the
//               user configured its path, else saved as separate video and audio files.
//   Scan        optional Microsoft Defender scan of finished files (report only; nothing is ever run).
using System.Buffers;
using System.Diagnostics;
using System.Net;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json.Nodes;

namespace Marquis.Engine;

public sealed partial class Engine
{
    // ---------- settings beyond the basics ----------
    public int MaxConnections = 32, Retries = 5, RetryDelayMs = 500, ConnectTimeoutS = 15, ReadTimeoutS = 30, SegmentKB = 1024;
    public string ProxyMode = "system", ProxyHost = "", Scan = "none", FfmpegPath = "";
    public int ProxyPort;
    NetworkCredential? proxyCredential;                     // memory only
    // Replaced as a whole when settings change: downloads read them at any time.
    public volatile Dictionary<string, (int Conns, long Bps)> Servers = new(StringComparer.OrdinalIgnoreCase);
    public volatile Dictionary<string, long> GroupLimits = [];
    public List<(long Bytes, int Seconds)> Quotas = [];
    int openConnections;

    HttpClient BuildClient(ICredentials? signIn = null, bool follow = true)
    {
        var h = new SocketsHttpHandler
        {
            UseCookies = false, AllowAutoRedirect = follow, MaxAutomaticRedirections = 10, ConnectTimeout = TimeSpan.FromSeconds(ConnectTimeoutS),
            PooledConnectionIdleTimeout = TimeSpan.FromSeconds(60), MaxConnectionsPerServer = 32, AutomaticDecompression = DecompressionMethods.None,
            Credentials = signIn, PreAuthenticate = false,
        };
        if (ProxyMode == "none") h.UseProxy = false;
        else if (ProxyMode is "http" or "socks5" && ProxyHost != "" && ProxyPort is > 0 and < 65536)
        {
            h.UseProxy = true;
            h.Proxy = new WebProxy(new Uri($"{ProxyMode}://{ProxyHost}:{ProxyPort}")) { Credentials = proxyCredential, BypassProxyOnLocal = false };
        }
        return new HttpClient(h) { Timeout = Timeout.InfiniteTimeSpan };
    }

    // Basic and Digest answer the server's challenge for this site only; Windows (NTLM/Negotiate) sign-in is never offered.
    // Such a download has its own client, so its password can answer no other download's request.
    HttpClient ClientFor(Job j)
    {
        lock (j.Lock)
        {
            if (j.Credential == null && j.Headers == null) return http;
            if (j.Client != null) return j.Client;
            var origin = new Uri(new Uri(j.Url).GetLeftPart(UriPartial.Authority));
            var signIn = j.Credential == null ? null : new CredentialCache { { origin, "Basic", j.Credential }, { origin, "Digest", j.Credential } };
            return j.Client = BuildClient(signIn, follow: j.Headers == null);
        }
    }

    // Extra request headers (an API key, for example). Those that carry a sign-in, or that the engine itself depends on, are refused.
    static Dictionary<string, string> CheckHeaders(JsonObject o)
    {
        var refused = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "host", "cookie", "authorization", "range", "if-range", "connection", "keep-alive", "te", "trailer", "transfer-encoding", "upgrade", "expect", "accept-encoding", "user-agent", "referer" };
        var h = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var (k, v) in o.Take(10))
        {
            var value = v is JsonValue x && x.TryGetValue<string>(out var t) ? t.Trim() : "";
            if (k.Length is 0 or > 64 || !k.All(c => char.IsAsciiLetterOrDigit(c) || c is '-' or '_') || value.Length is 0 or > 4096 || value.Any(char.IsControl)
                || refused.Contains(k) || k.StartsWith("content-", StringComparison.OrdinalIgnoreCase) || k.StartsWith("proxy-", StringComparison.OrdinalIgnoreCase) || k.StartsWith("if-", StringComparison.OrdinalIgnoreCase))
                throw new EngineException("BAD_REQUEST", $"The request header {k} cannot be set");
            h[k] = value;
        }
        return h;
    }
    // Sends a request. With extra headers the engine follows redirects itself, so that they reach only the site they were
    // typed for and never the one it redirects to.
    async Task<HttpResponseMessage> Exchange(Job j, HttpRequestMessage req, CancellationToken ct)
    {
        var client = ClientFor(j);
        var extra = j.Headers;
        if (extra == null) return await client.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, ct);
        var home = new Uri(j.Url).GetLeftPart(UriPartial.Authority);
        for (var hop = 0; ; hop++)
        {
            if (req.RequestUri!.GetLeftPart(UriPartial.Authority) == home) foreach (var (k, v) in extra) req.Headers.TryAddWithoutValidation(k, v);
            var res = await client.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, ct);
            if ((int)res.StatusCode is not (301 or 302 or 303 or 307 or 308) || res.Headers.Location is not { } to) return res;
            var next = new Uri(req.RequestUri, to);
            res.Dispose();
            if (hop >= 10 || next.Scheme is not ("http" or "https") || req.RequestUri.Scheme == "https" && next.Scheme == "http") throw new EngineException("NETWORK", "The server redirects to an address that cannot be followed");
            var again = new HttpRequestMessage(HttpMethod.Get, next);
            foreach (var h in req.Headers.Where(h => !extra.ContainsKey(h.Key))) again.Headers.TryAddWithoutValidation(h.Key, h.Value);
            req = again;
        }
    }

    void ApplyMoreSettings(JsonObject s)
    {
        int I(string k, int lo, int hi, int d) => s[k] is JsonValue v && v.TryGetValue<int>(out var x) ? Math.Clamp(x, lo, hi) : d;
        string S(string k) => s[k] is JsonValue v && v.TryGetValue<string>(out var x) ? x : "";
        MaxConnections = I("maxConnections", 1, 128, MaxConnections);
        Retries = I("retries", 0, 20, Retries);
        RetryDelayMs = I("retryDelayMs", 100, 60000, RetryDelayMs);
        ReadTimeoutS = I("readTimeoutS", 5, 600, ReadTimeoutS);
        SegmentKB = I("segmentKB", 256, 65536, SegmentKB);
        var connect = I("connectTimeoutS", 3, 120, ConnectTimeoutS);
        var mode = s.ContainsKey("proxyMode") ? (S("proxyMode") is "system" or "none" or "http" or "socks5" ? S("proxyMode") : "system") : ProxyMode;
        var host = s.ContainsKey("proxyHost") ? S("proxyHost").Trim() : ProxyHost;
        if (host.Length > 255 || host.Any(c => char.IsWhiteSpace(c) || c is '/' or '@' or '?' or '#')) host = "";
        var port = I("proxyPort", 0, 65535, ProxyPort);
        var rebuild = connect != ConnectTimeoutS || mode != ProxyMode || host != ProxyHost || port != ProxyPort;
        if (s.ContainsKey("proxyUser")) { var user = S("proxyUser"); proxyCredential = user == "" ? null : new NetworkCredential(user, S("proxyPassword")); rebuild = true; }
        (ConnectTimeoutS, ProxyMode, ProxyHost, ProxyPort) = (connect, mode, host, port);
        if (S("scan") is "none" or "defender") Scan = S("scan");
        if (s.ContainsKey("ffmpegPath"))
        {
            var p = S("ffmpegPath").Trim();
            var name = OperatingSystem.IsWindows() ? "ffmpeg.exe" : "ffmpeg";
            // A local program the user installed: never one that was downloaded, nor one on a network share.
            if (p == "" || (Path.IsPathFullyQualified(p) && !p.StartsWith(@"\\") && !p.StartsWith("//") && !Paths.Inside(Root, p) && File.Exists(p)
                && Path.GetFileName(p).Equals(name, StringComparison.OrdinalIgnoreCase))) FfmpegPath = p;
        }
        if (s["servers"] is JsonObject servers)
        {
            var next = new Dictionary<string, (int Conns, long Bps)>(StringComparer.OrdinalIgnoreCase);
            foreach (var (h, v) in servers)
                if (v is JsonObject o && h.Length is > 0 and < 256)
                    next[h.Trim().ToLowerInvariant()] = (o["maxConnections"] is JsonValue c && c.TryGetValue<int>(out var cc) ? Math.Clamp(cc, 0, 32) : 0,
                        o["limitKBps"] is JsonValue b && b.TryGetValue<long>(out var bb) ? Math.Clamp(bb, 0, 10L << 20) * 1024 : 0);
            Servers = next;
        }
        if (s["groups"] is JsonObject groups)
        {
            var next = new Dictionary<string, long>();
            foreach (var (g, v) in groups) if (v is JsonValue x && x.TryGetValue<long>(out var kb) && g.Length < 100) next[g] = Math.Clamp(kb, 0, 10L << 20) * 1024;
            GroupLimits = next;
        }
        if (s["quotas"] is JsonArray quotas)
            Quotas = [.. quotas.OfType<JsonObject>().Select(q => (Bytes: (q["mb"] is JsonValue a && a.TryGetValue<long>(out var mb) ? Math.Max(0, mb) : 0) * 1024 * 1024,
                Seconds: q["seconds"] is JsonValue w && w.TryGetValue<int>(out var sec) ? Math.Clamp(sec, 1, 86400) : 3600)).Where(q => q.Bytes > 0).Take(4)];
        if (rebuild) { http = BuildClient(); foreach (var j in All()) lock (j.Lock) j.Client = null; }
    }

    JsonObject MoreSettings()
    {
        var servers = new JsonObject();
        foreach (var (h, v) in Servers) servers[h] = new JsonObject { ["maxConnections"] = v.Conns, ["limitKBps"] = v.Bps / 1024 };
        var groups = new JsonObject();
        foreach (var (g, v) in GroupLimits) groups[g] = v / 1024;
        return new JsonObject
        {
            ["maxConnections"] = MaxConnections, ["retries"] = Retries, ["retryDelayMs"] = RetryDelayMs, ["connectTimeoutS"] = ConnectTimeoutS,
            ["readTimeoutS"] = ReadTimeoutS, ["segmentKB"] = SegmentKB, ["proxyMode"] = ProxyMode, ["proxyHost"] = ProxyHost, ["proxyPort"] = ProxyPort,
            ["proxyUser"] = proxyCredential?.UserName ?? "", ["scan"] = Scan, ["ffmpegPath"] = FfmpegPath, ["servers"] = servers, ["groups"] = groups,
            ["quotas"] = new JsonArray(Quotas.Select(q => (JsonNode)new JsonObject { ["mb"] = q.Bytes / 1024 / 1024, ["seconds"] = q.Seconds }).ToArray()),
        };
    }

    // ---------- limiters ----------
    readonly Dictionary<string, RateLimiter> limiters = [];
    RateLimiter Limit(string key, long bps)
    {
        lock (limiters)
        {
            if (!limiters.TryGetValue(key, out var l)) limiters[key] = l = new RateLimiter();
            if (l.Rate != bps) l.Rate = bps;
            return l;
        }
    }
    // Every byte read waits for each limit that applies to it, and counts towards the quotas.
    async Task Throttle(Job j, string host, int n, CancellationToken ct)
    {
        await Limiter.WaitAsync(n, ct);
        if (Servers.TryGetValue(host, out var srv) && srv.Bps > 0) await Limit($"h:{host}", srv.Bps).WaitAsync(n, ct);
        if (j.Group != "" && GroupLimits.TryGetValue(j.Group, out var g) && g > 0) await Limit($"g:{j.Group}", g).WaitAsync(n, ct);
        if (j.LimitBps > 0) await Limit($"j:{j.Id}", j.LimitBps).WaitAsync(n, ct);
        CountBytes(n);
    }
    int ServerCap(string host) => Servers.TryGetValue(host, out var s) && s.Conns > 0 ? s.Conns : MaxPerServer;

    // Global cap on open connections (all downloads together).
    async Task EnterConnection(CancellationToken ct)
    {
        while (true)
        {
            if (Interlocked.Increment(ref openConnections) <= MaxConnections) return;
            Interlocked.Decrement(ref openConnections);
            await Task.Delay(50, ct);
        }
    }
    void LeaveConnection() => Interlocked.Decrement(ref openConnections);

    // ---------- quotas (per-second ring over one day) ----------
    readonly long[] seconds = new long[86400];
    long secondNow = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
    void Roll()
    {
        var now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        if (now - secondNow >= 86400) { Array.Clear(seconds); secondNow = now; return; }
        while (secondNow < now) { secondNow++; seconds[secondNow % 86400] = 0; }
    }
    void CountBytes(long n) { lock (seconds) { Roll(); seconds[secondNow % 86400] += n; } }
    public long Used(int window)
    {
        lock (seconds)
        {
            Roll();
            long sum = 0;
            for (var i = 0; i < window; i++) sum += seconds[(secondNow - i) % 86400];
            return sum;
        }
    }
    public volatile string QuotaHit = ""; // set by the scheduler tick: which quota is used up, "" when none
    void CheckQuotas()
    {
        var hit = "";
        foreach (var q in Quotas)
            if (Used(q.Seconds) >= q.Bytes) { hit = $"{q.Bytes / 1024 / 1024} MB per {(q.Seconds % 3600 == 0 ? $"{q.Seconds / 3600} h" : $"{q.Seconds} s")}"; break; }
        QuotaHit = hit;
        if (hit != "")
            foreach (var j in All().Where(j => j.Status == "active" && j.HeldBy == ""))
                lock (j.Lock) { j.HeldBy = "quota"; j.StopReason = "pause"; j.Cts?.Cancel(); }
        else
            foreach (var j in All().Where(j => j.Status == "paused" && j.HeldBy == "quota")) { j.HeldBy = ""; Resume(j); }
    }

    // ---------- media segment lists ----------
    async Task DownloadList(Job j, CancellationToken ct)
    {
        var dir = Paths.Resolve(Root, j.Subdir);
        Directory.CreateDirectory(dir);
        if (j.Path == "") j.Path = Path.Combine(dir, j.FileName);
        if (j.Tracks.Count == 0) throw new EngineException("GONE", "The stream's addresses were removed when it ended: choose the stream again on its page");
        j.ItemsTotal = j.Tracks.Sum(t => t.Count);
        while (j.TrackDone.Count < j.Tracks.Count) { j.TrackDone.Add(0); j.TrackBytes.Add(0); }
        var parts = new List<string>();
        var cap = Math.Max(1, Math.Min(Cap(j), 6)); // items are fetched ahead in parallel, written strictly in order
        for (var ti = 0; ti < j.Tracks.Count; ti++)
        {
            var part = $"{j.Path}.{j.Id[^Math.Min(8, j.Id.Length)..]}.t{ti}.mqpart";
            parts.Add(part);
            var items = j.Tracks[ti];
            if (!File.Exists(part)) { j.TrackDone[ti] = 0; j.TrackBytes[ti] = 0; }
            await using var fs = new FileStream(part, FileMode.OpenOrCreate, FileAccess.Write, FileShare.Read);
            fs.SetLength(j.TrackBytes[ti]); // a half-written item from an interruption is cut off
            fs.Position = j.TrackBytes[ti];
            var next = j.TrackDone[ti];
            var launch = next;
            var inflight = new Dictionary<int, Task<byte[]>>();
            using var stop = CancellationTokenSource.CreateLinkedTokenSource(ct);
            try
            {
                while (next < items.Count)
                {
                    while (launch < items.Count && inflight.Count < cap) { var k = launch++; inflight[k] = FetchItem(j, items[k], stop.Token); }
                    j.Connections = inflight.Count;
                    var data = await inflight[next];
                    inflight.Remove(next);
                    await fs.WriteAsync(data, ct);
                    await fs.FlushAsync(ct);
                    next++;
                    lock (j.Lock) { j.TrackDone[ti] = next; j.TrackBytes[ti] = fs.Position; j.ItemsDone = j.TrackDone.Sum(); j.Received = j.TrackBytes.Sum(); }
                    dirty = true;
                }
            }
            finally { stop.Cancel(); foreach (var t in inflight.Values) try { await t; } catch { /* stopped */ } }
        }
        j.Connections = 0;
        var final = "";
        if (parts.Count == 1)
        {
            final = Path.ChangeExtension(j.Path, Extension(parts[0], false, Path.GetExtension(j.Path)));
            if (j.Conflict != "overwrite") final = Paths.Unique(final);
            File.Move(parts[0], final, j.Conflict == "overwrite");
        }
        else
        {
            var why = "set an FFmpeg path in the engine options to join them";
            if (FfmpegPath != "" && File.Exists(FfmpegPath))
            {
                final = Sniff(parts[0]) == "matroska" && Sniff(parts[1]) == "matroska" ? Path.ChangeExtension(j.Path, ".webm") : j.Path;
                if (j.Conflict != "overwrite") final = Paths.Unique(final);
                var err = await Join(parts[0], parts[1], final, ct);
                if (err == "") { foreach (var pt in parts) File.Delete(pt); j.Notes = "Video and audio joined with FFmpeg (streams copied, not re-encoded)."; }
                else { final = ""; why = $"FFmpeg could not join them: {err}"; }
            }
            if (final == "")
            {
                var stem = Path.Combine(Path.GetDirectoryName(j.Path)!, Path.GetFileNameWithoutExtension(j.Path));
                final = Paths.Unique($"{stem}.video{Extension(parts[0], false, Path.GetExtension(j.Path))}");
                File.Move(parts[0], final);
                var audio = Paths.Unique($"{stem}.audio{Extension(parts[1], true, j.Container == "ts" ? ".ts" : ".m4a")}");
                File.Move(parts[1], audio);
                j.Notes = $"Saved as separate video and audio files ({why}): {Path.GetFileName(audio)}";
            }
        }
        j.Path = final; j.FileName = Path.GetFileName(final);
        j.Size = j.Received = new FileInfo(final).Length;
        await using (var f = new FileStream(final, FileMode.Open, FileAccess.Read, FileShare.Read, 1 << 20, FileOptions.SequentialScan))
            j.Sha256Actual = Convert.ToHexStringLower(await System.Security.Cryptography.SHA256.HashDataAsync(f, ct));
        j.Status = "completed"; j.CompletedAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        Paths.Forget(j);
        await ScanFile(j);
    }

    // What a finished part holds, from its first bytes ("" when unknown). FFmpeg is told the format and never guesses one:
    // a "segment" that is really a playlist could otherwise make it read other files.
    static string Sniff(string file)
    {
        var b = new byte[12];
        using var f = File.OpenRead(file);
        if (f.ReadAtLeast(b, 12, false) < 12) return "";
        if (b[0] == 0x47) return "mpegts";
        if (Encoding.ASCII.GetString(b, 4, 4) is "ftyp" or "styp" or "moov" or "moof" or "sidx") return "mov";
        if (b[0] == 0xFF && (b[1] & 0xF6) == 0xF0 || Encoding.ASCII.GetString(b, 0, 3) == "ID3") return "aac";
        return b[0] == 0x1A && b[1] == 0x45 && b[2] == 0xDF && b[3] == 0xA3 ? "matroska" : "";
    }
    static string Extension(string file, bool audio, string otherwise) =>
        Sniff(file) switch { "mpegts" => ".ts", "mov" => audio ? ".m4a" : ".mp4", "aac" => ".aac", "matroska" => ".webm", _ => otherwise };

    // Copies both streams into one file with the user's FFmpeg. Returns "" or why it did not work.
    async Task<string> Join(string video, string audio, string output, CancellationToken ct)
    {
        string v = Sniff(video), a = Sniff(audio);
        if (v == "" || a == "") return "the stream's format is not one Marquis knows";
        var psi = new ProcessStartInfo(FfmpegPath) { UseShellExecute = false, RedirectStandardError = true, RedirectStandardInput = true, CreateNoWindow = true };
        foreach (var x in new[] { "-nostdin", "-y", "-loglevel", "error", "-protocol_whitelist", "file", "-f", v, "-i", video, "-protocol_whitelist", "file", "-f", a, "-i", audio,
            "-map", "0:v?", "-map", "1:a?", "-c", "copy", output }) psi.ArgumentList.Add(x);
        try
        {
            using var p = Process.Start(psi)!;
            using var kill = ct.Register(() => { try { p.Kill(); } catch { /* gone */ } });
            var err = (await p.StandardError.ReadToEndAsync(ct)).Trim().Split('\n')[0];
            await p.WaitForExitAsync(ct);
            if (p.ExitCode == 0 && File.Exists(output)) return "";
            try { File.Delete(output); } catch { /* not there */ }
            return err == "" ? $"code {p.ExitCode}" : err;
        }
        catch (System.ComponentModel.Win32Exception e) { return e.Message; }
    }

    // "from-to address" asks for a part of a larger file (byte ranges); anything else is a plain address.
    static (string Url, long From, long To) Item(string x)
    {
        var sp = x.IndexOf(' ');
        if (sp <= 0) return (x, -1, -1);
        var r = x[..sp].Split('-');
        return r.Length == 2 && long.TryParse(r[0], out var a) && long.TryParse(r[1], out var b) && a >= 0 && b >= a ? (x[(sp + 1)..], a, b) : ("", -1, -1);
    }

    async Task<byte[]> FetchItem(Job j, string item, CancellationToken ct)
    {
        var (url, from, to) = Item(item);
        var host = new Uri(url).Host;
        for (var tries = 0; ; tries++)
        {
            await EnterConnection(ct);
            try
            {
                var req = new HttpRequestMessage(HttpMethod.Get, url);
                req.Headers.UserAgent.ParseAdd(j.UserAgent != "" ? j.UserAgent : $"Mozilla/5.0 (compatible; MarquisDownloadEngine/{Version})");
                if (j.Referrer != "" && Uri.TryCreate(j.Referrer, UriKind.Absolute, out var r)) req.Headers.Referrer = r;
                if (from >= 0) req.Headers.Range = new RangeHeaderValue(from, to);
                using var res = await Send(j, req, ct);
                if (from >= 0 && (res.StatusCode != HttpStatusCode.PartialContent || res.Content.Headers.ContentRange?.From != from))
                    throw new EngineException("RANGE", "The server does not send parts of this stream's file");
                using var ms = new MemoryStream();
                await using var stream = await res.Content.ReadAsStreamAsync(ct);
                var buf = ArrayPool<byte>.Shared.Rent(64 * 1024);
                try
                {
                    while (true)
                    {
                        int n;
                        using (var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct))
                        {
                            timeout.CancelAfter(TimeSpan.FromSeconds(ReadTimeoutS));
                            try { n = await stream.ReadAsync(buf, timeout.Token); }
                            catch (OperationCanceledException) when (!ct.IsCancellationRequested) { throw new TimeoutException($"No data for {ReadTimeoutS} seconds"); }
                        }
                        if (n == 0) break;
                        if (ms.Length + n > 512L * 1024 * 1024) throw new EngineException("TOO_LARGE", "A media segment is larger than 512 MB");
                        await Throttle(j, host, n, ct);
                        ms.Write(buf, 0, n);
                        Interlocked.Add(ref j.Window, n);
                    }
                }
                finally { ArrayPool<byte>.Shared.Return(buf); }
                if (res.Content.Headers.ContentLength is long len && len != ms.Length) throw new IOException("The segment arrived incomplete");
                if (from >= 0 && ms.Length != to - from + 1) throw new IOException("The segment arrived incomplete");
                return ms.ToArray();
            }
            catch (Exception e) when (e is not EngineException && !ct.IsCancellationRequested && tries < Retries)
            {
                Note(j, e.Message);
                await Task.Delay(Backoff(tries, e), ct);
            }
            finally { LeaveConnection(); }
        }
    }

    // Last few problems of a download (shown in its properties), and the retry count.
    static void Note(Job j, string message)
    {
        lock (j.Lock)
        {
            j.Retries++;
            j.Errors.Add($"{DateTime.Now:HH:mm:ss} {message}");
            if (j.Errors.Count > 8) j.Errors.RemoveAt(0);
        }
    }

    // ---------- optional virus scan ----------
    public static string? DefenderPath()
    {
        if (!OperatingSystem.IsWindows()) return null;
        var exe = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Windows Defender", "MpCmdRun.exe");
        return File.Exists(exe) ? exe : null;
    }

    async Task ScanFile(Job j)
    {
        if (Scan != "defender") return;
        var exe = DefenderPath();
        if (exe == null) { j.ScanResult = "Scanner not found"; return; }
        var psi = new ProcessStartInfo(exe) { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true };
        foreach (var a in new[] { "-Scan", "-ScanType", "3", "-File", j.Path, "-DisableRemediation" }) psi.ArgumentList.Add(a);
        using var p = Process.Start(psi)!;
        using var limit = new CancellationTokenSource(TimeSpan.FromMinutes(10));
        try { _ = await p.StandardOutput.ReadToEndAsync(limit.Token); await p.WaitForExitAsync(limit.Token); }
        catch (OperationCanceledException) { try { p.Kill(); } catch { /* gone */ } j.ScanResult = "Scan timed out"; return; }
        j.ScanResult = p.ExitCode switch { 0 => "Clean (Microsoft Defender)", 2 => "Threat reported by Microsoft Defender", _ => $"Scan failed (code {p.ExitCode})" };
    }
}
