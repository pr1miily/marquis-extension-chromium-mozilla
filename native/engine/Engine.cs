// Marquis Download Engine: jobs, segmented downloading, resume, limits, scheduler, persistence.
//
// Segmentation (dynamic, in the spirit of IDM's but adaptive): the first request asks for "bytes=0-". A 206 answer
// with a total size means the server supports ranges; that connection keeps reading from 0 while the controller may
// add connections, each taking the second half of the largest unfinished segment. A connection that finishes its
// segment takes an unread part, or half of the largest one still being read (connection reuse). The controller adds a
// connection only while the previous one raised the measured throughput by at least 10 %; 429/503 answers lower the
// cap. More connections are never assumed to be faster.
// Writing: every connection writes its bytes at their own offset in one preallocated "<name>.<id>.mqpart" file
// (positional writes, no temporary segment files to join). When all segments are complete the size is checked,
// SHA-256 computed (and compared when expected), and the part file is renamed to the final name.
// Resume: only with a strong ETag or a Last-Modified date, sent back as If-Range. A 200 answer to a ranged request
// means the file changed: the partial data is discarded and the download starts over. Without validators an
// interruption restarts from zero: an unverifiable partial file is never continued.
using System.Buffers;
using System.Diagnostics;
using System.Net;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text.Json.Nodes;

namespace Marquis.Engine;

public sealed class Seg
{
    public long Start, End, Pos; // [Start, End] inclusive; bytes before Pos are written
    public bool Owned;           // a connection is reading it (runtime only)
    public long Left => End == long.MaxValue ? long.MaxValue : End - Pos + 1; // End == MaxValue: size unknown until the stream ends
}

public sealed class EngineException(string code, string message) : Exception(message) { public string Code { get; } = code; }
public sealed class SourceChangedException() : Exception("The file on the server changed") { }

public sealed class Job
{
    public string Id = "", Url = "", FinalUrl = "", Subdir = "", FileName = "", Path = "", PartPath = "", Referrer = "", UserAgent = "";
    public string Profile = "balanced", Conflict = "uniquify", Status = "queued", Mime = "";
    public long? Size, StartAt;
    public long Received, CreatedAt, CompletedAt;
    public double Speed;
    public long Window, WindowAt; // bytes since the last speed sample (runtime only)
    public int Connections, MaxConnections, Requests, Splits, Restarts;
    public string Etag = "", LastModified = "", Sha256Expected = "", Sha256Actual = "", ErrorCode = "", ErrorMessage = "";
    public bool Ranges, Resumable, Named;
    public List<Seg> Segments = [];
    public readonly object Lock = new();
    public CancellationTokenSource? Cts;
    public string StopReason = ""; // "pause" | "cancel" | "remove" while stopping
    public string HeldBy = "";     // "quota": paused by the engine until the quota window allows
    public long LimitBps;          // this download's own speed limit (0 = none)
    public string Group = "";      // queue id, for queue speed limits
    public int Retries;
    public List<string> Errors = [];
    public string Server = "", Notes = "", ScanResult = "";
    public string Kind = "file", Container = "";                       // "list": media segment lists (HLS, DASH)
    public List<List<string>> Tracks = [];
    public List<int> TrackDone = [];
    public List<long> TrackBytes = [];
    public int ItemsDone, ItemsTotal;
    public System.Net.NetworkCredential? Credential;                 // memory only: never written or sent back
    public Dictionary<string, string>? Headers;                      // extra request headers, memory only, for the first address's site
    public HttpClient? Client;                                       // own connections while it has a credential or headers

    public JsonObject ToJson(bool forState = false)
    {
        JsonArray segs;
        lock (Lock) segs = new JsonArray(Segments.Select(s => (JsonNode)new JsonArray(s.Start, s.End, s.Pos)).ToArray());
        var o = new JsonObject
        {
            ["id"] = Id, ["url"] = Url, ["finalUrl"] = FinalUrl, ["subdir"] = Subdir, ["fileName"] = FileName, ["path"] = Path,
            ["status"] = Status, ["size"] = Size, ["received"] = Received, ["speed"] = Math.Round(Speed), ["connections"] = Connections,
            ["resumable"] = Resumable, ["ranges"] = Ranges, ["mime"] = Mime, ["profile"] = Profile, ["startAt"] = StartAt, ["requests"] = Requests,
            ["splits"] = Splits, ["restarts"] = Restarts, ["sha256"] = Sha256Actual, ["sha256Expected"] = Sha256Expected,
            ["error"] = ErrorCode == "" ? null : new JsonObject { ["code"] = ErrorCode, ["message"] = ErrorMessage },
            ["createdAt"] = CreatedAt, ["completedAt"] = CompletedAt == 0 ? null : CompletedAt, ["segments"] = segs,
            ["held"] = HeldBy, ["limitKBps"] = LimitBps / 1024, ["group"] = Group, ["retries"] = Retries, ["server"] = Server, ["notes"] = Notes,
            ["scan"] = ScanResult, ["kind"] = Kind, ["itemsDone"] = ItemsDone, ["itemsTotal"] = ItemsTotal, ["maxConnections"] = MaxConnections,
            ["validators"] = new JsonObject { ["etag"] = Etag != "", ["lastModified"] = LastModified != "" },
        };
        lock (Lock) o["errors"] = new JsonArray(Errors.Select(x => (JsonNode)x).ToArray());
        if (forState)
        {
            o["partPath"] = PartPath; o["referrer"] = Referrer; o["userAgent"] = UserAgent; o["conflict"] = Conflict; o["etag"] = Etag;
            o["lastModified"] = LastModified; o["named"] = Named; o["container"] = Container;
            o["tracks"] = new JsonArray(Tracks.Select(t => (JsonNode)new JsonArray(t.Select(u => (JsonNode)u).ToArray())).ToArray());
            o["trackDone"] = new JsonArray(TrackDone.Select(x => (JsonNode)x).ToArray());
            o["trackBytes"] = new JsonArray(TrackBytes.Select(x => (JsonNode)x).ToArray());
        }
        return o;
    }

