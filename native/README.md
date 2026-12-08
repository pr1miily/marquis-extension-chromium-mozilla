# Marquis Download Engine

The optional desktop companion of My Downloads in Marquis of Meow'An. The extension works without it (downloads then use
the browser's own download system). With it, Marquis can download one file over several connections where the server
allows it, resume only when the server proves the file is unchanged, enforce a real speed limit, and run scheduled
downloads while the browser is closed.

C# on .NET 10, no third-party packages. Source: `engine/Engine.cs` (downloads), `engine/EngineMore.cs` (limits,
quotas, proxy and sign-in, media segment lists, virus scan), `engine/Program.cs` (modes, host, install). Tests:
`test/engine_test.mjs` (engine alone), `tools/shield-poc/e2e_native.mjs` and `e2e_v2_native.mjs` (extension + engine),
`e2e_join.mjs` (joining real video and audio with FFmpeg).

## Build

```
dotnet build native/engine -c Release -o dist/native/engine
```

That is a framework-dependent build: it needs the .NET 10 runtime and runs as `dotnet MarquisDownloadEngine.dll`.
A single self-contained executable (no runtime needed) is `dotnet publish native/engine -c Release -r win-x64
-p:PublishAot=true -o dist/native/engine-aot` (needs Visual Studio's C++ tools; `vswhere.exe` must be on PATH). Unsigned
executables may be blocked by device policy (Smart App Control, Defender ASR "prevalence" rule); the framework-dependent
build avoids that because the signed `dotnet.exe` runs it.

## Install (current Windows user only, no administrator rights)

```
dotnet dist/native/engine/MarquisDownloadEngine.dll install --chrome-id <extension id>   # Chrome, Edge, Brave, Opera, Vivaldi, Chromium
dotnet dist/native/engine/MarquisDownloadEngine.dll install --firefox                    # Firefox (@marquis-of-meowan)
    [--root <download folder>]   default %USERPROFILE%\Downloads\Marquis
    [--autostart]                start the engine at sign-in, so pending and scheduled downloads continue after a restart
dotnet dist/native/engine/MarquisDownloadEngine.dll status
dotnet dist/native/engine/MarquisDownloadEngine.dll uninstall                              # removes every registration; files stay
```

`install` writes, under `%LOCALAPPDATA%\Marquis\DownloadEngine\`: `config.json` (download folder, allowed extension
ids), `chromium-host.json` / `firefox-host.json` (host manifests, host name `com.marquis.download_engine`) and, for the
framework-dependent build, `marquis-download-engine.cmd` (browsers start hosts through `cmd.exe` on Windows). It points
these registry keys (HKCU) at the manifests: `Software\Google\Chrome`, `Software\Microsoft\Edge`,
`Software\BraveSoftware\Brave-Browser`, `Software\Chromium`, `Software\Vivaldi` and `Software\Mozilla`, each
`\NativeMessagingHosts\com.marquis.download_engine`. Opera reads the Chrome key. The extension id of a store install
is fixed; an unpacked copy has its own id (shown in the Download Manager's Settings, with the exact command).

Linux and macOS: the engine code is portable, but registration is not automated yet. The host manifest goes to
`~/.config/google-chrome/NativeMessagingHosts/` (Chrome), `~/.mozilla/native-messaging-hosts/` (Firefox) or
`~/Library/Application Support/Google/Chrome/NativeMessagingHosts/` (macOS Chrome), with `path` pointing at a script
that runs `dotnet MarquisDownloadEngine.dll "$@"`.

## How it runs

The browser starts the launcher for each connection. That process only checks the caller (the extension id must be
in `config.json`), starts the engine daemon if needed, and copies messages both ways over a named pipe that only the
same Windows user can open (`PipeOptions.CurrentUserOnly`). The daemon (`serve`) owns the downloads and the scheduler:
it leaves the browser's process group (`CREATE_BREAKAWAY_FROM_JOB` when allowed), keeps running while a browser is
connected or any download is queued, running or scheduled, and quits 60 seconds after that. Its list is
`%LOCALAPPDATA%\Marquis\DownloadEngine\jobs.json` (written atomically every 2 s while something changes).

## Protocol 1

Frames: 4-byte little-endian length + UTF-8 JSON (Native Messaging; the same on the pipe). Requests carry an `id`; the
reply has the same `id` and `ok`, plus `error` and `code` on failure.

| Request | Reply |
|---|---|
| `{ cmd: 'hello' }` | `version, protocol: 1, root, settings, capabilities { segmented, resume, bandwidth, scheduler, checksum, reveal, proxy, auth: 'basic,digest', quotas, segmentLists, ffmpeg, defender }` |
| `{ cmd: 'add', job: { id, url, fileName?, subdir?, profile?, maxConnections?, startAt?, sha256?, referrer?, conflict?, userAgent?, limitKBps?, group?, auth?: { user, password }, headers?: { name: value }, tracks?: [[url…], [url…]], container?: 'mp4'\|'ts' } }` | `job` |
| `{ cmd: 'pause' \| 'resume' \| 'cancel' \| 'remove' \| 'reveal', jobId }` | |
| `{ cmd: 'list' }` | `jobs` (newest 500) |
| `{ cmd: 'settings', settings: { … } }` (any subset, see below) | `settings` (the values in force; never a password) |

Settings: `limitKBps` (all downloads), `maxActive`, `maxPerServer`, `maxConnections` (per file, 1–128), `retries`
(0–20), `retryDelayMs` (first retry; doubles with jitter up to 60 s; `Retry-After` wins), `connectTimeoutS`,
`readTimeoutS`, `segmentKB` (smallest part), `servers { host: { maxConnections, limitKBps } }`, `groups { name: KBps }`
(queue limits: a job's `group`), `quotas [{ mb, seconds }]` (rolling windows up to one day), `proxyMode`
(`system`\|`none`\|`http`\|`socks5`), `proxyHost`, `proxyPort`, `proxyUser` + `proxyPassword` (only sent when the user
types it; kept in memory, never written), `scan` (`none`\|`defender`), `ffmpegPath` (accepted only if that file exists,
is named ffmpeg / ffmpeg.exe, and is neither in the download folder nor on a network share).

`tracks` makes a segment-list job (HLS media playlists, DASH representations): at most two tracks (video, audio) of at
most 50,000 http(s) items; an item `"from-to address"` is a byte range of a larger file (refused with `RANGE` when the
server ignores ranges). Items are fetched up to six at a time and written strictly in order, so a stopped job
continues at the first unwritten item. With an FFmpeg path, two tracks are joined with `-c copy` (no re-encoding);
without it, or when joining fails, they are saved side by side as `<name>.video.<ext>` and `<name>.audio.<ext>`. The
format is read from the first bytes and given to FFmpeg, which may open local files only. Item addresses are kept only
until the job ends.

Events: `{ event: 'job', job }` on every change and twice a second while a download runs. Engine job fields: `id,
status (queued|scheduled|active|paused|completed|failed|canceled), url, finalUrl, fileName, path, size, received,
speed, connections, maxConnections, ranges, resumable, validators { etag, lastModified }, segments [[start, end,
pos]], requests, splits, restarts, retries, errors (last 8, timed), server (status, ranges, validators), notes, held
('quota' while a quota holds it), limitKBps, group, kind (file|list), itemsDone, itemsTotal, scan, sha256,
sha256Expected, startAt, error { code, message }`. Error codes: `AUTH` (refused: the extension falls back to the
browser), `NOT_FOUND`, `NETWORK`, `CHANGED`, `CHECKSUM`, `SIZE`, `INCOMPLETE`, `TOO_LARGE` (one media item over
512 MB), `RANGE`, `GONE` (a finished stream's addresses were removed: choose it again), `BAD_URL`, `BAD_PATH`, `BAD_REQUEST`, `NO_JOB`.

## Rules

- http and https only; addresses with a user name or password are refused; no cookies, no stored credentials. Site
  and proxy passwords (Basic, Digest) and extra request headers live only in the engine's memory: never in `jobs.json`,
  events or logs. Extra headers go only to the site of the download's own address, never to one it redirects to.
- Finished and cancelled jobs keep only a redacted address in `jobs.json` (sign-in tokens, signatures and secrets
  removed); older lists are cleaned the same way when loaded.
- A quota pauses engine downloads (`held: 'quota'`) and continues them when its window allows.
- The optional Microsoft Defender scan runs `MpCmdRun.exe -Scan -ScanType 3 -File <file> -DisableRemediation` after a
  download finishes and reports the result; Marquis removes nothing.
- Files are written only below the download folder (sub-folders are cleaned; `..`, drives and rooted paths are dropped).
- Resume only with a strong ETag or Last-Modified, sent as If-Range; a 200 answer means the file changed and the
  download restarts from zero. Without validators an interruption restarts from zero.
- More connections are added only while each one raises throughput by 10 % or more; 429/503 lower the cap. Network
  errors and 5xx answers are retried (setting `retries`), honouring `Retry-After`.
- `reveal` shows a finished file in Explorer. The engine never opens or runs a downloaded file.
