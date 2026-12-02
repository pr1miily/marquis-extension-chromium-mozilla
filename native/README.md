# Marquis Download Engine

The optional desktop companion of the Marquis Download Manager. The extension works without it (downloads then use
the browser's own download system). With it, Marquis can download one file over several connections where the server
allows it, resume only when the server proves the file is unchanged, enforce a real speed limit, and run scheduled
downloads while the browser is closed.

C# on .NET 10, no third-party packages. Source: `engine/Engine.cs` (downloads), `engine/Program.cs` (modes, host,
install). Tests: `test/engine_test.mjs` (engine alone), `tools/shield-poc/e2e_native.mjs` (extension + engine).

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
| `{ cmd: 'hello' }` | `version, protocol: 1, root, settings, capabilities { segmented, resume, bandwidth, scheduler, checksum, reveal }` |
| `{ cmd: 'add', job: { id, url, fileName?, subdir?, profile?, maxConnections?, startAt?, sha256?, referrer?, conflict?, userAgent? } }` | `job` |
| `{ cmd: 'pause' \| 'resume' \| 'cancel' \| 'remove' \| 'reveal', jobId }` | |
| `{ cmd: 'list' }` | `jobs` (newest 500) |
| `{ cmd: 'settings', settings: { limitKBps?, maxActive?, maxPerServer? } }` | `settings` |

Events: `{ event: 'job', job }` on every change and twice a second while a download runs. Engine job fields: `id,
status (queued|scheduled|active|paused|completed|failed|canceled), url, finalUrl, fileName, path, size, received,
speed, connections, ranges, resumable, segments [[start, end, pos]], requests, splits, restarts, sha256,
sha256Expected, startAt, error { code, message }`. Error codes: `AUTH` (refused: the extension falls back to the
browser), `NOT_FOUND`, `NETWORK`, `CHANGED`, `CHECKSUM`, `SIZE`, `INCOMPLETE`, `BAD_URL`, `BAD_PATH`.

## Rules

- http and https only; addresses with a user name or password are refused; no cookies, no stored credentials.
- Files are written only below the download folder (sub-folders are cleaned; `..`, drives and rooted paths are dropped).
- Resume only with a strong ETag or Last-Modified, sent as If-Range; a 200 answer means the file changed and the
  download restarts from zero. Without validators an interruption restarts from zero.
- More connections are added only while each one raises throughput by 10 % or more; 429/503 lower the cap.
- `reveal` shows a finished file in Explorer. The engine never opens or runs a downloaded file.