    public static Job FromState(JsonObject o)
    {
        string S(string k) => o[k] is JsonValue v && v.TryGetValue<string>(out var x) ? x : "";
        long? L(string k) => o[k] is JsonValue v && v.TryGetValue<long>(out var x) ? x : null;
        bool B(string k) => o[k] is JsonValue v && v.TryGetValue<bool>(out var x) && x;
        var j = new Job
        {
            Id = S("id"), Url = S("url"), FinalUrl = S("finalUrl"), Subdir = S("subdir"), FileName = S("fileName"), Path = S("path"), PartPath = S("partPath"),
            Referrer = S("referrer"), UserAgent = S("userAgent"), Profile = S("profile") is { Length: > 0 } p ? p : "balanced", Conflict = S("conflict") is { Length: > 0 } c ? c : "uniquify",
            Status = S("status"), Mime = S("mime"), Size = L("size"), StartAt = L("startAt"), Received = L("received") ?? 0, CreatedAt = L("createdAt") ?? 0,
            CompletedAt = L("completedAt") ?? 0, Etag = S("etag"), LastModified = S("lastModified"), Sha256Expected = S("sha256Expected"), Sha256Actual = S("sha256"),
            Ranges = B("ranges"), Resumable = B("resumable"), Named = B("named"), MaxConnections = (int)(L("maxConnections") ?? 0), Restarts = (int)(L("restarts") ?? 0),
        };
        if (o["error"] is JsonObject e) { j.ErrorCode = e["code"]?.GetValue<string>() ?? ""; j.ErrorMessage = e["message"]?.GetValue<string>() ?? ""; }
        if (o["segments"] is JsonArray segs)
            foreach (var s in segs.OfType<JsonArray>()) j.Segments.Add(new Seg { Start = s[0]!.GetValue<long>(), End = s[1]!.GetValue<long>(), Pos = s[2]!.GetValue<long>() });
        (j.HeldBy, j.LimitBps, j.Group, j.Retries, j.Server, j.Notes, j.ScanResult) = (S("held"), (L("limitKBps") ?? 0) * 1024, S("group"), (int)(L("retries") ?? 0), S("server"), S("notes"), S("scan"));
        (j.Kind, j.Container, j.ItemsDone, j.ItemsTotal) = (S("kind") is "list" ? "list" : "file", S("container"), (int)(L("itemsDone") ?? 0), (int)(L("itemsTotal") ?? 0));
        if (o["errors"] is JsonArray errs) j.Errors = [.. errs.Select(x => x?.GetValue<string>() ?? "").Where(x => x != "").TakeLast(8)];
        if (o["tracks"] is JsonArray tracks) j.Tracks = [.. tracks.OfType<JsonArray>().Select(t => t.Select(u => u?.GetValue<string>() ?? "").ToList())];
        if (o["trackDone"] is JsonArray td) j.TrackDone = [.. td.Select(x => x?.GetValue<int>() ?? 0)];
        if (o["trackBytes"] is JsonArray tb) j.TrackBytes = [.. tb.Select(x => x?.GetValue<long>() ?? 0)];
        return j;
    }
}

// Token bucket shared by every connection: the limit is enforced on the bytes actually read.
public sealed class RateLimiter
{
    long rate; double tokens; long last = Stopwatch.GetTimestamp();
    readonly object l = new();
    public long Rate { get => rate; set { lock (l) { rate = Math.Max(0, value); tokens = 0; last = Stopwatch.GetTimestamp(); } } }
    public async Task WaitAsync(int n, CancellationToken ct)
    {
        while (true)
        {
            double wait;
            lock (l)
            {
                if (rate <= 0) return;
                var now = Stopwatch.GetTimestamp();
                tokens = Math.Min(rate / 4.0, tokens + rate * (double)(now - last) / Stopwatch.Frequency); // burst of at most 0.25 s
                last = now;
                if (tokens > 0) { tokens -= n; return; } // may go negative: the debt is waited off by the next reads
                wait = -tokens / rate;
            }
            await Task.Delay(TimeSpan.FromSeconds(Math.Clamp(wait, 0.005, 0.25)), ct);
        }
    }
}

public sealed partial class Engine
{
    public const string Version = "1.1.0";
    public readonly string StateFile;
    string root = "";
    // The download folder comes from the install (config.json); the daemon re-reads it, so a new install applies at once.
    public string Root { get => root; set { root = System.IO.Path.GetFullPath(value); Directory.CreateDirectory(root); } }
    public int MaxActive = 3, MaxPerServer = 8;
    public readonly RateLimiter Limiter = new();
    public event Action<Job>? Changed;
    readonly Dictionary<string, Job> jobs = [];
    readonly object gate = new();
    volatile HttpClient http;
    readonly Dictionary<string, SemaphoreSlim> perHost = [];
    volatile bool dirty;

    public Engine(string root, string stateFile)
    {
        Root = root;
        StateFile = stateFile;
        http = BuildClient();
        Load();
    }

    public Job[] All() { lock (gate) return [.. jobs.Values]; }
    public Job? Get(string id) { lock (gate) return jobs.GetValueOrDefault(id); }
    public bool Busy() { lock (gate) return jobs.Values.Any(j => j.Status is "active" or "queued" or "scheduled"); }
    void Touch(Job j) { dirty = true; Changed?.Invoke(j); }

    // ---------- requests from the extension ----------
    public static readonly string[] Profiles = ["balanced", "max", "low"];
    static string Str(JsonObject o, string k) => o[k] is JsonValue v && v.TryGetValue<string>(out var s) ? s : "";
    public Job Add(JsonObject o)
    {
        var url = Str(o, "url");
        if (!Uri.TryCreate(url, UriKind.Absolute, out var u) || (u.Scheme != "http" && u.Scheme != "https")) throw new EngineException("BAD_URL", "Only http and https addresses can be downloaded");
        if (u.UserInfo.Length > 0) throw new EngineException("BAD_URL", "Addresses with a user name or password are refused");
        var id = Str(o, "id") is { Length: > 0 } given ? given : $"n{DateTime.UtcNow.Ticks:x}";
        if (id.Length > 80 || id.Any(ch => !char.IsAsciiLetterOrDigit(ch) && ch != '_' && ch != '-')) throw new EngineException("BAD_ID", "Invalid job id");
        var ua = Str(o, "userAgent").Trim();
        var referrer = Str(o, "referrer");
        var profile = Str(o, "profile");
        var sha = Str(o, "sha256").ToLowerInvariant();
        var j = new Job
        {
            Id = id, Url = u.AbsoluteUri, Subdir = Paths.SafeSubdir(Str(o, "subdir")), FileName = Paths.SafeName(Str(o, "fileName")),
            Referrer = referrer.StartsWith("http", StringComparison.OrdinalIgnoreCase) && referrer.Length < 2048 ? referrer : "",
            UserAgent = ua.Length is > 0 and < 400 && !ua.Contains('\r') && !ua.Contains('\n') ? ua : "",
            Profile = Profiles.Contains(profile) ? profile : "balanced",
            Conflict = Str(o, "conflict") == "overwrite" ? "overwrite" : "uniquify",
            MaxConnections = o["maxConnections"] is JsonValue mc && mc.TryGetValue<int>(out var m) ? Math.Clamp(m, 0, 16) : 0,
            Sha256Expected = sha.Length == 64 && sha.All(Uri.IsHexDigit) ? sha : "",
            StartAt = o["startAt"] is JsonValue v && v.TryGetValue<long>(out var at) && at > DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() ? at : null,
            CreatedAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
        };
        j.Named = j.FileName.Length > 0;
        if (!j.Named) j.FileName = Paths.NameFromUrl(u);
        j.Status = j.StartAt != null ? "scheduled" : "queued";
        j.LimitBps = o["limitKBps"] is JsonValue lim && lim.TryGetValue<long>(out var kb) ? Math.Clamp(kb, 0, 10L << 20) * 1024 : 0;
        j.Group = Str(o, "group") is { Length: > 0 and < 100 } grp ? grp : "";
        // Media segment lists (HLS/DASH, built by the extension from an unencrypted manifest): each URL is checked like the main one.
        if (o["tracks"] is JsonArray tracks)
        {
            j.Tracks = [.. tracks.OfType<JsonArray>().Take(2).Select(t => t.Select(x => x?.GetValue<string>() ?? "").ToList())];
            if (j.Tracks.Count == 0 || j.Tracks.Any(t => t.Count is 0 or > 50000) || j.Tracks.SelectMany(t => t).Any(x => !Uri.TryCreate(Item(x).Url, UriKind.Absolute, out var tu) || tu.Scheme is not ("http" or "https") || tu.UserInfo != "" || x.Length > 8192))
                throw new EngineException("BAD_REQUEST", "The media segment list is empty or has an address that cannot be used");
            j.Kind = "list";
            j.Resumable = true; // whole items are written in order; a resume continues after the last complete one
            j.Container = Str(o, "container") is "ts" or "mp4" or "m4a" or "webm" ? Str(o, "container") : "mp4";
        }
        // Site sign-in for this download only (Basic or Digest, answered when the server asks). Kept in memory, never saved.
        if (o["auth"] is JsonObject auth && Str(auth, "user") is { Length: > 0 and < 256 } user)
        {
            j.Credential = new System.Net.NetworkCredential(user, Str(auth, "password"));
        }
        if (o["headers"] is JsonObject headers && headers.Count > 0) j.Headers = CheckHeaders(headers);
        lock (gate)
        {
            if (jobs.TryGetValue(j.Id, out var old) && old.Status is "active" or "queued" or "scheduled") throw new EngineException("EXISTS", "This download is already in the engine");
            jobs[j.Id] = j;
        }
        Touch(j);
        return j;
    }

    public void Pause(Job j)
    {
        lock (j.Lock)
        {
            var held = j.HeldBy != "";
            j.HeldBy = ""; // the user's pause wins over a quota's: it does not continue by itself
            if (j.Status == "active") { j.StopReason = "pause"; j.Cts?.Cancel(); return; }
            if (j.Status is not ("queued" or "scheduled") && !(held && j.Status == "paused")) return;
            j.Status = "paused";
        }
        Touch(j);
    }
    public void Resume(Job j)
    {
        if (j.Status is not ("paused" or "failed" or "canceled")) return;
        j.ErrorCode = j.ErrorMessage = j.HeldBy = "";
        j.Status = j.StartAt > DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() ? "scheduled" : "queued";
        Touch(j);
    }
    public void Cancel(Job j, bool remove = false)
    {
        lock (j.Lock)
        {
            if (j.Status == "active") { j.StopReason = remove ? "remove" : "cancel"; j.Cts?.Cancel(); return; }
        }
        Discard(j);
        if (remove) { lock (gate) jobs.Remove(j.Id); dirty = true; return; }
        if (j.Status != "completed") j.Status = "canceled";
        Paths.Forget(j);
        Touch(j);
    }
    void Discard(Job j)
    {
        if (j.Status != "completed" && j.PartPath != "") try { File.Delete(j.PartPath); } catch { /* already gone */ }
        if (j.Status != "completed" && j.Kind == "list" && j.Path != "")
            for (var i = 0; i < Math.Max(j.TrackDone.Count, 2); i++) try { File.Delete($"{j.Path}.{j.Id[^Math.Min(8, j.Id.Length)..]}.t{i}.mqpart"); } catch { /* not there */ }
        lock (j.Lock) { j.Segments.Clear(); j.TrackDone.Clear(); j.TrackBytes.Clear(); j.ItemsDone = 0; }
        j.Received = 0;
    }
    // Shows a finished file in Explorer with the file selected. Never opens or runs it.
    public void Reveal(Job j)
    {
        if (j.Status != "completed" || !File.Exists(j.Path) || !Paths.Inside(Root, j.Path)) throw new EngineException("NO_FILE", "The file is not in the engine's folder any more");
        if (OperatingSystem.IsWindows()) Process.Start(new ProcessStartInfo("explorer.exe") { ArgumentList = { $"/select,{j.Path}" }, UseShellExecute = false });
        else Process.Start(new ProcessStartInfo(OperatingSystem.IsMacOS() ? "open" : "xdg-open") { ArgumentList = { System.IO.Path.GetDirectoryName(j.Path)! }, UseShellExecute = false });
    }

    // ---------- scheduler and queue (runs in the daemon, with or without a browser) ----------
    public async Task RunAsync(CancellationToken stop)
    {
        var lastSave = Stopwatch.StartNew();
        while (!stop.IsCancellationRequested)
        {
            var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            List<Job> start = [];
            lock (gate)
            {
                foreach (var j in jobs.Values.Where(j => j.Status == "scheduled" && j.StartAt <= now)) { j.Status = "queued"; dirty = true; }
                var active = jobs.Values.Count(j => j.Status == "active");
                foreach (var j in jobs.Values.Where(j => j.Status == "queued").OrderBy(j => j.CreatedAt))
                {
                    if (active >= MaxActive || QuotaHit != "") break; // nothing new starts while a quota is used up
                    j.Status = "active"; active++; start.Add(j);
                }
            }
            foreach (var j in start) _ = Task.Run(() => RunJob(j));
            foreach (var j in All().Where(j => j.Status == "active")) // progress, twice a second
            {
                var t = Stopwatch.GetTimestamp(); var b = Interlocked.Exchange(ref j.Window, 0);
                if (j.WindowAt > 0) { var rate = b / ((double)(t - j.WindowAt) / Stopwatch.Frequency); j.Speed = j.Speed == 0 ? rate : j.Speed * 0.6 + rate * 0.4; }
                j.WindowAt = t;
                Changed?.Invoke(j);
            }
            CheckQuotas();
            if (dirty && lastSave.ElapsedMilliseconds > 2000) { Save(); lastSave.Restart(); }
            await Task.Delay(500, stop).ContinueWith(_ => { });
        }
        Save();
    }

    public async Task RunJob(Job j)
    {
        j.Cts = new CancellationTokenSource();
        j.StopReason = ""; j.ErrorCode = j.ErrorMessage = "";
        j.Status = "active";
        Touch(j);
        try
        {
            for (var attempt = 0; ; attempt++)
            {
                try { if (j.Kind == "list") await DownloadList(j, j.Cts.Token); else await DownloadOnce(j, j.Cts.Token); break; }
                catch (SourceChangedException) when (attempt < 2) { j.Restarts++; Discard(j); j.Resumable = false; j.Size = null; }
            }
        }
        catch (OperationCanceledException) when (j.Cts.IsCancellationRequested)
        {
            if (j.StopReason == "pause") j.Status = "paused";
            else { Discard(j); j.Status = "canceled"; Paths.Forget(j); if (j.StopReason == "remove") lock (gate) jobs.Remove(j.Id); }
        }
        catch (SourceChangedException e) { Fail(j, "CHANGED", e.Message); }
        catch (EngineException e) { Fail(j, e.Code, e.Message); }
        catch (Exception e) { Fail(j, "FAILED", e.Message); }
        finally
        {
            j.Connections = 0; j.Speed = 0; j.WindowAt = 0;
            if (!j.Resumable && j.Status is "paused" or "failed") Discard(j); // nothing that cannot be verified is kept for later
            Touch(j);
            Save();
        }
    }
    static void Fail(Job j, string code, string message) { j.Status = "failed"; j.ErrorCode = code; j.ErrorMessage = message; }

    HttpRequestMessage Request(Job j, long from, long? to, bool withValidator)
    {
        var req = new HttpRequestMessage(HttpMethod.Get, j.FinalUrl != "" ? j.FinalUrl : j.Url);
        req.Headers.Range = new RangeHeaderValue(from, to);
        req.Headers.UserAgent.ParseAdd(j.UserAgent != "" ? j.UserAgent : $"Mozilla/5.0 (compatible; MarquisDownloadEngine/{Version})");
        if (j.Referrer != "" && Uri.TryCreate(j.Referrer, UriKind.Absolute, out var r)) req.Headers.Referrer = r;
        if (withValidator)
        {
            if (j.Etag != "") req.Headers.IfRange = new RangeConditionHeaderValue(new EntityTagHeaderValue(j.Etag));
            else if (j.LastModified != "" && DateTimeOffset.TryParse(j.LastModified, out var lm)) req.Headers.IfRange = new RangeConditionHeaderValue(lm);
        }
        req.Headers.AcceptEncoding.ParseAdd("identity");
        return req;
    }

    async Task<HttpResponseMessage> Send(Job j, HttpRequestMessage req, CancellationToken ct)
    {
        Interlocked.Increment(ref j.Requests);
        var res = await Exchange(j, req, ct);
        var code = (int)res.StatusCode;
        if (res.IsSuccessStatusCode) return res;
        var retryAfter = res.Headers.RetryAfter?.Delta ?? (res.Headers.RetryAfter?.Date is { } d ? d - DateTimeOffset.UtcNow : null);
        res.Dispose();
        Exception ex = code switch
        {
            401 or 403 or 407 => new EngineException("AUTH", $"The server refused the engine ({code}): the file may need the browser's sign-in, or the link expired"),
            404 or 410 => new EngineException("NOT_FOUND", $"The file is not on the server any more ({code})"),
            416 => new SourceChangedException(),
            429 or 503 => new HttpRequestException($"The server asked to slow down ({code})", null, res.StatusCode),
            _ => new HttpRequestException($"The server answered {code}", null, res.StatusCode),
        };
        if (retryAfter is { } ra && ra > TimeSpan.Zero) ex.Data["retryAfter"] = ra;
        throw ex;
    }

    // The first request of a download, retried like any other (busy servers, dropped connections), honouring Retry-After.
    async Task<HttpResponseMessage> SendRetry(Job j, Func<HttpRequestMessage> make, CancellationToken ct)
    {
        for (var tries = 0; ; tries++)
        {
            try { return await Send(j, make(), ct); }
            catch (Exception e) when ((e is HttpRequestException or IOException or TimeoutException || e is TaskCanceledException && !ct.IsCancellationRequested) && tries < Retries)
            {
                Note(j, e.Message);
                await Task.Delay(Backoff(tries, e), ct);
            }
        }
    }
    TimeSpan Backoff(int tries, Exception e)
    {
        var ms = Math.Min(30000, RetryDelayMs * Math.Pow(2, tries)) * (0.75 + Random.Shared.NextDouble() / 2);
        if (e.Data["retryAfter"] is TimeSpan ra && ra.TotalMilliseconds > ms) ms = Math.Min(ra.TotalMilliseconds, 120000);
        return TimeSpan.FromMilliseconds(ms);
    }

    sealed class Run(Job job, Microsoft.Win32.SafeHandles.SafeFileHandle file, CancellationToken ct)
    {
        public readonly Job Job = job;
        public readonly Microsoft.Win32.SafeHandles.SafeFileHandle File = file;
        public readonly CancellationToken Ct = ct;
        public long Window;
        public int Cap, Workers;
        public volatile bool Frozen;
        public readonly List<Task> Tasks = [];
    }

    async Task DownloadOnce(Job j, CancellationToken ct)
    {
        var resuming = j.Resumable && j.Size > 0 && j.Segments.Count > 0 && j.PartPath != "" && File.Exists(j.PartPath) && new FileInfo(j.PartPath).Length == j.Size;
        HttpResponseMessage first;
        Seg firstSeg;
        if (resuming)
        {
            Seg? next;
            lock (j.Lock) next = j.Segments.Where(s => s.Left > 0).OrderBy(s => s.Pos).FirstOrDefault();
            if (next == null) { await Finish(j, ct); return; }
            first = await SendRetry(j, () => Request(j, next.Pos, next.End, true), ct);
            if (first.StatusCode != HttpStatusCode.PartialContent || !RangeMatches(first, next.Pos, j.Size)) { first.Dispose(); throw new SourceChangedException(); }
            firstSeg = next;
        }
        else
        {
            Discard(j);
            first = await SendRetry(j, () => Request(j, 0, null, false), ct);
            j.FinalUrl = first.RequestMessage?.RequestUri?.AbsoluteUri ?? j.Url;
            if (!Uri.TryCreate(j.FinalUrl, UriKind.Absolute, out var fu) || (fu.Scheme != "http" && fu.Scheme != "https")) { first.Dispose(); throw new EngineException("BAD_URL", "Redirected to an unsupported address"); }
            var cr = first.Content.Headers.ContentRange;
            j.Ranges = first.StatusCode == HttpStatusCode.PartialContent && cr?.Length > 0 && cr.From == 0;
            j.Size = j.Ranges ? cr!.Length : first.Content.Headers.ContentLength;
            var etag = first.Headers.ETag;
            j.Etag = etag != null && !etag.IsWeak ? etag.Tag : "";
            j.LastModified = first.Content.Headers.LastModified?.ToString("R") ?? "";
            j.Resumable = j.Ranges && (j.Etag != "" || j.LastModified != "");
            j.Mime = first.Content.Headers.ContentType?.MediaType ?? "";
            // What the server said, for the progress view: status, range support, validators, server software.
            j.Server = string.Join(" · ", new[] { $"HTTP {(int)first.StatusCode}", j.Ranges ? "ranges" : "no ranges", j.Etag != "" ? "strong ETag" : etag != null ? "weak ETag (not used)" : "no ETag",
                j.LastModified != "" ? "Last-Modified" : "", first.Headers.Server.ToString() }.Where(x => x != ""));
            if (!j.Named)
            {
                var cd = first.Content.Headers.ContentDisposition;
                var name = Paths.SafeName((cd?.FileNameStar ?? cd?.FileName ?? "").Trim('"'));
                j.FileName = name != "" ? name : Paths.NameFromUrl(fu);
            }
            var dir = Paths.Resolve(Root, j.Subdir);
            Directory.CreateDirectory(dir);
            j.Path = System.IO.Path.Combine(dir, j.FileName);
            j.PartPath = System.IO.Path.Combine(dir, $"{j.FileName}.{j.Id[^Math.Min(8, j.Id.Length)..]}.mqpart");
            using (var fs = new FileStream(j.PartPath, FileMode.Create, FileAccess.Write, FileShare.Read)) if (j.Ranges && j.Size > 0) fs.SetLength(j.Size.Value);
            lock (j.Lock) j.Segments = [new Seg { Start = 0, End = j.Size > 0 ? j.Size.Value - 1 : long.MaxValue, Pos = 0 }];
            firstSeg = j.Segments[0];
            Touch(j);
        }
        using (var file = File.OpenHandle(j.PartPath, FileMode.Open, FileAccess.ReadWrite, FileShare.Read, FileOptions.Asynchronous))
        using (var stop = CancellationTokenSource.CreateLinkedTokenSource(ct))
        {
            // Any connection that fails after its own retries stops the others; the saved segments allow a resume.
            var run = new Run(j, file, stop.Token) { Cap = Cap(j) };
            lock (j.Lock) firstSeg.Owned = true;
            lock (run.Tasks) run.Tasks.Add(Worker(run, firstSeg, first));
            var controller = j.Ranges && j.Size > MinSplit(j) * 2 ? Control(run) : Task.CompletedTask;
            Exception? error = null;
            while (true)
            {
                Task[] pending;
                lock (run.Tasks) pending = [.. run.Tasks.Where(t => !t.IsCompleted)];
                if (pending.Length == 0) break;
                var done = await Task.WhenAny(pending);
                if (done.IsFaulted || done.IsCanceled) { error ??= done.Exception?.InnerException ?? new OperationCanceledException(); stop.Cancel(); }
            }
            stop.Cancel();
            await controller;
            ct.ThrowIfCancellationRequested();
            if (error != null) System.Runtime.ExceptionServices.ExceptionDispatchInfo.Throw(error);
            lock (j.Lock) if (j.Segments.Any(s => s.Left > 0 && s.End != long.MaxValue)) throw new EngineException("INCOMPLETE", "The download stopped before the end of the file");
        }
        await Finish(j, ct);
    }

    static bool RangeMatches(HttpResponseMessage r, long from, long? size) => r.Content.Headers.ContentRange is { } cr && cr.From == from && (size == null || cr.Length == size);
    long MinSplit(Job j) => (j.Profile == "max" ? SegmentKB / 2 : SegmentKB) * 1024L;
    int Cap(Job j)
    {
        var cap = j.Profile switch { "max" => 16, "low" => 1, _ => 4 };
        if (j.MaxConnections > 0) cap = Math.Min(cap, j.MaxConnections);
        return Math.Max(1, Math.Min(cap, ServerCap(new Uri(j.FinalUrl != "" ? j.FinalUrl : j.Url).Host)));
    }

    // Adds a connection while the last one paid off (>= 10 % more throughput), never past the cap.
    async Task Control(Run run)
    {
        double lastRate = 0; var added = false;
        var sw = Stopwatch.StartNew();
        while (!run.Ct.IsCancellationRequested)
        {
            await Task.Delay(1500, run.Ct).ContinueWith(_ => { });
            int alive;
            lock (run.Tasks) alive = run.Tasks.Count(t => !t.IsCompleted);
            if (alive == 0 || run.Ct.IsCancellationRequested) return;
            var rate = Interlocked.Exchange(ref run.Window, 0) / sw.Elapsed.TotalSeconds; sw.Restart();
            if (run.Frozen) continue;
            if (added && rate < lastRate * 1.10) { run.Frozen = true; continue; } // the last connection did not help: stop adding
            added = false;
            if (run.Workers < run.Cap)
            {
                var seg = Split(run.Job);
                if (seg != null) { lock (run.Tasks) run.Tasks.Add(Worker(run, seg, null)); added = true; }
            }
            lastRate = rate;
        }
    }

    // An unread part (left by a connection that stopped, or saved for a resume) is taken whole; otherwise the largest
    // part still being read is halved and the new half starts where the old one will now end.
    Seg? Split(Job j)
    {
        lock (j.Lock)
        {
            var orphan = j.Segments.Where(s => !s.Owned && s.Left > 0).OrderBy(s => s.Pos).FirstOrDefault();
            if (orphan != null) { orphan.Owned = true; return orphan; }
            var min = MinSplit(j);
            var big = j.Segments.Where(s => s.End != long.MaxValue && s.Left >= 2 * min).OrderByDescending(s => s.Left).FirstOrDefault();
            if (big == null) return null;
            var mid = big.Pos + big.Left / 2;
            var seg = new Seg { Start = mid, End = big.End, Pos = mid, Owned = true };
            big.End = mid - 1;
            j.Segments.Add(seg);
            j.Splits++;
            return seg;
        }
    }

    SemaphoreSlim HostGate(Job j)
    {
        var host = new Uri(j.FinalUrl != "" ? j.FinalUrl : j.Url).Host;
        lock (perHost) return perHost.TryGetValue(host, out var s) ? s : perHost[host] = new SemaphoreSlim(ServerCap(host), ServerCap(host)); // shortcut: a changed per-server cap applies to hosts not yet contacted
    }

    async Task Worker(Run run, Seg seg, HttpResponseMessage? res)
    {
        var j = run.Job;
        var hostGate = HostGate(j);
        try { await hostGate.WaitAsync(run.Ct); await EnterConnection(run.Ct); }
        catch { res?.Dispose(); lock (j.Lock) seg.Owned = false; throw; }
        Interlocked.Increment(ref run.Workers);
        j.Connections = run.Workers;
        try
        {
            while (true)
            {
                var tries = 0;
                while (seg.Left > 0)
                {
                    try
                    {
                        if (res == null)
                        {
                            res = await Send(j, Request(j, seg.Pos, seg.End == long.MaxValue ? null : seg.End, true), run.Ct);
                            if (res.StatusCode != HttpStatusCode.PartialContent || !RangeMatches(res, seg.Pos, j.Size))
                            {
                                // A server without ranges can only start over at 0 (handled below); anything else means a different file.
                                if (!(j.Ranges == false && seg.Pos == 0 && res.StatusCode == HttpStatusCode.OK)) { res.Dispose(); res = null; throw new SourceChangedException(); }
                            }
                        }
                        await Pump(run, seg, res);
                        res.Dispose(); res = null;
                        tries = 0;
                    }
                    catch (Exception e) when (e is not SourceChangedException and not EngineException && !run.Ct.IsCancellationRequested)
                    {
                        res?.Dispose(); res = null;
                        if (!j.Ranges && seg.Pos > 0) lock (j.Lock) { j.Received -= seg.Pos; seg.Pos = 0; } // no ranges: only a restart from 0 is correct
                        Note(j, e.Message);
                        if (++tries > Retries) throw new EngineException("NETWORK", e.Message);
                        if (e is HttpRequestException { StatusCode: HttpStatusCode.TooManyRequests or HttpStatusCode.ServiceUnavailable })
                        {
                            run.Cap = Math.Max(1, Math.Min(run.Cap, run.Workers - 1)); run.Frozen = true;
                            if (run.Workers > 1) return; // this connection goes away; its unread part is taken by another (Split)
                        }
                        await Task.Delay(Backoff(tries - 1, e), run.Ct);
                    }
                }
                lock (j.Lock) seg.Owned = false;
                if (run.Workers > run.Cap) return;
                var next = Split(j); // finished: take an unread part, or half of the largest one still being read
                if (next == null) return;
                seg = next;
            }
        }
        finally
        {
            res?.Dispose();
            lock (j.Lock) seg.Owned = false;
            Interlocked.Decrement(ref run.Workers);
            j.Connections = run.Workers;
            hostGate.Release();
            LeaveConnection();
        }
    }

    async Task Pump(Run run, Seg seg, HttpResponseMessage res)
    {
        var j = run.Job;
        var buf = ArrayPool<byte>.Shared.Rent(64 * 1024);
        try
        {
            await using var stream = await res.Content.ReadAsStreamAsync(run.Ct);
            while (true)
            {
                int want;
                lock (j.Lock) { if (seg.Left <= 0) return; want = (int)Math.Min(buf.Length, seg.Left); }
                int n;
                using (var timeout = CancellationTokenSource.CreateLinkedTokenSource(run.Ct))
                {
                    timeout.CancelAfter(TimeSpan.FromSeconds(ReadTimeoutS));
                    try { n = await stream.ReadAsync(buf.AsMemory(0, want), timeout.Token); }
                    catch (OperationCanceledException) when (!run.Ct.IsCancellationRequested) { throw new TimeoutException($"No data for {ReadTimeoutS} seconds"); }
                }
                if (n == 0)
                {
                    lock (j.Lock) if (seg.End == long.MaxValue) { seg.End = seg.Pos - 1; j.Size = j.Received; return; } // unknown size: the end of the stream is the end
                    throw new IOException("The connection closed before the end of its part");
                }
                await Throttle(j, new Uri(j.FinalUrl != "" ? j.FinalUrl : j.Url).Host, n, run.Ct);
                long at;
                lock (j.Lock) { if (seg.Left <= 0) return; n = (int)Math.Min(n, seg.Left); at = seg.Pos; } // the part may have been split meanwhile
                await RandomAccess.WriteAsync(run.File, buf.AsMemory(0, n), at, run.Ct);
                lock (j.Lock) { seg.Pos += n; j.Received += n; }
                Interlocked.Add(ref run.Window, n);
                Interlocked.Add(ref j.Window, n);
            }
        }
        finally { ArrayPool<byte>.Shared.Return(buf); }
    }

    async Task Finish(Job j, CancellationToken ct)
    {
        var len = new FileInfo(j.PartPath).Length;
        if (j.Size is long size && len != size) throw new EngineException("SIZE", $"Saved {len} bytes, the server announced {size}");
        j.Size = len; j.Received = len;
        await using (var fs = new FileStream(j.PartPath, FileMode.Open, FileAccess.Read, FileShare.Read, 1 << 20, FileOptions.SequentialScan))
            j.Sha256Actual = Convert.ToHexStringLower(await SHA256.HashDataAsync(fs, ct));
        if (j.Sha256Expected != "" && j.Sha256Expected != j.Sha256Actual)
        {
            j.Resumable = true; // keeps the data (the finally block only discards unverifiable partial files)
            throw new EngineException("CHECKSUM", $"SHA-256 does not match the expected value; the data was kept as {System.IO.Path.GetFileName(j.PartPath)}");
        }
        var target = j.Conflict == "overwrite" ? j.Path : Paths.Unique(j.Path);
        File.Move(j.PartPath, target, j.Conflict == "overwrite");
        j.Path = target;
        await ScanFile(j);
        j.Path = target; j.FileName = System.IO.Path.GetFileName(target);
        j.Status = "completed"; j.CompletedAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        Paths.Forget(j);
        lock (j.Lock) j.Segments.Clear();
    }

    // ---------- persistence ----------
    void Load()
    {
        if (!File.Exists(StateFile)) return;
        try
        {
            var root = JsonNode.Parse(File.ReadAllText(StateFile)) as JsonObject;
            if (root?["settings"] is JsonObject s) ApplySettings(s);
            foreach (var o in (root?["jobs"] as JsonArray ?? []).OfType<JsonObject>())
            {
                var j = Job.FromState(o);
                if (j.Id == "") continue;
                if (j.Status == "active") { j.Status = "queued"; if (!j.Resumable) Discard(j); } // interrupted: continue only what can be verified
                if (j.Status is "completed" or "canceled") Paths.Forget(j); // state written by older versions kept signed addresses
                jobs[j.Id] = j;
            }
        }
        catch (Exception e) { Console.Error.WriteLine($"State file unreadable, starting empty: {e.Message}"); }
    }
    readonly object saveLock = new();
    public Func<bool>? Installed; // the daemon stops writing its list once it was uninstalled
    public void Save()
    {
        if (Installed?.Invoke() == false) return;
        lock (saveLock)
        {
            dirty = false;
            var root = new JsonObject { ["version"] = 1, ["settings"] = Settings(), ["jobs"] = new JsonArray(All().Select(j => (JsonNode)j.ToJson(true)).ToArray()) };
            var tmp = StateFile + ".tmp";
            Directory.CreateDirectory(System.IO.Path.GetDirectoryName(StateFile)!);
            File.WriteAllText(tmp, root.ToJsonString());
            File.Move(tmp, StateFile, true);
        }
    }
    public JsonObject Settings()
    {
        var o = MoreSettings();
        o["maxActive"] = MaxActive; o["maxPerServer"] = MaxPerServer; o["limitKBps"] = Limiter.Rate / 1024;
        return o;
    }
    public void ApplySettings(JsonObject s)
    {
        if (s["maxActive"] is JsonValue a && a.TryGetValue<int>(out var ma)) MaxActive = Math.Clamp(ma, 1, 10);
        if (s["maxPerServer"] is JsonValue p && p.TryGetValue<int>(out var mp)) MaxPerServer = Math.Clamp(mp, 1, 16);
        if (s["limitKBps"] is JsonValue l && l.TryGetValue<long>(out var kb)) Limiter.Rate = Math.Clamp(kb, 0, 10L * 1024 * 1024) * 1024;
        ApplyMoreSettings(s);
        dirty = true;
    }
}

// File names and folders: the engine writes only below its root folder.
public static class Paths
{
    static readonly HashSet<string> Reserved = ["CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9"];
    public static string SafeName(string name, int max = 150)
    {
        var s = new string(name.Select(c => c < 32 || "<>:\"/\\|?*".Contains(c) ? '_' : c).ToArray()).Trim().Trim('.').Trim();
        if (s == "") return "";
        var ext = System.IO.Path.GetExtension(s);
        if (ext.Length > 11) ext = "";
        var stem = s[..^ext.Length];
        if (Reserved.Contains(stem.ToUpperInvariant())) stem = "_" + stem;
        if (stem.Length + ext.Length > max) stem = stem[..Math.Max(1, max - ext.Length)];
        return stem + ext;
    }
    public static string SafeSubdir(string path) => string.Join('/', path.Split('/', '\\').Where(p => !(p.Trim().Length == 2 && p.Trim()[1] == ':'))
        .Select(p => SafeName(p, 60)).Where(p => p != "" && p != "." && p != "..").Take(8));
    public static string NameFromUrl(Uri u)
    {
        var last = Uri.UnescapeDataString(u.AbsolutePath.Split('/').LastOrDefault(x => x != "") ?? "");
        var n = SafeName(last);
        return n != "" ? n : SafeName(u.Host) is { Length: > 0 } h ? h : "download";
    }
    public static bool Inside(string root, string path)
    {
        var full = System.IO.Path.GetFullPath(path);
        var r = System.IO.Path.GetFullPath(root).TrimEnd(System.IO.Path.DirectorySeparatorChar) + System.IO.Path.DirectorySeparatorChar;
        return full.StartsWith(r, OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal);
    }
    public static string Resolve(string root, string subdir)
    {
        var dir = System.IO.Path.GetFullPath(System.IO.Path.Combine(root, subdir.Replace('/', System.IO.Path.DirectorySeparatorChar)));
        if (!string.Equals(dir.TrimEnd(System.IO.Path.DirectorySeparatorChar), System.IO.Path.GetFullPath(root).TrimEnd(System.IO.Path.DirectorySeparatorChar), StringComparison.OrdinalIgnoreCase) && !Inside(root, dir))
            throw new EngineException("BAD_PATH", "The folder is outside the engine's download folder");
        return dir;
    }
    // Privacy: a finished or cancelled job keeps no credentials, tokens or signatures in its addresses (the same
    // parameter list as DownloadCore.redactUrl in the extension). Running, paused and failed jobs keep the transfer
    // address until they end, because resuming or retrying needs it.
    static readonly System.Text.RegularExpressions.Regex Secret = new("^(token|access_token|id_token|refresh_token|auth|authorization|key|apikey|api_key|sig|signature|password|pass|secret|session|sessionid|sid|policy|key-pair-id|hmac|x-amz-[a-z-]+|x-goog-[a-z-]+|se|sp|sv|sr|st|skoid|sktid|hdnea|hdnts|hdntl|jwt|ticket|wmsauthsign|auth_key|auth_token|x-oss-[a-z-]+|x-cos-[a-z-]+|code)$", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
    public static string Redact(string url)
    {
        if (!Uri.TryCreate(url, UriKind.Absolute, out var u)) return "";
        var keep = u.Query.TrimStart('?').Split('&', StringSplitOptions.RemoveEmptyEntries)
            .Where(p => !Secret.IsMatch(Uri.UnescapeDataString(p.Split('=')[0])));
        var b = new UriBuilder(u) { UserName = "", Password = "", Query = string.Join('&', keep) };
        return b.Uri.AbsoluteUri;
    }
    // A download that ended keeps no signed addresses (its own, its stream's parts) and no sign-in.
    public static void Forget(Job j) { j.Tracks = []; j.Credential = null; j.Headers = null; j.Client = null; j.Url = Redact(j.Url); j.FinalUrl = j.FinalUrl == "" ? "" : Redact(j.FinalUrl); j.Referrer = j.Referrer == "" ? "" : Redact(j.Referrer); }

    public static string Unique(string path)
    {
        if (!File.Exists(path)) return path;
        var dir = System.IO.Path.GetDirectoryName(path)!; var stem = System.IO.Path.GetFileNameWithoutExtension(path); var ext = System.IO.Path.GetExtension(path);
        for (var i = 1; ; i++) { var p = System.IO.Path.Combine(dir, $"{stem} ({i}){ext}"); if (!File.Exists(p)) return p; }
    }
}
