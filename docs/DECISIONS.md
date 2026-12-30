# Decisions

Notable calls, newest last. Each entry says what was decided, why, and what would make us revisit it. "Open" means Melih still has to confirm.

## D-001 · 2026-12-13 · npm as the package manager

npm (the version that ships with the installed Node 26). electron-builder and native modules such as better-sqlite3 behave most predictably with npm's flat `node_modules`; pnpm needs extra hoisting configuration for packaging. Revisit only if install times become a problem.

## D-002 · 2026-12-13 · One branch per milestone; `main` holds approved milestones

Each milestone is built on its own branch (`m0-spike-scaffold`, `m1-now-playing`, ...) and committed there. After Melih's go-ahead the branch is fast-forwarded into `main`, so `main` only ever contains work he has seen. M0 was merged on 2026-12-13, which created `main`.

## D-003 · 2026-12-13 · TypeScript 6.0, not 7

typescript-eslint 8.75 declares `typescript >=4.8.4 <6.1.0`, so type-aware linting does not run on TypeScript 7 yet. Pinned to the 6.0 line. Revisit when typescript-eslint supports 7.

## D-004 · 2026-12-13 · Placeholder bundle ID `dev.placeholder.klip` (closed by D-028)

YouTube requires embeds from desktop apps to send `Referer: https://<app id>`, where the app ID is the OS-registered identifier (the macOS bundle ID). The name "Klip" is a working title, so the bundle ID is a placeholder defined in one place. It deliberately contains no personal identifier, because it is sent to YouTube with every embed request. Melih picks the real one (naming is his call); a common choice for an open-source app without its own domain is `io.github.<username>.<app>`.

Closed on 2026-12-13: Melih chose the name and the bundle ID (D-028). This entry is left as it was written.

## D-005 · 2026-12-13 · The UI and YouTube's code live in two separate pages

The window loads `vibes://app`: our React UI. It has the IPC bridge and runs no remote code. That page frames `vibes://player`, a small page of ours (the "player host") that loads YouTube's IFrame API script and owns the player. The two are different origins, so YouTube's script, which is remote code that changes without notice, cannot reach the UI's DOM or `window.vibes`. They talk through a typed `postMessage` protocol (`src/shared/player-protocol.ts`) that both sides validate. The preload runs only in the top frame, and the main process accepts IPC only from the top frame of the UI origin.

Why: the brief asks for a strict CSP, and the IFrame API needs `script-src https://www.youtube.com`. Allowing that on the page that owns the bridge would give a third-party script the same powers as our UI. Checked in the spike: a script in the inner page gets a `SecurityError` when it touches the parent's document.

Cost: one extra frame and one message hop per command. Revisit if YouTube stops allowing an embed inside a nested frame (it already knows: the widget API sends our ancestor origin along as `aorigins`).

## D-006 · 2026-12-13 · Pages are served from a custom scheme, `vibes://`

The brief offered two ways around YouTube's Error 153: serve the renderer from `http://127.0.0.1:<port>`, or set the Referer with `session.webRequest`. We do the second (D-008) and serve our pages from a privileged custom scheme with `session.protocol.handle`.

- No listening socket. A loopback server can be reached by every local process and by any page in the user's browser.
- Stable origins (`vibes://app`, `vibes://player`) that do not depend on a free port, a secure context, and CSP delivered as real response headers.
- A loopback page's own Referer is `http://127.0.0.1:<port>/`. That plays today (measured), but it does not identify the app the way YouTube's Required Minimum Functionality asks: an HTTPS URL whose domain is the app ID.

In `npm run dev` the UI comes from Vite's dev server on `http://localhost:<port>` for hot reload. The player host is still `vibes://player`, built ahead of time, so the code that touches YouTube is byte-identical in dev and in a packaged app.

## D-007 · 2026-12-13 · CSP allowlist

Policies are built in `src/main/security/csp.ts`, unit-tested, and sent as response headers.

- UI page: `default-src 'none'`; scripts, styles and fonts only from itself; images from itself and `data:`; may frame only `vibes://player`; no network access (`connect-src 'none'`). In dev only, what Vite's hot reload needs is added (`'unsafe-inline'`, the dev server's websocket).
- Player host: scripts and frames from itself and `https://www.youtube.com`; `frame-ancestors` is the UI origin and nothing else.

Hosts allowed so far: `https://www.youtube.com` (the IFrame API script and the embed itself). Album art, lyrics and photo hosts are added by the milestone that first uses them, each with an entry here.

## D-008 · 2026-12-13 · `Referer: https://<bundle id>/` on the embed document request, and nothing else

Measured with a spike app, identically in dev and in a packaged build:

| Page served from                                             | Referer added | Result                              |
| ------------------------------------------------------------ | ------------- | ----------------------------------- |
| `file://`                                                    | no            | Error 153                           |
| `file://`                                                    | yes           | plays                               |
| custom scheme                                                | no            | Error 153                           |
| custom scheme                                                | yes           | plays                               |
| `http://127.0.0.1:<port>`                                    | no            | plays (Referer is the loopback URL) |
| custom scheme, player in a nested cross-origin frame (D-005) | yes           | plays                               |

So `src/main/security/youtube-referer.ts` adds the header to requests that match `https://www.youtube.com/embed/*` with resource type `subFrame`, and to nothing else. Requests made from inside YouTube's frame keep the Referer the browser gave them.

Trap: Electron keeps one `onBeforeSendHeaders` listener per session. Registering another one anywhere would silently replace this one and bring Error 153 back, so all request-header work goes through that file. The smoke check (D-014) fails if the header goes missing.

## D-009 · 2026-12-13 · Always muted, at two levels; `mute` is not a player parameter

`mute=1` appears in many examples but is not in YouTube's documented parameter list, so it is not used. The player host calls `player.mute()` before the first load and re-checks on every status tick; the window also has `webContents.setAudioMuted(true)`, so silence does not depend on a script behaving. The hand-written type declarations for the IFrame API (`src/player-host/youtube-iframe-api.d.ts`) list only the documented members we use and leave out `unMute` and `setVolume`, so calling them does not compile.

Measured: `isMuted()` stays true across video loads, and `webContents.isCurrentlyAudible()` is false while playing.

## D-010 · 2026-12-13 · The player host is lazy and its URL is a constant

The widget API appends to every embed URL the full URL of the page hosting the player (`forigin`, query string included) and its ancestor origin (`aorigins`). So the player host URL is always exactly `vibes://player/`: video ids, track names and settings never go into it, only through `postMessage`. The page also requests nothing from YouTube until the UI asks for a first video, so a session that only ever shows fallbacks never contacts YouTube.

The host script is built by the preload pipeline (`isolatedEntries`) into one self-contained file and served by the main process.

## D-011 · 2026-12-13 · Now playing: one long-lived JXA process that addresses Spotify by pid

The brief says "one JXA call per poll". Measured over 5.5 minutes (1,300 polls) and 20 minutes (4,728 polls) at 4 Hz, Spotify 1.3.13 on macOS 27.2:

- Starting `osascript` for every poll costs about 204 ms of wall time and 60 ms of CPU each: roughly a quarter of a core at 4 Hz. One JXA process that loops and prints a JSON line per poll costs about 2% of a core, with memory flat at 33 MB over 20 minutes and about 8 ms per Apple event.
- The loop finds Spotify's pid with `NSRunningApplication` (bundle id `com.spotify.client`) and talks to `Application(pid)`. An event sent to a pid cannot launch anything (a dead pid returns error -2700). `Application('Spotify').running()` does not launch it either, checked with a stand-in app that was not running.
- The helper exits when its parent process goes away.

So M1 uses the long-lived helper: three Apple events per poll (state, track id, position) and the full metadata only when the id changes.

What the dictionary gets wrong, and other quirks:

- `player position` is in seconds and advances with the wall clock (slope 0.999998 to 1.00006, median error 0.4 to 1.9 ms). It was never stale in about 6,000 polls.
- `duration` is in milliseconds, although the dictionary says seconds.
- `currentTrack.properties()` fails; properties are read one by one.
- The artwork URL was present for every track seen (host `i.scdn.co`).
- Crossfade (on, 4 s, on this machine): the reported duration is the catalogue duration minus the crossfade time, and the next track starts that much early. Position stays truthful. Duration matching in the resolver has to tolerate this.
- Track boundary race, seen once in 20 minutes: id and position are separate Apple events, and a poll returned the old id with a position near zero. The poller reads id, position, id and drops the sample if the two ids differ.
- The first samples after a track starts are 25 to 73 ms off the line the rest settle on, so the clock keeps re-anchoring instead of trusting the first sample.

Notification `com.spotify.client.PlaybackStateChanged` exists (the brief asked to verify the name). 15 arrived in 25 minutes, one per track change, up to 250 ms before a 4 Hz poll noticed. The payload has Track ID, Name, Artist, Album, Duration (ms), Playback Position and Player State, but no artwork URL. Electron can subscribe with `systemPreferences.subscribeNotification`, so the Swift helper in the brief should not be needed; to be confirmed inside Electron in M1. Whether it fires on pause and seek has not been observed.

Not exercised yet, because they need someone to operate Spotify and M0 only ever read from it: Spotify quitting and relaunching (only the stand-in and dead-pid checks were done), a pause held over time (one sample: state `paused`, position kept), seeks, ads, podcast episodes, local files, sleep and wake.

## D-012 · 2026-12-13 · What the sync measurements mean for M3

Measured in the nested-frame setup the app uses, in dev and in a packaged build:

- `getCurrentTime()` is continuous (it changes on every 4 ms poll) and follows the wall clock within about 1.5 ms (p95). Playback rate was 1.000002 over 45 s. One sample is enough to know the drift.
- A plain `seekTo(t, true)` leaves the video behind the target by 72 to 88 ms at the median (60 to 246 ms), because the picture stops while it rebuffers. Aiming ahead by the expected lag lands within about ±20 ms for buffered seeks, and 66 to 115 ms off at worst for jumps into unbuffered video.
- `loadVideoById({ videoId, startSeconds })` is playing after 271 to 411 ms, at `startSeconds` + 0.02 s. Cue then play takes 280 to 288 ms from `playVideo()`: cueing does not prebuffer, so it saves about 100 ms at most.
- Pause takes effect in about 10 ms; resume is immediate.
- Available rates are 0.25 to 2 in steps of 0.25. There is no fine rate control, as the brief suspected, so corrections are seeks.
- Cold start: the player is ready about 0.4 s after the page starts and playing at about 0.85 s. In the app, the first frame plays about 0.9 to 1.0 s after process start.

Consequences: the 150 ms target is comfortably reachable. One predictive seek gets within about 20 ms, and after that neither clock drifts enough to matter within a song (Spotify's position: at worst 60 ppm, about 15 ms over four minutes). The drift loop is there for discontinuities (stalls, ads, seeks in Spotify), and each correction costs about 80 ms of frozen picture, so it should not correct errors smaller than roughly 100 ms.

## D-013 · 2026-12-13 · Packaged builds are ad-hoc signed, with the hardened runtime

There is no Developer ID certificate on this machine. electron-builder signs with `identity: '-'` (ad hoc), `hardenedRuntime: true`, and these entitlements: `allow-jit`, `allow-unsigned-executable-memory`, `disable-library-validation` (needed for ad-hoc plus hardened runtime, or Electron's own frameworks will not load) and `automation.apple-events`. `Info.plist` carries `NSAppleEventsUsageDescription`. `codesign --verify --deep --strict` passes.

Consequences:

- macOS ties the "control Spotify" permission to the code signature, and an ad-hoc signature changes with every build. Expect the prompt again after each rebuild of the `.app`. (In `npm run dev` the permission belongs to whatever launched Electron, here Terminal.) To be confirmed when M1 sends its first Apple event from the app.
- Fine for a personal tool. Sharing builds (M9) needs a Developer ID and notarization, or build-from-source instructions.

## D-014 · 2026-12-13 · A smoke check against the real player

`npm run smoke -- dev|preview|packaged` starts the app with `VIBES_SMOKE_OUT` set (`src/main/smoke.ts`). It passes only if the real YouTube player plays for 3 s, muted and inaudible, both pages enforce a CSP, and playback pauses while the window is hidden and while it is minimized and resumes afterwards. It writes a JSON result with a timeline and a screenshot. It is not part of `npm run check` because it needs the network and a visible desktop.

The check was made to fail on purpose before being trusted: with the Referer hook removed it reports player error 153; with the CSP header removed it flags both pages; with the UI told to play instead of pause it reports playback in a hidden window.

If macOS never reports the smoke window as visible, or reports it gone after it was brought back (D-015), the result is "inconclusive" rather than a pass, and the script tries up to three times. Exit codes: 0 pass, 2 a check failed, 3 inconclusive.

## D-015 · 2026-12-13 · "On screen" needs two signals; the page's own visibility is not enough

The rule: no playback while the player cannot be seen. Measured on Electron 45 and macOS 27, with the window server (`CGWindowListCopyWindowInfo`) as the ground truth:

- While the window is in view, `document.visibilityState` follows what happens to it. Minimized, completely covered by another window, or left behind on another Space: `hidden`. Back again: `visible`. The player pauses within about 10 ms of the page going hidden and is playing again about 250 ms after it returns. It pauses even if we send nothing (a build with our pause command removed still paused), but a `play` command sent while hidden does start playback, so the rule is ours to enforce.
- The page's state is wrong for a window that is shown while it is not on screen at all, for example because a full-screen app is in front. It reports `visible`, the video plays unseen, and calling `hide()` changes nothing: in four smoke runs the video kept playing in a hidden window.
- The main process knows hidden and minimized (`isVisible()`, `isMinimized()`) but not covered or on another Space: `isVisible()` stays true for both.
- The window's `show` and `hide` events are macOS saying the window became visible or stopped being visible. They arrive in bursts (a minimize sends minimize, hide, show, hide), and none arrives for a window that is not on screen. In all 17 states checked against the window server, the last event of a burst matched it.

Decision: the player may play only while the main process says the window is shown and not minimized (`src/main/window-shown.ts`, re-read on every window event and every 500 ms, pushed to the UI) and the page says it is visible. The UI also pauses the player whenever it finds it playing or buffering off screen, whatever started it.

Known gap, for M1: a window that is shown while it is not on screen plays unseen until its state first changes. The likely fix is to also require that the window's last show/hide event was `show`, starting from "not seen yet". Every recorded sequence supports that, but all of them came from the smoke check's window (always on top, app not active). Before playback depends on it, it has to be checked with the real window and someone at the screen, because if it is wrong the video never starts. Screen lock and display sleep are untested too.

## D-016 · 2026-12-13 · Storage stays on better-sqlite3

npm 12 blocks dependency install scripts by default, which would have broken a native build. It does not matter: better-sqlite3 13.2 ships prebuilt N-API binaries inside the package, with no install script and no rebuild, and loads in Electron 45's Node as installed (checked in a scratch project whose path contains a space). `node:sqlite` also works in Electron 45 and would remove the dependency, but the brief chose better-sqlite3 and nothing measured argues against it. For M2: check that the `.node` file is unpacked from the asar, and leave the binaries for other platforms out of the package.

## D-017 · 2026-12-13 · Two policy risks in the core idea (open)

Both are for Melih to weigh; neither blocks a personal build.

1. YouTube API Services Developer Policies forbid apps to "separate, isolate, or modify the audio or video components of any YouTube audiovisual content", with the example "you must not apply alternate audio tracks to videos". vibes does not touch YouTube's stream: it mutes an official embed with a documented function while the user's own Spotify plays. But a muted video kept in sync with another audio source is close to what that example describes, and the page says nothing about muting. It matters most once the project is public, or if it ever needs a quota extension, which comes with a compliance audit.
2. Spotify's Developer Policy (section III) says "Do not synchronize any sound recordings with any visual media, including any advertising, film, television program, slideshow, video, or similar content" and "Do not create any product or service which is integrated with streams or any other content from another service". These bind apps that use the Spotify Platform (Web API, SDKs). v1 reads the desktop app through AppleScript and uses no Spotify API, so by the policy's own definitions it is not such an app. M6 (Web API login for queue prefetch) would make it one, and its core feature is what that sentence forbids. M6 should not be built as planned without a decision on this.

The technical details in the brief's M6 paragraph still hold as of today: the Personal tier (the new name for Development Mode; owner needs Premium, up to five other users), loopback redirects must use `http://127.0.0.1:<port>` and not `localhost`, and refresh tokens last 180 days and end with `invalid_grant`.

## D-018 · 2026-12-13 · Prior art: Vidify

Read: README and wiki only, no code. It detected the song through MPRIS on Linux and the SwSpotify library on macOS and Windows (its own docs say that library cannot read the playback position), searched YouTube for the title, and played the result by downloading it with youtube-dl/yt-dlp into VLC or mpv. Its optional "audiosync" (Linux only) recorded the desktop audio and cross-correlated it with the downloaded YouTube audio to find the offset. LGPL-3.0, archived in 2023.

Nothing is reused: every playback path downloads YouTube streams, which is off the table, and audiosync depends on that download. vibes does not need it anyway, because Spotify reports the position directly. The one idea kept is a user-set calibration offset in milliseconds, which the brief already has as the output-latency setting and the per-song nudge.

## D-019 · 2026-12-13 · A first look at whether the videos can be embedded at all

Three official videos by well-known Turkish hip hop artists, in the spike player: UZI "Umrumda Değil" and BLOK3 "SEVMEYİ DENEMEDİN" played (first frame after 1.2 s and 0.9 s, no pre-roll ad). Ezhel "Geceler" failed with player error 150: the owner, or an age restriction, does not allow embedded playback.

Three videos is an anecdote, not a rate, but it settles two things for M2. The resolver has to ask `videos.list` for `status.embeddable` and the age rating before it picks a video, and at run time errors 101 and 150 mean "step to the next candidate" (`isVideoUnplayable` in `src/shared/player-protocol.ts` already says so). Some headline songs will only ever get a fallback.

## D-020 · 2026-12-13 · Melih's answers at the start of M1

Asked at the start of the M1 session, as `docs/NEXT.md` said to:

- Tests may operate his Spotify. He chose "Claude may control it" over doing it by hand. The live check (`npm run live`, D-027) takes that to mean play, pause, seek, skip, quit and relaunch, and nothing else: it never plays chosen content and never touches playlists, the queue, likes, shuffle or repeat. It mutes Spotify first and puts the track, position, play state and volume back afterwards. That reading of the scope is Claude's; ask again before a test needs more.
- The bundle ID and name stay as they are for now. D-004 remains open; decide before any build is shared.
- vibes reflects what Spotify does and has no controls of its own. "Play/pause/seek/skip" in the brief's M1 line means detecting them. Nothing in the app sends Spotify a command.

The two policy risks in D-017 were not discussed and are still open.

## D-021 · 2026-12-13 · The song clock: a median of offsets, seeks judged by what is reachable, an anchor that moves only when it must

`src/main/now-playing/song-clock.ts` is a pure reducer. `step(state, sample)` returns the next state, the events, and whether the playback the UI is sent changed. Both sides work out the position from a clock anchor with `positionAt` (`src/shared/now-playing.ts`); no stream of positions crosses the IPC bridge.

Re-reading the raw M0 traces (about 6,000 readings) showed that the reading error is not noise around one line, which D-011 had implied:

- A track's first readings sit on a parallel line 25 to 73 ms away. Usually that lasts 16 readings (4 s), once 40 s. Then Spotify steps onto the line the rest of the song follows.
- Settled readings are within 0.5 ms of the line at the median and 1.5 ms at p95. D-011's 0.4 to 1.9 ms includes the starts.
- The last 3 s of a track often step off by 5 to 11 ms (once 60 ms), probably crossfade. Lone outliers of about 30 ms are rare.

Decided:

- The estimate is the median of `position - at` over the last 7 unbroken playing readings, with the rate taken as exactly 1. It ignores up to three bad readings and follows a real step completely after four (about 1 s). An average or exponential smoothing would be pulled by every outlier and follow a step only gradually. A rate of 1 costs at most 0.1 ms over the window. Nothing can tell that a track's first line is off until Spotify steps off it, so the clock follows it and then re-anchors.
- The anchor the UI has is replaced only when the estimate is more than 3 ms away from it. On synthetic songs with the M0 profile the worst error is 3.1 ms with 3.4 new anchors per song; at D-011's worst quoted noise, 5.6 ms and 27 per song. Windows of 5 to 9 and tolerances of 2 to 5 ms were compared.
- A seek is a position that no mix of playing and pausing since the previous reading explains, by more than 1 s (the brief's number), or 0.25 s if paused at both ends. Two playing readings at most 2 s apart count as having played throughout. Across a longer gap (sleep) the song may have stopped, so the range only widens: no seek is reported, the clock re-anchors. A jump backwards is always a seek, and the same track starting over (repeat one) is a seek back to the start.
- A playing reading exactly equal to the previous one is stale (the brief's "position reported stale", never seen in M0, and also how a stall looks). It is ignored and the clock keeps interpolating. The next reading that moves restarts the estimate, and is a seek only if it is more than 1 s off.
- `found` and `lost` alternate strictly, and start-up counts as lost. `track` also covers changes to and from nothing vibes shows (an ad, an episode, no track), and a new track is never also a play, pause or seek: its anchor says whether it is playing. `stopped` counts as paused.
- Readings that are not finite numbers, duplicates and stragglers (up to 1 s older than the newest) are ignored. A reading more than 1 s older means the wall clock was set back and is treated as a long gap. Negative positions become 0. Positions past the duration are left alone, because crossfade makes the duration the less reliable number.
- A source's `at` must be wall-clock time. A monotonic clock stops while the Mac sleeps and the UI extrapolates with `Date.now()`.

Revisit if buffering stalls turn out to be common (a stall looks stale, so the clock runs ahead until it ends), if Spotify's paused position moves by more than 0.25 s without a scrub, or if M3 needs an anchor finer than 3 ms.

## D-022 · 2026-12-13 · The macOS now-playing helper: how it ships, wakes, fails and restarts

This settles the open point in M1's plan ("decide how the script ships") and fills in D-011.

- Shipping. The JXA helper (`src/main/now-playing/macos/spotify-helper.jxa.js`) is imported with Vite's `?raw` and run as `/usr/bin/osascript -l JavaScript -e <text> '<config JSON>'`. There is no file to unpack from the asar or to resolve differently in dev and packaged builds, and stdin stays free. The script is about 10 KB against a 1 MiB `ARG_MAX`; a test keeps the arguments under 64 KiB. It stays a plain `.js` file, so ESLint and Prettier cover it, and a test runs it in `node:vm` against a fake JXA bridge and a fake Spotify. `asarUnpack` (a path that differs between dev and packaged) and the script on stdin (needed for wake-ups) were rejected.
- Waking. The helper sleeps in `poll(2)` on stdin. A newline from the main process (`pollNow`) wakes it: measured 21 to 22 ms from the call to the new sample. End of file means the app has gone: the helper was gone 10 ms after its parent was killed. The `getppid()` check from the spike stays as a backstop.
- Pace. 250 ms while a track plays, 500 ms paused, 1 s with nothing to show (no track, ad, episode, unsupported), 2 s while Spotify is not running, 5 s after a refused permission. Paused, it used about 0.9% of a core and 35 MB. Metadata is read when the id changes and again every 30 s, one property per Apple event. Metadata whose duration did not read is not counted as sent, so the next poll reads it again.
- Each poll reads state, id, position, id. If the ids differ the reading is dropped and retried after 50 ms, up to three times (the track-boundary race in D-011).
- Errors. -1743 and -1744 are `not-authorized`; the helper keeps running and asks again every 5 s. Before reporting any error the helper looks for Spotify again, so a Spotify that quits mid-poll reads as `not-running`; so do -600, -609 and -2700, which arrive while Spotify starts up or shuts down. Anything else is tolerated for 3 s and then reported as `source-failed`.
- Ids. `spotify:track:` and `spotify:local:` are songs (`kind` says which). Ads and episodes are idle. Anything else (an audiobook chapter, something new) is idle with the reason `unsupported`, so the UI says something is playing that vibes does not follow, not "nothing is playing".
- "No track" has to last. Spotify reports "stopped, no track" for a moment while it quits (before its process exits) and while it starts (before its track loads); the longest seen was under 280 ms (D-027). So a no-track reading is reported only once the run of them has lasted 750 ms (`NO_TRACK_CONFIRM_MS`), which the helper's next ordinary reading, 1 s later, satisfies. Counting readings is not enough: Spotify's notification makes the app read again a few milliseconds later. The cost is that quitting a Spotify that is playing leaves vibes's clock running for about a second before it says "not running".
- Readings that cannot be trusted. Duration is converted from milliseconds in exactly one place (`durationSeconds` in `helper-protocol.ts`). Outside 1 s to 24 h it only makes sense in another unit, and the track is reported as `unsupported` with one log line, rather than guessed at. A reading is dropped when the position is negative, more than 3 s past the duration (which also catches a position in milliseconds), or took more than 250 ms to read. One dropped reading does nothing, because the clock interpolates. Once there has been nothing but drops and unexplained errors for 3 s the runner reports `source-failed`, so a song nobody can confirm does not stay on screen with its clock running.
- Restarts. A helper is restarted when it exits or prints nothing for 20 s. After it says "connecting" (the first Apple event to a Spotify process, which can wait on macOS's permission prompt; one took 5.2 s with no prompt at all) the limit is 180 s, longer than the two minutes after which an unanswered Apple event times out. When either limit runs out the helper gets 2 s more before it is given up on: after the app has been frozen the timer is long overdue and fires before the helper's waiting output has been read, which restarted a healthy helper every time (D-027). Backoff is 1, 2, 4, 8, 16, then 30 s, reset after 30 s of healthy running.
- JXA returns `NSUInteger` values (`NSArray.count`, `NSData.length`) as strings. The spike's `count > 0` only worked by coercion; the helper converts with `Number()`.

Revisit if the log shows tracks reported as unsupported for their duration (Spotify changed its unit), if local files with wrong durations trip the position check, or if `osascript -e` stops being available to the app.

## D-023 · 2026-12-13 · The now-playing engine, Spotify's notification as a trigger, and a private trace

- `src/main/now-playing/engine.ts` connects a source to the song clock and keeps the snapshot the UI is sent. It pushes a snapshot only when the playback changed or the clock reported an event. The UI listens first and asks second, and ignores the answer once anything has been pushed, so every change is pushed.
- The clock is pure and cannot wait; the engine can. It holds a `source-failed` reading back for 3 s while there is a track, an idle player or the "starting" screen to protect. The helper's first restart is reading again after about 1.3 to 1.5 s, so one restart never flashes "reconnecting" or throws away the clock's estimate. A second failure in a row is shown. `not-running` and `not-authorized` are never held back.
- `com.spotify.client.PlaybackStateChanged` (subscribed with `systemPreferences.subscribeNotification`, so the Swift helper the brief mentions is not needed) and `powerMonitor`'s `resume` only call `pollNow()`. The clock never sees a notification's contents: there is one source of truth, read the same way every time. What the live check found about when the notification fires is in D-027.
- Smoke runs read nothing from Spotify. The smoke check is about the player, and it runs an ad-hoc signed build that macOS would ask the "control Spotify" question for after every rebuild (D-013).
- `VIBES_TRACE=1` writes one JSON line per clock event, snapshot, notification, window change and source log line to stdout; `VIBES_TRACE=2` adds every reading. It exists so the app can be tested against the real Spotify from a terminal. What Melih listens to is private and traces get pasted into logs, so a track appears only as a number counted per run, with its kind and duration, and the source's free-text log is redacted in the trace (the console keeps the full text).
- Only macOS has a source. Elsewhere nothing starts and the UI stays at "starting" until an adapter exists (M9).

Revisit if helper restarts take longer than 3 s in practice, or when a Windows or Linux source arrives (`start.ts` subscribes to a macOS-only notification).

## D-024 · 2026-12-13 · Album art from `https://i.scdn.co`, as images on the UI page only

The UI page's CSP allows `https://i.scdn.co` in `img-src`, and nowhere else. No other directive changes, `connect-src` stays `'none'`, and the player host's policy is unchanged. In M0 every track's artwork URL was on this host (D-011). The URL reaches the UI in the now-playing snapshot; the helper's decoder and the preload's parser both accept it only as an `https:` URL, and the strip shows it in an `<img>` with `referrerPolicy="no-referrer"`. If it is missing or fails to load, a neutral placeholder appears.

Why not fetch the art in the main process and hand the UI a `data:` URL: a request and IPC bytes per track for no security gain, since a plain image is the least powerful thing a page can load. The smoke check's probe (`https://csp-probe.invalid`) is still blocked, and a test pins the exact allowlist.

Revisit if artwork starts coming from another host (it would show as placeholders, with a CSP violation in the console), when M4 adds Deezer covers or artist photos (each host gets its own entry), or if all remote images are ever proxied through the main process.

## D-025 · 2026-12-13 · The M1 window: three rows, drift as the debug panel measures it, and a hand-picked video until M2

- Three grid rows: the player stage (`minmax(200px, 1fr)`), the now-playing strip (72 px) and the debug panel (two rows, 53 px). Nothing is drawn over the player, and nothing in the strip is a control (D-020).
- The window minimum stays 520x380. On macOS 27 with Electron 45 that is 520x348 of content, which leaves a 223 px stage and a 396x223 player, above YouTube's 356x200. The smoke window (640x440) gets a 503x283 player, 13 px above the recommended 480x270.
- The UI never polls positions. It extrapolates the clock anchor on a 250 ms timer in the strip and a 100 ms timer in the debug panel, only while something plays.
- Drift = video time minus (song position + offset), in signed milliseconds, with both clocks read at the same instant. The offset is a constant 0 until M3, and the video is not synced to the song, so in M1 the number only shows that both clocks are read correctly.
- There is no resolver yet, so the debug panel has a text box (marked as a development aid, kept in packaged builds until M2) that takes a video id or a YouTube link. It starts at `M7lc1UVf-VE`, so the app still plays a video by itself and the smoke check keeps working. The video goes through the player stage like any other, so it plays only while the player is on screen.
- One empty state per reason there is no song: starting, Spotify not running, not allowed (says where to fix it, and in a dev build that the permission belongs to the terminal), reconnecting, nothing playing, an ad, a podcast episode, something vibes does not follow.

Visual choices are Melih's to revisit; `docs/NEXT.md` lists them. Revisit the rest in M2 (the resolver replaces the text box; paste-to-pin can reuse `videoIdFromInput`), M3 (real offsets and a drift loop) and M4 (layouts, possibly side columns on ultrawide).

## D-026 · 2026-12-13 · "Shown" also needs macOS to have said the window is visible

This closes the gap D-015 left open, as far as it can be closed without someone at the screen.

`src/main/window-shown.ts` now says the window is shown only while it is not destroyed, `isVisible()` is true, it is not minimized, and the last of its `show`/`hide` events was `show`, counting from "not seen yet" before the first one. On macOS Electron sends those events only from `windowDidChangeOcclusionState` (read in Electron's `electron_ns_window_delegate.mm`), which is the window server's word, never from our calls to `show()` and `hide()`. None arrives for a window that is shown where it cannot be seen, so a window that opens behind a full-screen app no longer plays unseen. On Windows and Linux the events follow `show()`/`hide()`, so the extra condition adds nothing there but stays true.

- A "no" is reported at once. A "yes" is reported only after it has held for 200 ms: in one M0 smoke run the player started buffering on a `show` that a `hide` took back 12 ms later, and no recorded burst lasted longer than 12 ms. It costs 200 ms on every start or resume, next to the player's own 250 ms.
- The watcher has to be attached before the window is first shown, or it says no until the next `show`. `openMainWindow` does that.
- The smoke check follows the new rule. A player that starts while macOS has never reported the window visible is now a failure (`played-while-never-on-screen`), where it used to be inconclusive. A player that does not resume while the window's last event is not `show` is inconclusive (`window-not-on-screen-after-…`), because the app is right not to play; it is a failure only when the page is visible and the last event was `show`.
- The smoke check has a third way of taking the player off screen: it covers its window with an opaque, non-focusable `BaseWindow` of the app's own (no web contents, so nothing that walks the app's windows sees it) and takes it away again. If uncovering brings no `show` while the page says visible, the check fails with `no-show-after-covered`. That is the "video never starts" case, so a regression in this rule cannot pass unnoticed.

Checked so far:

- Unit tests for every burst recorded in M0.
- The real window (`show()`, app active): shown 0.4 to 0.9 s after start in every `npm run dev` run and in the packaged app.
- Covered and uncovered, in seven smoke runs (one preview, six packaged, all passing first time): one `hide` 37 to 50 ms after the cover appeared, one `show` 8 to 17 ms after it went, the player paused within 55 ms and playing again within 490 ms. Unlike hide and minimize this is a single event each way, not a burst.
- During the live check's dev runs the window sometimes reported "not shown" and stayed so until the run ended. Someone was working at the Mac with another app in front, so the window was probably covered, which is the rule working; nobody could see the screen to confirm it.

Not yet verified, and needing Melih at the screen (the checklist is in `docs/NEXT.md`): launch behind a full-screen app, another Space, a locked screen, a sleeping display, and vibes itself in full screen. The failure to look for is a window plainly in view while the debug panel says "on screen: no": if any of these sends no `show` when the window comes back, the video does not start until the next one.

Revisit if a check at the screen finds "no" while the window is in view, if the smoke check turns inconclusive (`window-never-on-screen`) on a normal desktop, which would mean `show` stopped arriving, or if an Electron upgrade changes where macOS `show`/`hide` come from.

## D-027 · 2026-12-13 · The live check, and what it measured against the real Spotify

`npm run live` (`scripts/live-check.mjs`, with a JXA controller that timestamps each command to a few milliseconds) runs the app with `VIBES_TRACE=2`, operates Spotify step by step and checks the app's trace against what was done. It is kept in the repo because M3 needs the same harness. What it may do to Spotify is in D-020; it starts only from a paused Spotify, gives up before playing anything unless the volume reads back as 0, and has a `--restore` mode in case a run dies. Exit code 0 means every expectation held, 2 that one failed, 3 that the run could not be carried out or judged.

Five full runs on 2026-12-13 (Spotify 1.3.13, macOS 27.2, crossfade on at 4 s). The earlier runs found the two problems fixed below; the last passed all 20 steps.

What held from the first run:

- Play, pause, seek forward and back while playing, seek while paused, a track ending by itself, next and previous each produced exactly the expected clock event and no other. A 0.1 s move while paused produced no seek event, only a moved anchor.
- In 30 to 40 s of steady play the anchor the UI holds stayed within 1.5 ms of Spotify's readings (median 0 to 1.5 ms, p95 at most 1.5 ms) and was re-sent at most once.
- Killing the helper: readings resumed after 1.22 s, and the engine's grace period (D-023) hid it completely.
- Quit: vibes kept polling for 12 s in every run and never launched Spotify.
- The helper worked the same from the packaged app run from a terminal: first reading 0.2 s after start, nothing left behind on quit. `npm run smoke -- packaged` passes on the same build.

How long things take to notice, from the command to the clock event:

| What                     | Spotify's notification                                        | Noticed after                                                    |
| ------------------------ | ------------------------------------------------------------- | ---------------------------------------------------------------- |
| Play                     | 14 to 122 ms after the command                                | notification + about 25 ms                                       |
| Pause                    | about 260 ms after the command                                | about 285 ms                                                     |
| Seek while playing       | none                                                          | 30 to 230 ms (the 250 ms poll)                                   |
| Seek while paused        | none                                                          | 270 to 590 ms (Spotify applies it late, and the poll is 500 ms)  |
| Next or previous track   | 2 to 12 ms                                                    | 70 to 80 ms (the new track's metadata takes about 50 ms to read) |
| A track ending by itself | 65 to 75 ms before the clock event                            |                                                                  |
| Quit                     | "Stopped" at 45 to 80 ms; the process is gone at about 275 ms | "not running" at about 1.05 s                                    |
| Reopen                   | "Stopped", then "Paused" with the track                       | 0.4 to 0.65 s after `open`                                       |

So `PlaybackStateChanged` fires on play, pause, track change, quit and launch, and never on a seek, which answers the question D-011 left open. As a trigger for an early reading it saves up to about 245 ms and costs nothing; it could not replace the poll.

What Spotify does that the app has to live with:

- After play, a seek or a skip, Spotify says "playing" with the new position at once, but the position does not advance for 75 to 350 ms. The clock's first anchor is therefore ahead by that much, half of it at the second reading, and right at the third (about half a second). M3 must not correct the video in that window.
- While quitting and while starting, Spotify reports "stopped, no track" for up to about 280 ms. Reported as it came, this flashed "Nothing is playing" for a second on quit and for 0.2 s on reopen. Fixed in the reader (D-022).
- Track ends with crossfade on are not all alike. The next track always took over about a crossfade (4 s) before the catalogue's end. For one track the position then stuck at the reported duration for about 4.5 s (18 readings) while Spotify still said "playing", before the change was reported: the stale position the brief warned about, seen for the first time. The clock carried on through it, as designed. For another track the change was reported at once. And the same track was reported as 135.665 s long in one run and 139.665 s in the next, after Spotify had been reopened: the duration can be the catalogue's, or the catalogue's minus the crossfade time, which is more than D-011 knew.
- Setting the volume through AppleScript lands one below what was asked for (37 gives 36).

Found by the freeze step (the app and its helper stopped for 25 s, as a stand-in for sleep): the 20 s silence limit was overdue on waking and restarted a healthy helper, 1.2 s without readings each time. With the second chance in D-022 the first reading comes 63 to 68 ms after the thaw and nothing restarts. Whether real sleep makes the timer overdue in the same way is not known; the fix costs nothing if it does not.

Not exercised, because each needs Melih or cannot be scripted: real sleep and wake, an ad, a podcast episode, a local file, a refused permission, and the permission prompt of the packaged app opened from Finder (a packaged app run from a terminal uses the terminal's permission). They are listed in `docs/NEXT.md`.

Revisit the expectations in the script if Spotify changes how it announces things; a failing step there is the first sign.

## D-028 · 2026-12-13 · The app is called `vibes`; its bundle ID is `io.github.meliherduran.vibes`

Melih's call, made after M1 was committed. It closes D-004.

- The name is `vibes`, in lowercase wherever a person reads it, including at the start of a sentence and in the file name `vibes.app` (he was asked which). Identifiers follow their language's rules instead: `VibesBridge`, `VIBES_TRACE`.
- The bundle ID is `io.github.meliherduran.vibes`, the usual form for an open-source app without a domain of its own. It is sent to YouTube as `Referer: https://io.github.meliherduran.vibes/` with every embed request (D-008), so YouTube sees his GitHub username. D-004 had kept anything personal out of the placeholder for that reason; he chose this ID knowing it.
- "Klip" was only a working title, so nothing keeps it. The pages are `vibes://app` and `vibes://player/` (D-006, D-010), the bridge is `window.vibes`, the trace and smoke variables are `VIBES_TRACE` and `VIBES_SMOKE_OUT`, and the packaged app is `release/mac-arm64/vibes.app`. Earlier entries in this file were changed to the new names so that they still point at the code; D-004 was left as written.
- `spikes/` keeps its old names (`klipspike://`, `dev.placeholder.klip.spike`). It is the record of what M0 measured, under the names it was measured with, and no product code depends on it.
- The brief lists "Klip" and "Resmi Klip" among the words to look for in video titles. That is Turkish for a music video and has nothing to do with the app's old name; it stays.

What changes with the name:

- macOS sees a new app, so the packaged app asks for the "control Spotify" permission again. It asks after every rebuild anyway (D-013). `npm run dev` is unaffected: there the permission belongs to the terminal.
- Electron's user-data folder follows the name: `~/Library/Application Support/vibes`. Nothing was carried over from the old `Klip` folder, which held only the browser's caches and was deleted; the store arrives in M2.

Checked after the rename:

- `npm run check` passes, and so do `npm run smoke -- packaged` and `npm run smoke -- dev`: YouTube plays the embed with the new Referer and from the new scheme, so Error 153 does not come back.
- The packaged app is `vibes.app` with the new ID in its `Info.plist` and its signature, and the Spotify reader works from inside it (first reading 0.26 s after start, nothing left running on quit).
- `npm run live` was not run again: Spotify was in use, and under `src/main/now-playing/` the rename changed six comment lines and no code. What the live check depends on was checked without touching Spotify: `VIBES_TRACE=2 npm run dev` prints the full trace, readings included.

Revisit: not lightly once a build has left this machine. A new bundle ID is a new client to YouTube and a new app to macOS.

## D-029 · 2026-12-13 · Melih's answers at the start of M2

- M1 is approved. `m1-now-playing` was fast-forwarded into `main` (D-002), and M2 is built on `m2-resolver`.
- Pushing. He asked for everything on GitHub (the private repository), so `main` is pushed when a milestone lands on it, and `m2-resolver` is pushed once M2 is committed. Merging a milestone still waits for his go-ahead.
- The YouTube key is from his own Google Cloud project, the only one (YouTube's rule). It is restricted to the YouTube Data API v3 and has no application restriction, because none of the kinds on offer fits a desktop app. For development it lives in `.env.local` at the top of the repo as `VIBES_YOUTUBE_API_KEY`: ignored by git, readable by his account only, and never printed. Scripts load it themselves (`process.loadEnvFile`), so it does not appear on a command line.
- Contact. MusicBrainz and Wikimedia ask every client for a contact in its User-Agent. He chose his GitHub profile: requests to the free services say `vibes/<version> (https://github.com/MelihErduran)` (`appUserAgent` in `src/shared/app-identity.ts`). It goes to those services and nowhere else; YouTube gets the Referer of D-028.
- Test tracks. He supplies the ten fixture tracks by playing them while `npm run fixtures:capture` records what Spotify reports. They are committed as test data by his choice. Nothing else from his listening goes into the repo, a trace or a request made during development.

## D-030 · 2026-12-13 · The YouTube Data API as documented today

Read from the current documentation on 2026-12-13 (the reference has moved to `developers.google.com/youtube/data/reference/rest/v3/`, and the old pages redirect).

- Quota. Since 1 June 2026 `search.list` has its own bucket: 100 calls a day, 1 per call. `videos.list`, `channels.list` and `playlistItems.list` cost 1 unit per call (per page) from a shared 10,000 a day. "Daily quotas reset at midnight Pacific Time." "All API requests, including invalid requests, incur a quota cost of at least one point." The brief had this right; anything that says a search costs 100 units describes the time before June 2026.
- `videos.list` takes "up to 50 IDs per request" for 1 unit, whatever parts are asked for. "Invalid or inaccessible video IDs are omitted from items": a deleted or private video is simply missing from the answer.
- `status.embeddable` is necessary, not sufficient: "Even if uploader settings allow embedding, videos can still be blocked from playback in embedded players due to platform policies or third-party claims". So player errors 101 and 150 still mean "step to the next candidate" at run time (D-019).
- A search result's snippet has the title, channel, publish date and live status, and nothing about duration, embedding or views. Those come from `videos.list`.
- Durations are ISO 8601 and "might differ slightly (for example, by 1 second) from the actual playback duration". Live broadcasts report `P0D`; upcoming premieres leave the duration out.
- `snippet.channelId` "can change over time, such as when a video is reassigned to a different channel (for example, a topic channel or artist channel)", so a cached channel is refreshed with everything else.
- The key travels in the `X-Goog-Api-Key` header, which keeps it out of URLs and logs. Google documents the header for all its APIs; one real `videos.list` call confirmed it for this one.
- Errors, by what the client should do:
  - Stop spending from that bucket until the next Pacific midnight: 403 `quotaExceeded` or `dailyLimitExceeded`.
  - The user has to fix the key or the project: 400 `keyInvalid`, `keyExpired`, `API_KEY_INVALID`; 403 `accessNotConfigured` (`SERVICE_DISABLED`), any `API_KEY_*_BLOCKED`, and `forbidden` on a plain read.
  - Try again later: `rateLimitExceeded`, `userRateLimitExceeded`, 429, 5xx, and network failures.
  - Our own bug, not to be retried: other 400s. An `invalidRegionCode` is retried once without the region.
- A known official channel's uploads can be listed without a search: `channels.list` for `contentDetails.relatedPlaylists.uploads`, then `playlistItems.list`, 50 videos per unit. Not built in M2; it is the obvious next step if 100 searches a day turns out to be too few.

Not verifiable from the documentation: that category 10 is Music, whether search titles are HTML-escaped (they are decoded defensively), the per-minute limits, and the exact body of a quota error. The adapters treat all of these as unknown.

## D-031 · 2026-12-13 · What YouTube's policies say about scoring, and other duties of an API client (open)

Using the Data API makes vibes an "API Client" under YouTube's Developer Policies, which D-017 did not have to consider while the app only embedded a player. Read on 2026-12-13, with the wording checked on the pages themselves. The first point is for Melih to weigh, like the two in D-017; it does not block a personal build.

1. Scoring and classifying videos is in tension with the letter of the policies.
   - III.E.4.h: API clients must not "access or use API Data to create new or derived data or metrics". The example given forbids "a score that factors in likes, total views, or any other API Data". The sentence is not limited to what is shown to users, though every example is about display.
   - The compliance guide, under "Only offer metrics that are available via YouTube's API services", lists among the things not to do: "Infer or estimate the content category/type of a video or channel; you may only use the content type returned by the YouTube API" and "Merge or combine YouTube API data with any other data".
   - The brief's resolver does all three: it scores candidates, sorts them into music video, lyric video, live and so on, and combines YouTube's data with MusicBrainz's. The policy's context is analytics products that publish metrics, and nothing in it speaks of an app that privately picks which video to play; but nothing exempts that either.
   - What M2 does about it: the score and the kind are never offered as facts about a video. They exist to choose one, are shown only in the debug panel, and are not exported. The view count earns no points; it only orders candidates that are otherwise equal, which is the one use the guide names as acceptable ("Top viewed videos/channels sorted by views").
   - Before the project is public, or asks for more quota (which brings an audit), this needs an answer from YouTube, together with the muted-video question in D-017.
2. Duties that apply now and are met in M2:
   - Storage (III.E.4.d): data fetched with an API key may be kept "not longer than 30 calendar days", after which the client "must either delete or refresh the stored data". The store refreshes with `videos.list` and deletes what cannot be refreshed. For the same reason recorded API responses for the fixture tracks are not committed: they live in `src/main/resolver/fixtures/recordings/`, ignored by git.
   - Made for kids (III.E.4.j): "API Clients must look up the Made For Kids status of each YouTube video that it embeds" and turn off tracking for those. The status is read with the other facts. vibes has no tracking of its own to turn off.
   - One project (III.D.1.c), and no credentials in an open-source project (III.D.1.d): both already the rule here.
3. Duties with no exemption for a personal tool, not yet met, and cheap: a link to YouTube's Terms of Service, a privacy policy the user accepts (III.A.1, III.A.2), and making clear that YouTube is the source of what is shown (III.F.2). They belong with onboarding and settings in M5 and must be in place before M9.
4. Worth knowing: III.I.21 forbids placing the player "in a nested or hierarchical iframe lineage to circumvent YouTube policies or otherwise obfuscate the source of use". The two-page design (D-005) nests the player for security, and the Referer (D-008) says who is embedding, which is the opposite of obscuring it. III.B.1 wants installed apps to be "capable of being remotely updated", a point for M9.

Revisit when YouTube answers, when the policies change (they last did on 1 June 2026), and before M9 in any case.

## D-032 · 2026-12-13 · The free sources: good for the artist's channel, rarely for the video

Measured with `spikes/sources/probe.mjs` on 27 well-known public tracks, 16 Turkish and 11 international (420 requests; the probe set was chosen for the spike and has nothing to do with Melih's listening).

|                                                                | Turkish                  | International                       |
| -------------------------------------------------------------- | ------------------------ | ----------------------------------- |
| Artist's official channel id found (MusicBrainz or Wikidata)   | 13 of 13 artists         | 11 of 11                            |
| A live link to an official-looking video, from any free source | 5 of 16 tracks           | 6 of 11                             |
| TheAudioDB had a video link                                    | 2 of 16 (one artist)     | 7 of 11, two of them fan re-uploads |
| MusicBrainz had a video recording with a YouTube link          | 1 of 16, and it was dead | 4 of 11                             |

So the brief's item 2 holds in a weaker form. The free sources will not often save a search for this library, but they nearly always say which channel is the artist's, and that is the strongest signal the scorer has.

What follows for the resolver:

- A link from a free source is a candidate like any other: it goes through `videos.list` and the scorer. TheAudioDB links pointed at re-uploads twice, and for live and remix titles its search returns the studio track, so its link is not used for those.
- A matching channel id is strong evidence. A missing one is not evidence against a video: official videos often sit on a label's, a manager's or a VEVO channel that neither source lists.
- The artist's channels are cached per artist for 30 days, and "looked up, found nothing" for 7. A failed request is never cached as "nothing".
- MusicBrainz is the slow part. It allows one request a second, and during the whole spike about half of all attempts were answered 503 (`retry-after: 1`, marked as global load, not as a limit on this client); every request got through within four attempts. A track by an artist not seen before took 17 to 35 s, one by a known artist about 7 s. So the free sources get a few seconds' head start and the search does not wait for them beyond that; the channel lookup finishes in the background and the track is scored again when it arrives. When the day's searches are used up, the free sources are all there is, and they get the time they need.

How each source is asked:

- TheAudioDB: `https://www.theaudiodb.com/api/v1/json/123/searchtrack.php?s=<artist>&t=<title>`, with the title as Spotify gives it and once more with decorations stripped. The free key is the public `123` (30 requests a minute, one result per call). `strMusicVid` holds the link or null; "nothing found" is `{"track":null}`. Every number is a string. The per-artist video list returns one video on the free key and is not worth asking. Version 2 of the API is for paying users.
- MusicBrainz (`https://musicbrainz.org/ws/2/`, `fmt=json`): a recording search, `recording:"<title>" AND artist:"<artist>"`, gives the artist's id from the credit; `artist/<id>?inc=url-rels` gives the official channel (relationship `youtube`, skipping ended ones), the `youtube music` relationship (an auto-generated Topic channel, which marks art tracks) and the Wikidata id; `recording/<id>?inc=url-rels+recording-rels` gives `free streaming` links, where `www.youtube.com` links are candidates and `music.youtube.com` links are art tracks. Its search folds Turkish letters by itself.
- Wikidata: `https://www.wikidata.org/w/api.php?action=wbgetclaims&entity=<QID>&property=P2397&format=json`, about 1 KB. Deprecated values, values with an end date, and values named "... - Topic" are dropped.

What the sources ask of the app:

- MusicBrainz: at most one request a second, a User-Agent with a contact (D-029), free for non-commercial use. The relationship data is CC0.
- Wikidata: a User-Agent with a contact (otherwise 10 requests a minute, or a 403), requests one after another, CC0.
- TheAudioDB: "must mention us as the source of the data" when it is shown, and "You cannot publish apps to an appstore unless you are a paid subscriber", which is a point for M9.

Hosts the main process may call for this, and nothing else (the list is in `src/main/resolver/sources/http.ts`; the UI's CSP is unchanged, because the UI makes none of these requests): `www.googleapis.com`, `www.theaudiodb.com`, `musicbrainz.org`, `www.wikidata.org`.

Revisit the head start and the order of asking once real use shows how often a free link saves a search.

## D-033 · 2026-12-14 · The store: a cache that may be lost, and three things that may not

Built on 2026-12-13, in `src/main/store/`. The resolver sees only the `Store` interface (`store.ts`); SQLite is behind it.

- Shape. Synchronous, and it reads no clock: every time is an argument. A read never throws because of what is stored: a row that does not decode into its contract type is skipped and reported by table and field name, never by value. A write checks its input first and writes several rows in one transaction.
- Schema (`schema.ts`). Numbered forward-only migrations with `PRAGMA user_version`; `STRICT` tables; times as integer milliseconds. Enum values are not constrained in SQL, because every row is decoded on the way out anyway and a `CHECK` would need a table rebuild for each new value.
- Opening (`database.ts`). WAL, `synchronous = NORMAL`, foreign keys on, a 1 s busy timeout (better-sqlite3 waits on the main thread, so a stuck lock should be an error, not a hang).
- What is the user's and what is a cache. Candidates, video facts, artists and quota counts fill again as songs play. Pins, "wrong video" rejections and settings do not. So:
  - a damaged file is moved aside (`vibes.sqlite3.corrupt-1`), never deleted, a new one is started, and whatever pins, rejections and settings can still be read are copied over (`salvage.ts`);
  - a file from a newer version of vibes is refused untouched and the session runs on a memory store (`app-store.ts`), so going back to that version loses nothing;
  - the 30-day deletes take what came from YouTube or was worked out from it (facts, and the candidates scored with them) and leave ids, pins, rejections, negative entries and player failures.
- The API key is not in the database. It is `safeStorage` ciphertext in its own file, `youtube-api-key.bin`, mode 0600, with no plaintext fallback (`api-key.ts`). Reasons: the database may be reset or moved aside and the key should survive that; SQLite keeps deleted values in free pages and the WAL, whereas clearing the key removes the one file that held it.
- The queue for tomorrow's quota holds at most 500 tracks: five days of searching. A track that would wait longer is better found by playing it again.
- Packaging. better-sqlite3's prebuilt binary uses N-API, so the same file loads in Node and in Electron with no rebuild (`npmRebuild: false`). It is unpacked from the asar (`asarUnpack`), and the other platforms' binaries and the C sources are left out of the app. The smoke check proves it in each build: it writes a setting, reads it back through a second, read-only connection, and reports which binary was loaded (`probe.ts`).

## D-034 · 2026-12-14 · The scoring core: a sum of stated reasons, and rejections apart from it

Built on 2026-12-13, in `src/main/resolver/core/`. Pure: no I/O, no clock.

- A candidate's score is exactly the sum of its reasons' points, and every reason, weight and why is in one table (`reasons.ts`). A rejection is not a weight: a rejected candidate is never shown, whatever it scores, and the rejection is listed with the reasons so the list explains the outcome completely.
- Nothing below 60 is shown (`ACCEPT_SCORE`). The table in `reasons.ts` shows what that lets through and what it stops: an official video on a channel a free source names scores 110 to 125; "Official Video" on a channel nothing places, 65 to 80; a lyric video on such a channel, 0 to 50; another artist's song with the same title, 20 to 35. So a lyric video needs a channel or a curated source behind it, and a music video must at least say it is official.
- Whose channel it is matters most (`channel.ts`): a channel id a free source names (40) over the artist's VEVO channel (35) over a channel named after the artist (25) over a known label (15). An id cannot be copied; a name can.
- Two sources change the rules (`score.ts`). A pasted link is the user's choice: what the video is (a cover, another song) is noted but rules nothing out, while what YouTube says about playback still does. A curated link (MusicBrainz, TheAudioDB) is an editor's choice: a title that does not name the song is doubted, not ruled out.
- Views earn no points (D-031). They only order candidates that are otherwise equal (`rank.ts`), which is the one use YouTube's guide names as acceptable.
- Text is compared in a comparison form and searched as Spotify spells it (`text.ts`): marks are stripped before the case is folded, `ı` and `İ` map to `i`, and casing is never locale-dependent (`'İ'.toLowerCase()` leaves a combining dot; `toLocaleLowerCase('tr')` would turn every English `I` into `ı`).
- A Spotify title is taken apart into the song's title, the credits and the version (`track.ts`): live, remix, acoustic, instrumental, or altered (sped up, slowed). The version decides which video is right: a remix of a track that is not one is rejected; the studio video for a live track is a weak second.
- Length (`duration.ts`): Spotify's duration is short by the crossfade time, up to 12 s (D-011), and YouTube's may be a second off. A music video may run two minutes (or half the song) longer for intros and outros; a lyric video or visualizer should be the song to within a few seconds; under half the song, or over 2.5 times it plus a minute, is not this song's video.
- Beyond the brief's reject list: an upload titled "Official Audio" is rejected like an art track, even on the artist's own channel, for the brief's own reason (a still image is no better than the album art the app shows). Melih can reverse this by removing `audio-only` from the cues.
- At most two searches per track (`queries.ts`): the artists and title as Spotify spells them, and, only if that finds nothing acceptable, the primary artist with the short title and "official video" (or the version words). No `-cover` style exclusions: the scorer rules those out, and a minus would also exclude a song with that word in its title.
- The quota guard holds back 5 of the 100 searches and 200 of the 10,000 units (`quota.ts`), because our count can fall short of Google's (a lost answer, a crash between sending and recording, a clock a minute off at midnight).
- The best five acceptable candidates are kept per track, so "wrong video" has somewhere to go.

## D-035 · 2026-12-14 · The source adapters, and what D-030 and D-032 had wrong

`src/main/resolver/sources/`. One HTTP client for all of them (`http.ts`), given its `fetch`, clock and sleep, so tests and the fixture replay can substitute them.

- The main process makes these requests with Node's own `fetch`, not through the browser session: no cookies, no page context, and the pages' CSP is not involved (the UI's `connect-src` stays `'none'`). What holds them to four hosts is `http.ts` itself: HTTPS only, the allowlist of D-032, no port, no credentials, and no `key=` in a URL. Redirects are not followed, except on the same host for the free sources: a merged MusicBrainz id answers 301 to the id it became (seen in the spike and again today).
- Pacing per host, one request at a time, counted from when the previous request finished: MusicBrainz 1 per 1.1 s; TheAudioDB 30 per 66 s; Wikidata and YouTube one at a time. The free hosts retry 503 and 429 up to five times after `Retry-After` plus 1, 2, 4, 8, 8 s. A request that would wait more than 30 s for its host is answered `busy` without being sent. YouTube is never retried here: every request costs quota, so the service decides.
- `search.list`: `part=snippet` (what the reference says to send) with `fields=items/id/videoId`, `type=video`, `videoEmbeddable=true`, 25 results, `safeSearch=none`.
  - 25, because a search costs the same whatever it returns, and in a live check a well-known Turkish song's official video came 7th and its lyric video 14th. Not 50, so that a search's ids and the free candidates fit in one `videos.list` call.
  - `safeSearch=none`, because the default filter can hide explicit videos that are not age-restricted. Age-restricted ones are rejected later from `contentRating.ytRating`.
- `videos.list`: one call for up to 50 ids, `fields` trimmed to what `VideoFacts` holds. Of a description only the first 1,500 and last 1,000 characters are kept: the scorer's cues are at both ends ("Provided to YouTube by" opens an art track's description, "Auto-generated by YouTube." closes it), and what nothing reads is better not stored.
- A malformed item is dropped and the rest are used; if every item is malformed the answer is `unexpected`. A video dropped this way is in neither `facts` nor `missing`, so it is never forgotten by mistake.
- Checked against the live API today, within a budget of 2 searches and 3 `videos.list` calls: an invalid key answers 400 with `errors[].reason: "badRequest"` and `API_KEY_INVALID` only in `details[]` (**D-030 did not say where**: a classifier reading only `errors[].reason` would call a refused key unexpected, so both are read); region `ZZ` answers 400 `invalidRegionCode`; a made-up id is simply absent; `viewCount` is a string. Not yet checked live: `part=snippet` together with `fields` (`part=id` was what the check used); the first fixture recording will show it.
- One real free lookup went through the adapters end to end (a public probe track): 8 requests, 3 MusicBrainz 503s retried, about 11 s; the video came from the recording's link and the channel from MusicBrainz and Wikidata.
- **Corrections to D-032.**
  - Audio recordings carry YouTube links too (4 probe tracks, 3 of them Turkish), so the audio recording is always looked up, then the video recording it links to.
  - The probe found most video recordings with a per-artist search (`arid:<id> AND video:true`) that D-032's "how each source is asked" left out. The adapter follows D-032 as written and will miss some of those; the plain search contained the probe's video recording in about 5 of 9 cases. Adding that search is a follow-up: it would save a YouTube search now and then, and it does not change which video is picked when the search runs.
  - "Found nothing" for the 7-day cache means "no channel": a record with ids and no channel is kept 7 days, one with a channel 30. An artist MusicBrainz does not know is not cached at all, and a lookup that failed is never cached.
- Official channels come only from MusicBrainz `youtube` relationships and Wikidata P2397 values that are channel ids (`UC…`). Handles and usernames are ignored: turning them into ids would need `channels.list`. "… - Topic" channels are never official.

## D-036 · 2026-12-14 · The resolver service: what happens when, and what it costs

`src/main/resolver/service.ts` and the modules next to it. It is told which track is playing (`setTrack`, from the song clock's `track` event) and keeps the `MatchSnapshot` the UI is sent. Everything it is given comes in through `ResolverServiceOptions` (`controller.ts`): the store, the key store, the two sources, the clock and the timers, so it is tested with fakes and a manual clock.

- A new track goes through, in order: its pin; its stored candidates (synchronously, with no network: the brief wants a cached video on screen within about 1.5 s); a stored "no video" verdict that is still believed; otherwise a resolution.
- A resolution waits 1.5 s first, so skipping through tracks costs nothing, not even a MusicBrainz request. Then the free sources get a 3 s head start (shorter since D-041; TheAudioDB and a cached artist answer in 1 to 2 s; a new artist on MusicBrainz takes 17 to 35 s and is not waited for, D-032).
- A free link is taken without a search only when it is clearly right: checked with `videos.list`, acceptable, a music video, on the artist's own channel, and with no reason against it. Otherwise the first query is sent, and the second only if the first left nothing that can be shown.
- When the free sources say more after the verdict (the artist's channel usually does), the track is scored again and the pick may change. It does not change under a user who has acted on the track in this play (a pin, a "wrong video").
- A track change aborts what is in flight, except the free lookup of a track that already has a verdict: it finishes in the background and is scored into what is stored, silently. Without that, a skip before MusicBrainz answers would lose the artist's channel for good, because the next play is served from the cache. At most three such lookups run; the oldest is dropped first.
- Quota (`youtube-gate.ts`). Every YouTube request goes through one gate: it checks the guard, records the cost before sending (YouTube counts failed requests too), raises the stored count to the limit when YouTube itself says the quota is used up, stops using a refused key, and drops a refused region for the session. While YouTube's last answer was "offline", a search is preceded by a one-unit `videos.list` probe: an hour's outage with its retries would otherwise use most of the day's searches.
- No searches left: the free sources get up to 60 s; if they find nothing the track is queued and the reason is `quota`. No key, or a refused one: the same, with reason `no-api-key`; the snapshot's `apiKey` says which. A curated link that cannot be checked (no key) is shown unverified, with confidence capped at 0.4, and is checked as soon as there is a key.
- How long a "no video" verdict is believed: nothing found or none left, 7 days; quota, until midnight Pacific; no key, until there is one; offline or failed, 5 minutes. Offline and failed are retried by themselves at 30 s, 2 min and 5 min while the same track plays.
- "Wrong video" rejects the video and steps to the next candidate; on a pinned video it also removes the pin. When nothing is left it looks further if it can (a search that was skipped, or the second query): how many queries a track has had is stored, so none is sent twice.
- A pasted link is checked with `videos.list` when there is a key (`not-found`, `not-playable`) and pinned on trust when there is none. A pin clears an earlier rejection of that video for the track.
- What is stored per track besides the candidates: the official channels it was scored with (what MusicBrainz and Wikidata said, not YouTube API data, so the 30-day deletes leave them) and the number of queries sent. A re-score with refreshed facts keeps both.
- Housekeeping. The 30-day rule: 5 minutes after start and every 6 hours, data past 30 days is deleted first, then facts older than 21 days are refreshed in batches of 50 (at most 10 calls a run, keeping 500 units back), videos YouTube no longer returns are forgotten, and the tracks they belonged to are scored again. The queue: 2 minutes after start and 5 minutes after each midnight Pacific, one queued track every 30 s, keeping 50 searches back for what is being listened to, giving way to the track that is playing.
- The key is decrypted once, when first needed, and kept in memory in the service only. No track name, artist, URI, title, video id or key reaches a trace line: `VIBES_TRACE` prints a `resolver` line per step with counts, times and codes, and the track as its per-run number.
- Wiring (`src/main/index.ts`). In a smoke run nothing is asked: one known video is shown (`fixed.ts`). With `VIBES_RESOLVER=off`, which the live check sets, Spotify is read and no video is looked for: the live check plays whatever is in Melih's Spotify, and that goes into no request made during development (D-029). Losing Spotify (`lost`) counts as "no track": a song nobody can follow gets no video. In an unpackaged build only, a key in `VIBES_YOUTUBE_API_KEY` (from `.env.local`) is used while none is stored (`dev-api-key.ts`).

## D-037 · 2026-12-14 · The match in the window: a `stop` command, a controls row, and wording that is Melih's to change

- The video shown is the match's and nothing else: the hand-picked video box of M1 is gone, and paste-to-pin replaces it.
- When a song has no video, nothing may keep playing. The player host has a new command, `stop` (the documented `stopVideo()`), and the stage hides the player and shows a message in its place; the two are never on screen together, so nothing is drawn over a player. A video is loaded only while the player is on screen, as before. What the player is told and when is a pure function (`src/renderer/src/player/stage-plan.ts`).
- The host now also honours a `pause` that arrives before YouTube's player is ready (the window went off screen during the first load): the video is cued, not played.
- Player errors that are the video's fault (`isVideoUnplayable`: 2, 5, 100, 101, 150) are reported to the resolver once per video, and it steps to the next candidate (D-019). Error 153 is ours (the Referer) and never is.
- Everything from the main process is checked in the preload before the page sees it (`parseMatchSnapshot` and friends in `src/shared/match.ts`), and everything from the page is checked in the main process before the resolver sees it (`src/main/ipc.ts`): the sender, the track URI's shape, video ids, and pasted text and keys of at most 2,048 characters, refused rather than cut. Errors are fixed strings, because Electron logs what a handler throws.
- The API key field is a password field that never enters the page's state: it is read once on Return and emptied at once. The page can never read the key back; the snapshot says only `missing`, `present` or `rejected`.
- Choices that are Melih's to change (kept neutral, D-025):
  - the controls live in a row of their own between the strip and the debug panel: "Wrong video", "Unpin", "Try again", the pin field and the API key, in the debug panel's type and colours;
  - that row costs 23 px, so at the smallest window (520x380) the player is exactly YouTube's minimum, 356x200;
  - every message and label, in `src/renderer/src/match/match-text.ts`;
  - the debug panel's `match`, `reasons`, `quota` and `queued` fields (`match-readout.ts`).

## D-038 · 2026-12-14 · Fixtures: recorded once from the real services, replayed offline

The brief asks for Vitest fixtures from about ten of Melih's tracks and a right top pick on at least nine. The ten are in `src/main/resolver/fixtures/tracks.json` (captured from his Spotify on 2026-12-13 with `npm run fixtures:capture`; committed by his choice, D-029).

- Two tools (`src/main/resolver/fixtures/`, `scripts/fixtures-record.mjs`, `scripts/fixtures-report.mjs`):
  - `npm run fixtures:record` resolves each fixture for real, through the app's own sources and resolver service, in real time, and saves what the services answered as `recordings/<id>.json`. It then asks for what the resolution did not need (the second query, details of every video found), so a tuned scorer's path can be replayed too. `--dry-run` shows the plan and the worst case.
  - `npm run fixtures:report` and `replay.test.ts` replay a recording offline through the same code, on a virtual clock that starts at the recording's time, and show the pick with its reasons (`--all`: every candidate scored).
- Recordings are YouTube API data: ignored by git, never committed, and deleted once 30 days old by both tools (D-031). So a fresh clone has none, and `npm test` skips the replays there rather than failing. Recording again costs at most 19 searches.
- A recording stores answers by meaning, not by URL: a search by its query and region, `videos.list` items by video id, a free source's answer by URL. A replay does not ask exactly what the recording run asked (everything answers at once, so calls are grouped differently, and a tuned scorer may need the other query), and it still finds its answers. A request the recording cannot answer is listed as a miss and fails the test, never silently answered.
- A fresh in-memory store per track, so the second track by an artist does not skip the artist lookup and every recording replays on its own. The sources are shared across the run, so the pacing per host holds.
- "Settled" is: a verdict, the free lookup finished, no request in flight, and nothing for 2 s. The service has no such signal of its own; the runner infers it (`runner.ts`).
- Spending is capped before it happens: the plan's worst case must fit `--budget`, every YouTube request is counted before it is sent, and any YouTube failure ends the run (failures cost quota too). The key is read from `.env.local` by the script, goes into a header only, and a recording in which it appeared would be refused. The recorder's use is not in the app's own quota count (it uses a throwaway store).
- The scripts run the app's TypeScript directly, compiled on load by the repo's own `typescript` (`scripts/typescript-hooks.mjs`): Node 26 has no `--experimental-transform-types`, and its type stripping cannot handle a parameter property. No dependency was added.
- The 9-of-10 gate is one summary test, not one per fixture (a per-fixture failure would make the one allowed miss impossible), and it applies only once every fixture is labelled and replayed. Until Melih has confirmed the labels (`expect`, `kinds`) it only reports.

**The first recording**, 2026-12-14, region `US` (what `app.getLocaleCountryCode()` gives on this Mac): 19 searches, 19 units, 74 requests to the free sources, about two and a half minutes. With the two searches of D-035, 21 of the day's 100 were used.

- `part=snippet` with `fields=items/id/videoId` works (the item D-035 left open).
- **The free sources gave no video link for any of the ten.** Every candidate came from the search. MusicBrainz and Wikidata named an official channel for two of the seven artists (three tracks). For a library of small artists, then, the free sources decide which channel is official and do not save searches; the budget is one or two searches for each new track. This is the measurement to hold Melih's Genius idea against (`docs/NEXT.md`).
- Nine tracks got a video, each from the artist's own channel or VEVO channel except one on the producer's channel, which passed at exactly 60. One got "no video": its only official upload is titled "Official Audio", which D-034 rejects. Whether that is the right answer is Melih's call.
- One real miss, fixed in the scorer's text module (`core/text.ts`): Spotify spells a title `FR££DOM`, YouTube `FREEDOM`, and the official video was rejected as another song. A money sign inside a word now stands for "some letter", like a censoring asterisk; `$` stays an `s`. Which letter is not guessed (`£` is an `E` here and an `L` elsewhere).
- Seen and left alone: a "slowed + reverb" fan edit is kept as the fourth candidate for a track whose own version is "sped up" (both count as altered). It is only reachable through "wrong video".

**Also from today's verification.**

- Migration 1 was edited in place when the two `tracks` columns of D-036 were added, because no build with a store had been committed. The one database with the earlier shape (the smoke run's, in the temp folder) made the packaged smoke check fail with "the store is in memory": the app could not prepare its statements and fell back, as designed. That file was removed. **From the M2 commit on, the schema changes only by adding a migration.**
- `npm run smoke -- packaged` does not build: it runs whatever is in `release/`. Twice today it "passed" against yesterday's app. Run `npm run package` first and look at the result's screenshot.
- The smoke check has a new step: the run's match is switched to "no video" and back. In a real window the player stops (22 ms in dev), its box leaves the layout, the message takes its place, and the video plays again afterwards. That is the first time the `stop` command and the hidden player ran outside unit tests.
- `npm run live` passed with the resolver wired in (and off, D-036). Spotify was put back; the volume read 27 for 28, the AppleScript quirk in D-027.

## D-039 · 2026-12-14 · Melih's answers on M2: the ten picks, "Official Audio", and branches

- **The ten fixture picks are right**, the "no video" for the track that has only an "Official Audio" upload included. They are in `tracks.json` as `expect`, so the gate in `replay.test.ts` now counts: 10 of 10, against the brief's 9. That is M2's acceptance target met.
  - `kinds` and `note` were filled in by Claude from the titles and the picks, not by Melih: one Turkish music video, one "feat.", one remix (a sped-up version), one deep cut with no video, and six `other` with a note on what each one tests. The set still has no live version, no visualizer-only track and no English video with a long intro.
- **"Official Audio" stays rejected** (D-034 stands). His rule: when a song has no music video and no visualizer, show the album art, or later a background video. Album art is M4's fallback. Background videos are a future spec of his, not written down yet (`docs/NEXT.md`).
- **Branches.** He asked for everything on `main` and the leftover branches deleted. M2 was fast-forwarded into `main` and pushed, and `m0-spike-scaffold`, `m1-now-playing` and `m2-resolver` were deleted here and on GitHub, each after checking that `main` contains it. D-002 still holds with one change: a milestone branch is deleted once it is merged.

## D-040 · 2026-12-15 · How the real player behaves around commands, measured for the sync lock

`node spikes/youtube/run.mjs lock` (about 7 minutes, then `analyse-lock.mjs`): 200 trials, ten of each case, in the nested-frame layout the app uses, dev build, on a good connection. For some trials the main process also filmed the player's rectangle and kept how much each capture differed from the one before, which says whether the picture was moving. Medians, with the range in brackets. "Lag" is how far the video ends up behind an ideal clock.

**The finding that matters most:** after every seek, play and load the player says `buffering` for about 300 ms (back to `playing` 262 to 372 ms after the command). During that time `getCurrentTime()` stands still while the picture already moves, and then jumps by 216 ms [204, 240]. So a time read in any state but `playing` is wrong by up to 240 ms, and drift may be judged only from `playing` reports that come after the player has left that state and returned to it. D-012 read this as a frozen picture; the films show at most about one held frame. What a seek costs is its lag, not a visible stop.

| Command                                        | Lag, ms        |
| ---------------------------------------------- | -------------- |
| Seek while playing, up to 5 s                  | 67 [55, 95]    |
| Seek while playing, 60 s                       | 75 [59, 124]   |
| Play after a pause, no seek                    | -14 [-23, -1]  |
| Seek while paused, play 1.2 s later            | 50 [48, 53]    |
| From paused: play then seek, or seek then play | 59, or 65      |
| Load                                           | 280 [251, 367] |
| Load, pause at once, play 1.5 s later          | 81 [63, 102]   |

- A seek while paused stays paused, does not buffer, and the time then reads exactly the target.
- Of several seeks within 100 ms only the last decides where the video ends up, but each one shows a frame on the way.
- A load with a pause right behind it ends in neither: black, `unstarted`. Cueing is black too and starts no faster than a load. So a video for a paused song is loaded, allowed to start, and then paused.
- `loadVideoById` fires a `paused` state change 8 to 16 ms after the call, every time. It means nothing.
- The old video's time and length are gone within 4 ms of a load, so a report never mixes the two videos. For 5 to 15 ms the getters return `undefined`; the host's status then fails validation and is dropped, as it should be.
- The end: `ended` comes up to 0.08 s before the reported length, and the length is only good to about 1 s (whole seconds until the video plays; the first video of a player was reported as 214 s throughout, for 213.06). A seek or load past the end starts the video again from 0. Shortly after a command near the end a passing `ended` appears. So the lock stops the video 1 s before its reported end.
- The creator's end-screen cards were on screen during the last 10 s or so of the test video. They are part of the video, no state announces them, and nothing may be done about them.

Not established: a slow connection (D-012 saw seek lags up to 246 ms), pauses over 15 s, sleep, the packaged build, and which frame is really on screen: every lag comes from `getCurrentTime()`.

## D-041 · 2026-12-15 · The free sources' head start ends when the quick one has answered

Melih noticed in his first run with real songs that the song starts at once and the video arrives later. Part of that wait bought nothing.

- **What it was.** A search waited up to 3 s for the free sources, because a link from them saves one of the day's 100 searches (D-036). Only the end of the whole lookup ended the wait early, and MusicBrainz, at one request every 1.1 s, is almost never done by then: nine of the ten fixture recordings waited the full 3 s, and none of the ten got a link (D-038).
- **Measured.** TheAudioDB through the app's own code, for the ten fixture tracks, 35 lookups: its part takes 0.16 s at the median and 0.40 s at most (a second title tried). Connections that had gone cold made no difference.
- **What it is now.** The head start ends as soon as the quick answers are in (`FreeFindings.quickAnswered`: TheAudioDB's, and an artist's channels from the cache), and after 1 s at the latest. A link from MusicBrainz takes two requests 1.1 s apart, so it could never arrive within that second and is not waited for; it is scored when it comes, as before. On the fixtures the search goes out about 2.8 s sooner.
- **What it costs.** A link on a channel that only MusicBrainz knows to be the artist's no longer saves the search. The pick is still corrected when the channel arrives.
- **What did not change.** The 1.5 s before anything is asked, which keeps skipping free. With no searches left or no key, and in the background queue, the free sources still get up to a minute.

The trace's `head-start` line says why the wait ended (`quick`, `complete` or `cap`). Not yet seen in the app with a real song. Revisit if `cap` turns up often.

## D-042 · 2026-12-15 · The offset: one per track and video, the user's or a guess

`video time = song position + offset - output latency` (`src/shared/sync.ts`).

- **What belongs to what.** The offset is how many seconds into the video the song's 0:00 lands, so it belongs to one video of one track. The output latency is how late the listener's headphones or speakers play a sound, so it is one setting for the whole app (0 to 3 s). A video that was found late changes neither: it only starts further in.
- **Whose offset it is** travels with it. `user`: set or confirmed by the user, and the only kind that is stored (`offsets`, migration 2). `expected`: 0 s for a lyric video or visualizer as long as the song, with nothing to confirm. `guess`: 0 s for everything else, shown as "unconfirmed sync". Any nudge makes the offset the user's.
- **"As long as the song"** is the scorer's own window, from 5 s shorter to 17 s longer. It is that wide because crossfade can shorten the length Spotify reports by up to 12 s (D-011, D-027).
- **No cleverer first guess yet.** The brief asks for intro-length heuristics tested against the fixtures. Nobody has measured where the song starts in any of them, so there is nothing to test against. Six of the nine picks are 1 to 5 s longer than their song, and for four of those the difference is about 4 s, the crossfade time set on the Mac they were captured on: the extra length is probably not an intro at all. Offsets set by hand are what a heuristic should be tested on.
- **This adds a fourth thing that may not be lost** to the three in D-033: pins, rejections, settings and now offsets. They are copied out of a damaged file like the others.

## D-043 · 2026-12-15 · The sync lock: one pure engine that decides every command

`src/renderer/src/sync/`. `stepSync(state, input)` returns at most one command for the player and the time it wants to be called again. It has no clock, timers or I/O. Nothing else in the app commands the player.

- **Why one reducer.** Loading, pausing off screen, stopping at the end and correcting drift used to be separate rules that each watched the player. With drift corrections among them, two rules could answer the same report. One ordered list of rules cannot contradict itself, and whole songs can be run through it in a test.
- **Reports are numbered.** Every command carries a number and every status says which command it comes after. A `playing` report counts only once the player has been seen in another state since the command (D-040), or after a second. So each status goes to the engine by itself, straight from the message handler: React may merge two that arrive together, and the one lost could be the one that matters.
- **Drift under 100 ms is left alone.** The brief suggested correcting beyond about 250 ms, but its acceptance target is a steady drift under 150 ms, so the line has to be lower. A seek lands within about 30 ms of where it is aimed, so correcting less than 100 ms would cost a visible jump for little.
- **It does not stutter.** Drift is the median of the last five reports. A drift just over the line must last 2 s; from 1 s of drift there is no wait. Corrections are at least 2 s apart, and that gap doubles, up to 16 s, when they do not help (a stalling connection, an ad in front of the video).
- **It aims ahead** by the player's lag: 70 ms for a seek and 280 ms for a load at first, then what its own last five showed. The first load of a run is aimed 690 ms ahead (D-046).
- **Spotify's clock** runs ahead for half a second after a play, seek or track change (D-027). The video follows at once, but drift is not judged until 750 ms after.
- **No speed changes.** Only seeks. The brief advised against counting on `setPlaybackRate`.
- **A video shorter than its song** is stopped 1 s before its end, so that YouTube's end screen never shows, and leaves the stage for a message, as when there is no video. M4's fallbacks go there. Seeking back in the song brings it back.
- **A nudge** waits 300 ms for the next click, so a burst ends in one seek. Meanwhile there is no drift reading: the video is still where the old offset put it. (The first version read it anyway, called itself locked a second off, and could learn a seek lag 100 ms too long from it.)

Not measured: ads in front of a video, and real sleep (the engine treats 5 s of silence on screen as one).

## D-044 · 2026-12-15 · The sync controls: a second row, neutral, and Melih's to change

- **A row of its own** under the match controls, so nothing overlaps the player. It is 23 px, so the smallest window went from 380 to 403 px to keep YouTube's 200 px minimum, and the smoke window to 640x480.
- **Order:** offset, the four nudges, "Song starts now", then whatever comes and goes ("unconfirmed sync" with "Sync is right", or "Reset"), and the output latency at the far end. The badge first sat beside the offset, and the first nudge removed it and moved every button under the pointer.
- **"Song starts now"** sets the offset to the time of the frame on screen. The latency does not enter into it: it delays what is heard, not what is seen.
- **With no video** the offset controls are there but disabled, so that nothing jumps when one arrives.
- **The words** are all in `src/renderer/src/sync/sync-text.ts`.
- Known: under about 800 px of width the row scrolls sideways, so in a narrow window the latency field can be out of sight.

## D-045 · 2026-12-15 · Stand-ins for a song and for the resolver

- **A smoke run plays a made-up song** (`src/main/now-playing/simulated.ts`), read by the real engine and song clock, so that the lock runs against the real player without Spotify. It can be paused and sought by the check.
- **`VIBES_RESOLVER=fixed`** gives every track one known public video and asks nobody about the track. It is for measuring the lock against Melih's own Spotify, where what he listens to may go into no request (D-029).
- **The trace** has two more kinds of line, `player` and `sync`: numbers and fixed words, never a video id.

## D-046 · 2026-12-15 · The lock measured: against the real player, and against Melih's Spotify

Both checks work the drift out for themselves and do not take the lock's word: video time minus where it should be, from the player's reports and the song's own position.

**The smoke check** (made-up song, real player, packaged build, about 75 s) now runs the lock through a pause, two long seeks, "+1 s" and "Reset" pressed in the window, every return to the screen, and the end of the video.

- A step passes when the video is in step (under 150 ms, the brief's target) within 5 s and stays so. 5 s leaves room for one correction, not two.
- If a command took over 1 s to play, or landed far behind where it was aimed (250 ms for a seek, 500 ms for a load), the step is `slow-network`, which makes the run inconclusive rather than failed. More than four commands in one step is stutter and always a failure.
- The hard timeout is 150 s.
- 14 runs whose lock steps counted: median drift at most 70 ms in every step, in step 0.25 to 0.9 s after most, `ended` never reported, player and message never on screen together.

It found two things, both fixed:

- **The end of a video could come 250 ms late** (3 runs of 11), and so could the start of one that waits for the song. Less time was left than the clock can tell apart, so no timer was set and only the player's next report brought it about. Since the fix the lock has stopped the video 995 to 1,010 ms before its end (it aims for 1,000).
- **The first load of a run landed about 160 ms ahead** and stayed there for 2 s. It was aimed 850 ms ahead, a number from M0; the measured lag is 694 ms at the median (664 to 795). Aimed 690 ms ahead, it landed within 67 ms in three runs with no correction.

**`npm run live -- --lock`** (Melih's Spotify, dev build, one known video for every track) ran once:

| What                                            | Result                                              |
| ----------------------------------------------- | --------------------------------------------------- |
| Steady drift, 62 reports                        | median -7 ms, p95 9 ms, worst -78 ms                |
| In step after play, seek or track change        | 1.4 to 2.9 s                                        |
| Video paused after Spotify's pause              | 0.31 s, then put on the song's exact frame          |
| Corrections for drift                           | 3, each within 3 s of an event, none in steady play |
| Helper killed, app frozen for 25 s              | the video played on, 5 ms off                       |
| Playing while paused, without a song, or unseen | never                                               |

- The three corrections have one cause: Spotify says "playing" 75 to 350 ms before the sound moves (D-027), so the video starts up to about 0.2 s ahead, and is put right 2.6 to 3 s later. Starting the video a little late on purpose, or correcting sooner after an event, would shorten that. Not done: it is inside the target, and Melih has not seen it yet.
- The step that reopens Spotify could not be judged, because Spotify's window opened over the app.
- Not covered: loading another video at each track change (there is one video for all), ads, Bluetooth, real sleep, and a slow connection.

## D-047 · 2026-12-15 · Melih's answers at the start of M4

- **Background videos.** For now the album art. Later, perhaps, studio sessions and clips of the artist, with the album art as the last resort. What M4 takes from it: when a song has no official video, the app goes looking for a live or studio clip of that song (D-049). Clips of the artist that are not of the song stay for later.
- **No slideshow in M4.** The brief has one of artist photos and the artist's other covers. He was asked whether "album art for now" leaves it out, was told that photos can show the wrong artist for a small name, and took that suggestion. So no Deezer, fanart.tv or Wikimedia requests yet.
- **Look and layout**, all as suggested to him: a still cover over a slowly moving blurred copy of itself; lyrics beside a video only where there is room to spare, with a button that forces them; on an ultrawide the video in the middle, lyrics on its right, cover and track on its left; full screen without the control rows and the debug panel; the mini player on top of other windows by default and dragged by its text strip.
- **No lyrics in the mini player.** His words.
- **His Spotify** may be used by the live check in this session (D-020).
- Subagents only for a large, separate piece, announced first. None is planned for M4.

## D-048 · 2026-12-15 · Lyrics: LRCLIB's search, not its exact lookup

Measured with `spikes/lyrics/probe.mjs` on the ten fixture tracks.

- **The brief's `/api/get` finds 4 of 10.** It wants the song's length to within about 2 s, and crossfade makes Spotify report it short (D-011): here by about 4 s. Leaving the album out changed nothing.
- **`/api/search` finds 8 of 10**, 7 of them with times: title and artist only, up to 20 entries, about 0.2 to 0.6 s. The two without any are a small artist's song and a sped-up version. So the app searches, and judges the length itself.
- **The entries need judging.** The same text comes several times, with lengths from 244 s short to 167 s long. Where the length fits, times can still differ between entries by a second or two, so the version most entries agree on is the one to take.
- **The User-Agent** is the app's name and version, without the contact of D-029: LRCLIB asks for a descriptive one, not for a contact, and that decision named the services it was for.
- **What is taken** (`src/main/lyrics/pick.ts`): an entry named like the track counts; its times are used only if it is the same version and from 3 s shorter to 14 s longer. Otherwise its words are shown without times. With that, and asking for the title without credits and versions, the app finds lyrics for 9 of the 10, 7 with times: the sped-up track gets the original's words as plain text.
- **When it asks:** once per new song, after it has played 1.5 s. What is found is kept for 90 days and "none" for a week, in a table of its own (migration 3). With `VIBES_RESOLVER=off` or `fixed` LRCLIB is not asked either, so a test that plays his Spotify still tells nobody what is playing.
- `lrclib.net` is the fifth host the main process may call (`sources/http.ts`): one request at a time, at most two a second, which is our own limit. The pages' CSP is unchanged.
- The probe prints coverage only, never a line of lyrics, and asks only about the committed fixture tracks.

## D-049 · 2026-12-15 · No official video: look for a live or studio clip, and let it play freely

- **A third search**, "artist title live session", only for a song with nothing to show after the first two, and never for a remix, a live or a sped-up track. A song with no video now costs three of the day's 100 searches instead of two.
- **A live clip no longer ends the search.** Before, one found by the first query was taken and the search for the video itself never sent. Now only a video of the song does that.
- **A lower line for such clips** (`CLIP_ACCEPT_SCORE`, 45 instead of 60), but only on a channel that could have filmed them: the artist's, or one on a new list of stations and studios known for it (`SESSION_CHANNELS`: KEXP, COLORS, Akustikhane and so on; Melih can add to it). At 60 the artist's own "Song (Canlı)" was turned down unless its title also named the artist. A fan's concert recording still is.
- **They play loosely.** Another performance has its own tempo, so no offset fits. The clip starts at its beginning, goes round again 1 s before its end (so YouTube's end screen never shows), pauses with the song and ignores seeks. This is a fourth origin of the offset, `loose`, which travels with the video like the others.
- **Except** a live track with a live video of the same length, which may be the same recording: that one is locked, with a first guess.
- **"Song starts now"** on a loose clip gives it an offset of the user's, which locks it. "Reset" lets it loose again. Nudges are disabled while there is no offset to nudge.
- **On the fixtures** nothing changed: the same ten picks. The one track with no video was searched for again and has no live or studio clip either, so no real track has shown a loose clip yet. The behaviour is tested against the simulated player only.

## D-050 · 2026-12-15 · The album art screen, and where things go around the video

- **Cover over backdrop.** With no video the stage shows Spotify's cover, still and sharp, never larger than its 640 px. Behind the whole window lies a blurred copy of it that drifts slowly. It is also what the empty space beside a video shows. It is blurred at a tenth of the size and scaled up, so a large display costs no more than a small window, and "reduce motion" stops it. It is the bottom layer, so it cannot cover the player.
- **One pure function decides the panels** (`src/renderer/src/layout/layout.ts`), from the size of the space between the title bar and the strip:
  - room for 280 px on both sides (an ultrawide): cover and track on the left, the video in the middle, lyrics on the right, which stays empty when there are none so that the video does not move;
  - room on one side only: the lyrics there;
  - no room: the video alone, and a "Lyrics" button that makes the video smaller for them (26% of the width, never below a 360 px player). The choice is remembered.
  - no video: cover on the left half, lyrics on the right half, from 600 px of width.
- **A 16:9 or 16:10 window has no room by itself**, so on Melih's built-in display lyrics beside a video always need the button.
- **The current line** comes from the song clock less the output latency, like the video. One timer waits for the next line; nothing runs in between or while the song is paused.

## D-051 · 2026-12-15 · Normal, full screen and mini are one window

- **One window, one page.** A second window for the mini player would load the player again. `src/main/view.ts` owns the mode and moves the window; the page only shows fewer rows. Checked in the running app: normal, full screen, Esc, mini and back, with a single `load` sent to the player.
- **The window has no title bar of its own** (`titleBarStyle: 'hidden'`), because a frame cannot be taken away later. The page keeps a 32 px row for dragging in the normal window, so no size changed.
- **The video keeps 6 px from the mini window's edge.** macOS rounds the window's corners and would cut off the player's, and nothing may crop it. The mini player starts at 480x270, which YouTube recommends, and stops at 360 px of width. It is dragged by its text strip and remembers its place, size and whether it stays on top.
- **Full screen is macOS's own**, so the green button gives the same layout. With several displays the button asks once which to use and remembers it; "▾" asks again. The window goes back to where it was afterwards. Esc leaves; the main process listens for it, because the keyboard may be in the player's frame.
- **Not possible yet:** the mini player above another app's full-screen window. It needs a window setting that also changes how the app shows in the Dock; left for M5.
- **Checked by:** unit tests with a simulated window, a new step in the smoke check (mini and back: the player whole, large enough, playing, not loaded again), and a run of the real app through full screen on one display. Full screen on a second display has only been tested with the simulated window: this Mac had one connected.

## D-052 · 2026-12-15 · M4's live checks: no clean pass overall, and why that is accepted for now

`npm run live -- --lock`, twice, with the same code. The limits were not changed.

|                                        | First run                              | Second run                                                 |
| -------------------------------------- | -------------------------------------- | ---------------------------------------------------------- |
| Verdict                                | fail (one step)                        | inconclusive, nothing failed                               |
| First play                             | **in step after 4.09 s, limit 4.00 s** | in step after 1.42 s                                       |
| App frozen for 25 s                    | pass                                   | not judged: Spotify was paused during it, not by the check |
| Spotify opened again                   | not judged: its window covered the app | the same                                                   |
| Steady drift, median / 95th percentile | 10 / 23 ms                             | 10 / 21 ms                                                 |
| Every other step                       | pass                                   | pass                                                       |

- **The failed step.** Spotify said "playing" about 0.2 s before its clock moved (D-027), so the video was 196 ms ahead. The lock corrected it after 2.85 s and read 11 ms at 3.6 s. The check goes by the player's reports, about one a second, and the next came at 4.09 s.
- **Not from M4, as far as the code shows:** what M4 added to the sync engine runs only for loose clips. It is slower than anything M3 recorded after a play (1.4 to 2.9 s, D-046), though, so M3's range was too narrow.
- **What would cure it** is what D-046 left open: correct sooner after a play, or start the video a little late on purpose. Not done here; it changes the lock's numbers and needs its own measurements.

## D-053 · 2026-12-15 · The first seconds after a play: two ways Spotify starts, and the lock's answer to both

D-052 left the first play to be cured: the video 0.2 s ahead, in step only after 4.09 s. One play per live check says little, so `npm run live -- --plays` now plays and pauses 21 times, after a 2.5 s pause, a 12 s pause and a seek while paused in turn, and reports each start (`scripts/live-plays.mjs`). It judges nothing, and the live check's limits were not touched.

**What it found.** Spotify starts in two ways, and D-027 knew one of them:

- **After a plain pause** it goes on about 255 ms past where it said it had paused, and moves at once. Its first reading is 370 to 855 ms past the paused position, and right.
- **After a seek while paused** its first reading is the paused position, which then stands still for 63 to 90 ms. D-052's first play, of a Spotify that had been paused for long, is of this kind with a longer stall.

**What was wrong.**

- On a resume, a gap of up to 500 ms was put down to Spotify's clock running ahead. After a plain pause the gap is real, so most videos followed 0.4 to 0.55 s **behind** for over two seconds. Nobody had seen it: the live check's two plays both come after a seek while paused, or a long wait.
- What was off after a song event was watched for up to 2 s to see whether it would go away. How a video started does not go away.

**What changed** (`sync-engine.ts`, `sync-tuning.ts`):

- On a resume the clock is blamed for no more than the time since the event, and 350 ms at most (`MAX_ANCHOR_LEAD_MS`). Anything beyond that plus 100 ms is sought at once.
- Until the video has been in step once since a play, seek or track change, a drift over the tolerance is corrected as soon as the anchor has settled (750 ms). The player's reports from while it settled count, because each is judged by the anchor as it is now. After that the 2 s patience is back.
- Starting the video late on purpose (D-046's other idea) was not needed.

| 21 plays each                       | Before        | After         |
| ----------------------------------- | ------------- | ------------- |
| More than 150 ms off at the start   | 9             | 0             |
| Needed a correction                 | 9             | 0             |
| In step after, median / worst       | 0.96 / 2.70 s | 0.46 / 0.54 s |
| In step after a short pause, median | 2.49 s        | 0.46 s        |

`npm run live -- --lock` afterwards: every step it could judge passed, in step 1.06 to 1.80 s after each play, seek and track change (the check hears the player once a second, so about a second of that is the check's), steady drift 19 ms at the median and 23 ms at the 95th percentile. `npm run smoke -- packaged` passed. Not met again: a first play with a long stall, as in D-052. The simulated Spotify has it (75 to 350 ms), and the lock is in step within 1.5 s there on all eight seeds.

**The window of a live check** now stays on top without taking the focus (`VIBES_ON_TOP=1`, development only), and a run whose window cannot be seen stops before it plays anything. One 21-play run was lost to a browser window.

**A correction to D-046 and D-052.** The step that reopens Spotify is not judged because Spotify's window covered the app, they say. It is because Melih's Spotify is in full screen: reopening it takes the Mac to that Space, where vibes cannot be seen and rightly plays nothing. It can be judged only with Spotify in an ordinary window.

## D-054 · 2026-12-15 · Melih's answers at the start of M5

- **Signing:** a free self-signed certificate in his login keychain. No paid Apple Developer account; that is for sharing builds (M9).
- **Icons:** he picks from options drawn for him, for the menu bar and for the app. The menu bar shows an icon only, no song title.
- **Dock:** the Dock icon stays, next to the menu bar icon.
- **Hotkeys**, all with ⌃⌥⌘: V show or hide, M mini player, F full screen, X wrong video, J and K nudge the video 0.1 s earlier and later. He uses no window manager.
- **First-run setup** in English only, with the words proposed to him.
- He had no further ideas for M5. Intro offsets for music videos stay for later.

## D-055 · 2026-12-15 · Packaged builds are signed with this Mac's own certificate

`npm run signing:create` makes "vibes local signing", a self-signed code-signing certificate, in the login keychain (`scripts/signing-identity.mjs`); `npm run package` signs with it through `scripts/sign-mac.mjs`, and ad hoc on a Mac that has none.

- **Why.** macOS ties the permission to control Spotify, and access to the key `safeStorage` encrypts with, to the app's signature. The designated requirement is now the bundle ID and this certificate, so it is the same for every build, where an ad-hoc one changed each time (D-013).
- **Why a signing step of our own.** electron-builder looks only for certificates macOS trusts. Marking ours as trusted would have been more than is needed: `codesign` and the permission system work without it.
- **What it is not.** Nobody else's Mac trusts it. Sharing builds still needs a Developer ID and notarization (M9).
- The private key is made in a temporary directory that is deleted, cannot be exported from the keychain, and may be used by `codesign` only. If it is lost, a new one costs one more round of prompts.
- No timestamp from Apple's server, so packaging works offline.
- To be confirmed by Melih: that the permission survives a rebuild (`docs/NEXT.md`).

## D-056 · 2026-12-15 · M5: the app around the window

**Closing the window hides it.** vibes stays in the menu bar with its page and player as they were, paused like any window that cannot be seen; only quitting destroys the window (`src/main/main-window.ts`). A full-screen window leaves full screen first, because macOS does not hide one well. Opened by macOS at login, vibes starts without a window.

**A new song is not looked up while the window is hidden or minimized** (`src/main/track-gate.ts`). With vibes open all day, every new song would cost one or two of the day's 100 YouTube searches for a video nobody sees. The latest song is looked up when the window is back, so its video then takes a moment longer. A window that is covered or on another Space still looks songs up: it can be back any moment.

**One list of commands** (`src/main/commands.ts`) for the menu bar, the app menu and the hotkeys. Each view's command goes there and back. "Wrong video" and the nudges do nothing while the window is away: a key pressed in passing must not reject a video nobody sees. Mini player and full screen can now be reached from each other, through the normal window.

**The menu bar's menu is built at each click** from the current state (`menu-bar-menu.ts`, pure), so nothing has to keep it up to date. The app menu replaces Electron's default, which offered "Reload" and the developer tools; those are left in development only.

**Hotkeys** (`src/shared/hotkeys.ts`, `src/main/hotkeys.ts`) need two modifiers or a function key, so that they cannot take a shortcut apps use. They are recorded by the key's place, because ⌥ changes what a key types. One macOS refuses is shown as in use. A shortcut given to a second command leaves the first.

**The settings are a small second window** with the same page, preload and bridge; it has no player, so there is still one. The YouTube key and the output latency moved there from the rows under the video. Open at login is macOS's own setting and is read from it, never stored.

**First-run setup** (`src/main/setup.ts`) shows in the main window until it is done. Nothing is sent to Spotify before the first Continue, so macOS asks after vibes has explained why. Every step can be passed without doing it. It is skipped in the smoke check and whenever `VIBES_RESOLVER` is set; `VIBES_SETUP=show npm run dev` shows it again. Melih's words are used as agreed (D-054); the short status lines around them are new.

**Two links out of the app**, opened by name so that the page can never choose an address (`src/main/help.ts`): System Settings > Automation, and Google's page on getting a YouTube API key.

**A disk image** with `npm run package:dmg`. It is for this Mac: the app is not notarized, so another Mac would refuse it (D-054). No update feed goes into the app, because it does not update itself.

Checked: closing, the Dock, a second start, closing from full screen and quitting, in the running app with the page's state kept; setup from start to player; recording and resetting a shortcut; all six registered with macOS; the smoke check on the app signed with this Mac's certificate. `npm run live` on the finished version: every step passed, at the third try. The first found Spotify playing and the second could not mute it, a moment after it had been paused; both stopped before playing anything. Not checked: a press of the real hotkeys, and the menu bar's menu on screen (`docs/NEXT.md`).

## D-057 · 2026-12-15 · The icons: "Levels", for now (superseded by D-076)

Melih chose option B, sound levels in the shape of a play button, for the app and the menu bar, and wants to be able to change it later. So the drawings are the source, and everything else is made from them:

- `build/icons/app.svg` and `build/icons/menu-bar.svg` are the ones in use. To change one, replace the file, run `npm run icons`, then package again.
- The three options stay in `build/icons/options/`, with a page that shows them side by side (`index.html`).
- The menu bar's drawing has to be black on nothing: macOS colours it.

## D-058 · 2026-12-16 · Melih's answers at the start of the improvements

The list is in `docs/NEXT.md`; he approved the order suggested there.

- **Full screen's song name** (item 2): an option in the settings, not a change for everyone.
- **YouTube's own controls** (item 4): build it as an experiment and see how it works.
- **The captions he saw were YouTube's own**, not part of the picture.
- **Options per song:** the ones suggested (cover or video, lyrics shown, the lyrics' times) for now; more may come later.
- **The packaged app works** for him: its first run, the permission and the key are no longer open checks.

## D-059 · 2026-12-16 · Larger nudges, and an offset that can be typed

The sync row has −5 s and +5 s next to the four nudges it had. The offset beside them is now a field: it shows the offset in force, follows the nudges, and takes what is typed on Return or on leaving it. It takes seconds with either minus and a decimal point or comma, and refuses anything else, or more than an hour. Typing an offset for a clip that plays freely locks it to the song, as "Song starts now" does.

In the smallest window (520 px) everything up to "Song starts now" still fits without scrolling. The hotkeys keep their 0.1 s.

## D-060 · 2026-12-16 · Full screen: the video has the whole height (its 16:9 part, and the mouse over the player, superseded by D-074)

YouTube forbids a name laid over the video, see-through or not, so the strip goes where the video is not (`src/renderer/src/layout/strip-place.ts`, pure):

- **An ultrawide:** at the foot of the left panel, without the name, because the panel above it has it.
- **A MacBook or another 16:10 display:** in the black bar under the video. The video never moves.
- **A 16:9 display:** there is no bar, so the video gives way by 40 px while the strip shows, and grows back. Never animated: a fade there would lie over the growing video.

It shows for 6 s when the song changes and 2.5 s after the mouse moves or a key is pressed, and stays while the mouse rests on it, or while there is no song and it says why. The mouse pointer goes with it. **The setting** (Melih's choice, D-058) is "Always name the song in full screen", off at first; with it on, the strip stays in the same places.

**A page is not told about a mouse over another origin's frame**, and cannot hide the pointer there. So while the strip is away, and for 0.6 s before it goes, the player's frame has `pointer-events: none`. The first move ends that, so by the time anyone clicks the player answers as always. Chromium also sends a move when the page changes under a mouse that is still; one at the same place is ignored.

`npm run smoke -- preview --full` adds full screen to the smoke check. It is not part of the plain run, because it takes the display for about 20 s.

## D-061 · 2026-12-16 · Cover or video, lyrics or not: chosen per song

**"Cover" and "Lyrics" in the strip act on the song that is playing, and are kept with it** (`src/main/showing.ts`, `src/shared/showing.ts`). What songs without a choice of their own do is in the settings, under "Every song". A choice that is what every song does anyway is not kept, so that the song goes on following the setting. "Lyrics" was one switch for all songs until now; its stored value became the setting.

**"Lyrics" can now also hide them**, on an ultrawide and beside the cover too, so the button shows whenever there are lyrics and room for them.

**The lyrics' times can be moved**, per song, by ±0.5 s or a typed number up to 60 s, at the end of the sync row. Plus shows them later. This is for LRCLIB's versions that disagree (D-048).

**The player is stopped while the cover shows**, not paused, as for a song with no video: nobody can see it. Back on the video, it is loaded where the song is. "Wrong video", the pin field and the offset are not offered meanwhile, and their hotkeys do nothing, because they are about a video that is not on screen.

**A song that shows its cover is not looked up on YouTube** (`src/main/track-gate.ts`), only its lyrics, which saves the day's 100 searches. It is looked up the moment the video is wanted. A video found before stays found.

**The order of the news matters.** For a new song the window hears what to show first, then the match, then the song. `useShowing` keeps the last decision for the old match until the new one is there; otherwise every change of song would stop the player for a moment before loading the next video.

**Stored** in a table of its own (migration 4), as the user's data: kept through every expiry and copied out of a damaged file.

**New hotkey:** ⌃⌥⌘C for cover or video, also in the menu bar and the View menu. The letter is Claude's choice; it can be changed in the settings like the others.

## D-062 · 2026-12-16 · What YouTube draws over its video, and when, measured

`npx electron spikes/youtube/chrome.cjs` (about a minute, `--controls=0|1`): the app's player parameters in the app's nested frames, a picture every 250 ms, and how visible each thing is from its computed style in YouTube's own frame. Only the spike looks in there; the app never does. Four videos. The times are from the five runs after the spike had learned YouTube's new names for these parts (three with `controls: 1`); the pictures of one earlier run agree.

| After                                      | Title, channel, pause button, "More videos" and logo |
| ------------------------------------------ | ---------------------------------------------------- |
| A load: the first one, and every next song | until 4.25 s                                         |
| A seek, also one of 0.3 s                  | from 0.25 to 4.0 s                                   |
| A play after a pause                       | until 4.25 s                                         |
| A pause                                    | not at all, except in one run                        |
| A change of speed (1.25 and back)          | not at all                                           |

- **Two readings stand out:** one load of thirteen kept it until 6.5 s, and one pause of five brought it for 2 s. The Mac was in use, so a mouse passing over the window may have done it. Not looked into.
- **`controls: 1` changes none of it**, and adds its own buttons for the same 4 s.
- **So every correction of the lock brings the title back.** In steady play there are none (D-046), but one that comes 2 s after the start makes 4 s into 6.
- **It cannot be removed.** No documented parameter does it, and covering, cropping or starting the video unseen are all forbidden.
- **Speed changes are exact enough to correct with.** Ten trials of 0.4 to 1.6 s at 1.25 or 0.75: the video moved by a quarter of that time, less 18 to 30 ms every time, and nothing was drawn. D-043 ruled speed changes out on the brief's advice, with no measurement of our own. Not changed here: it is the lock's central rule, so Melih decides (`docs/NEXT.md`).

## D-063 · 2026-12-16 · YouTube's own controls, as a setting

**"Show its own controls over the video", off by default**, creates the player with `controls: 1`. That is the only documented way to captions and quality. Tried with the real player in the real window, with a made-up song:

- **Captions** were on from the start, with nothing stored and nothing asked for. One press of CC turns them off for the next videos too, after a restart too, and also once the setting is off again. YouTube keeps that choice practically for good.
- **Quality** can be chosen in the menu under the gear, up to 2160p, and is kept the same way for about a year. Left alone, YouTube goes by the size of the player: 480p in the smallest window, 1080p at 1120x760, 1440p at 1500x900 (Retina). So a larger player does get a better one. The debug panel shows it, from `onPlaybackQualityChange`.
- **So the setting is needed once**, and can then be off again. The settings window says so.
- **Pressing the rest does no harm.** Pause is undone at once and the video is in step 0.7 s later; a seek is put right in 1.1 s. Unmute is never heard: the window itself is muted, and the host mutes the player again within 250 ms. Another speed is set back to normal by the host (`onPlaybackRateChange`), or the lock would seek for ever. The title and "More videos" open the browser, as they did before.

**The player must be created again for it**, so the main window's app starts again when the setting changes (`Root.tsx`, by key), which resets the lock with it. The host is told in the `hello`, and now says `ready` only in answer to one, so that no player can be created before the host knows.

## D-064 · 2026-12-16 · Small corrections by speed, not by seeks

Melih said yes to it. It replaces "No speed changes" in D-043.

**Why:** YouTube shows the title, a pause button and more for 4 s after every seek, however small, and nothing after a change of speed (D-062).

**What the lock does:** where the video has at most 400 ms to go, for drift or for a nudge, it plays at 1.25 or 0.75 for up to 1.7 s. Further than that it seeks, as before. A song that was sought and a resume in the wrong place still get a seek: the first is a jump anyway, and a play shows the title by itself.

**Measured** (`npx electron spikes/youtube/chrome.cjs --rates`, 16 trials of 0.2 to 1.6 s on two videos, timed by the page):

- The video goes where the speed takes it, less 21 ms [14, 26], whichever way it was moved. The lock allows for that.
- The player says `playing` throughout, with no `buffering`. Its time is steady within 280 ms of the speed being normal again, in 15 of 16 trials. So the lock believes reports again 300 ms after the end of the change, instead of waiting for a `buffering` that never comes.

**Who ends it:** the command carries its length (`{ type: 'speed', rate, durationMs }`) and the host ends it itself, and at once when any other command comes. A window that stalls can therefore never leave a video running at the wrong speed. This is a timer in the host, which is otherwise kept dumb (D-009), and worth it.

**A video that takes no notice,** as live ones have one speed only, is noticed: if more than half of the way is still to go, the lock seeks, at once for a nudge, and stays with seeks until the next video.

**Small nudges wait for the one before** to end, so that slow clicking on "+0.1 s" adds up without a seek. A large one does not wait.

**Tried** with the real player in the app's window code and a made-up song: nudges of 0.1 to 0.3 s and drifts of 250 and 300 ms ended within 7 ms of their aim, and the title was never seen, looked for more than ten times a second. A nudge of 1 s, a seek, brought it for 4 s.

**The price:** a correction takes up to 1.7 s instead of 0.3 s, during which the drift shrinks. In the simulation the video is still in step within 1.5 s of every play (D-053).

**Not changed:** drift under 100 ms is left alone. That line was drawn for seeks, which cost a jump. It could now be lower, if anyone ever sees such a drift.

**The smoke check** has a step for it: three quick presses of "+0.1 s" must bring the video in step with no seek.

## D-065 · 2026-12-16 · Public, as source only, under the MIT license

Melih's decisions:

- **License:** MIT (`LICENSE`, 2026, Melih Erduran). `package.json` says so too, and keeps `"private": true`, which only stops an accidental publish to npm.
- **Name:** the GitHub repository is renamed from `Spotify-Project` to `vibes`, the app's name (D-028). The bundle ID, the Referer and the contact address do not change.
- **Source only.** No downloadable builds and no GitHub releases. The app is not notarized (D-055), so whoever wants it builds it.
- **Two policy questions are still open:** the muted video kept in time with another audio source (D-017), and scoring YouTube's videos (D-031). D-017 says the first matters most once the project is public, and D-031 wanted an answer from YouTube before that. Neither has been answered. Publishing the source does not settle them, and both entries stay as they were written.

What follows from it:

- The duties in D-031, point 3 (YouTube's terms linked in the app, a privacy policy the user accepts, YouTube named as the source) are not met by the app. The README links the terms and says what is sent to whom. They come before any build is shared.
- Everyone builds with their own YouTube key, so the 100 searches a day are theirs too. They also build with Melih's bundle ID and contact address (`src/shared/app-identity.ts`), so a fork that is passed on should change both.
- A fresh clone has no fixture recordings (D-038), so its replay tests are skipped.
- The git history was searched, not rewritten: no key, no personal paths and no recorded API response in it. What it has from YouTube is the ids of the nine confirmed videos, and a few of their titles in an early `docs/NEXT.md` and in one test. The earlier wording of the brief and of `docs/NEXT.md` can still be read there too.

## D-066 · 2026-12-17 · The match manager is a window called Library

Melih's decisions:

- **M7 before M8.** The order was open (`docs/NEXT.md`).
- **A window of its own,** not a panel of the main window: the video keeps its place, and the list gets room.
- **Every song vibes kept something for:** a video, the finding that there is none, or only a choice of the user's (a pin, an offset, the cover). A filter narrows it.
- **Its name is "Library",** in the menus and as the window's title.

What follows are my calls.

**The window.** A third window with the same page and no player, as the settings window is (D-056): `#library` picks the page. It can be resized (760x640, at least 520x360). Both side windows are made by `src/main/side-window.ts`. It opens from the Window menu (⌘L), from the menu bar's menu, and from a "Library…" button beside "Settings…" under the player. ⌘L is a menu shortcut, not a global hotkey.

**Who writes.** `src/main/library/library.ts` writes what the user decided straight to the store, then tells the resolver service that the store changed (`storeChanged` in `resolver/controller.ts`). If the song is the one playing, the service shows it again from the store, which is how it already worked (D-037). For any other song the store is all there is, and it is read when the song plays. The resolver's own actions (`wrongVideo`, `pin`, `setOffset`) take only the track that is playing, so they could not be used for the others.

**What each action is.**

- _Use this video_ is a pin on one of the song's own videos. There is no second notion of "chosen by the user".
- _A pasted link_ is checked as the main window's is: with a key, one `videos.list` unit through the quota gate, never a search (`checkVideo`); without a key it is taken on trust.
- _Wrong video_ also takes the pin off that video. _Allow again_ also forgets that the player once failed on it, and is called "Try again" for a video marked that way.
- _An offset_ can be set for any video of the song, shown or not. A live or studio clip has none, and typing one keeps it in time, as in the main window (D-049).
- _The cover_ goes through the showing owner (`setCoverFor`), which keeps a choice only where it differs from what every song does (D-061).

**What is listed for a song.** The video it would show now, then the others it could, then the ones turned down, the ones the player failed on, and the ones ruled out. `src/main/library/describe.ts` works this out with the resolver's own ranking (`rankStored`, `pickFromRanking`), so the window and the player cannot disagree. A video turned down is usually no longer among the stored candidates after the next lookup; it is still listed, by its id and whatever the store still knows about it.

**The contract** (`src/shared/library.ts`). The list is asked for, not pushed. The main process only says "this song changed", or "any of them may have", and the window asks again. Every action answers with the song as it then stands. The list holds at most 10,000 songs and says how many more there are. Search, filters and order are the window's (`src/renderer/src/library/library-view.ts`): without case or accents, by artist and then name, the playing song first.

**No player, no pictures.** Nothing plays in the library, so the one-player rule holds without any code. To look at a video there is "Open on YouTube", which opens its page in the browser; the address is built in the main process from a checked id, so the page still names no address. There are no thumbnails: they would add an image host to the CSP for little. The titles and channels are the stored API data that D-031's 30-day rule already covers, nothing new is stored, and a line under the list names YouTube as their source.

**No migration.** The store only gained two reads, `listTracks` and `getOffsets`.

**Not built:** removing a song from the store, looking a song up again while it is not playing, actions on several songs at once, and other orders than by artist.

**Checked:** `npm run check`; and in the dev build on a throwaway store of invented songs (`VIBES_RESOLVER=off`, `--user-data-dir`): every action, the search, the filters and the smallest window. None of those songs was playing in that run, so a change to the playing song is covered by the tests only (`src/main/library/library.test.ts`, over the real store and resolver service).

## D-067 · 2026-12-17 · A release people can install: signed, by Homebrew, with their own key

Melih asked what a smoother public release would take. `docs/RELEASE.md` is the answer; these are his decisions on its four main questions.

- **For people who find it on GitHub,** not for everyone with a Mac. They can be asked to make a YouTube API key.
- **A signed and notarized app,** installed with Homebrew or from a disk image. That takes the Apple Developer Program. The alternative that needs no Apple account, an installer that builds on the user's Mac, is not built.
- **Bring your own key stays,** with a guided setup. A shared key would need a server, YouTube's compliance audit and a quota extension.
- **YouTube is asked** the two open questions (D-017, D-031) while the work goes on. The message is drafted in `docs/YOUTUBE-QUESTIONS.md` and is his to send. He decides about sharing builds when the answer is there, or after a wait he sets.

What follows from it:

- **D-065's "source only" is still in force.** It ends with the first release, which needs the duties in D-031, point 3, a notarized build, and Melih's word on the policy questions. That release gets its own entry.
- **No architecture rule changes.** No server, no shared credentials, one new host at most (GitHub, for the update notice), to be decided with it.
- **The order:** the duties and the About window, the key step of the setup, M8 as the first screen, signing, a release with a Homebrew tap, the update notice, a landing page. The first three need nothing from outside.
- **Still open,** each with a recommendation in `docs/RELEASE.md`: how the app updates, the bundle ID, Intel Macs, the landing page, and how long to wait for YouTube.
- **A third question went into the draft** that no earlier entry has: whether each user's own API key and Google Cloud project is acceptable for one open-source client. It is marked optional, and the wording of the policy on it was not read again for this entry.

Looked up on 2026-12-17: Homebrew's rule that a cask must pass Gatekeeper (casks that do not were reported as disabled from 2026-09-01), and YouTube's audit and quota extension forms. From memory, not looked up: the Apple Developer Program's price, and what macOS does with an app that is not notarized. All of it is to be checked again before acting.

## D-068 · 2026-12-18 · YouTube's duties in the app: terms accepted, YouTube named, an About window (open)

The first step of the order in D-067: the duties of D-031, point 3, the About window and a real version number. YouTube's Developer Policies were read again on 2026-12-18, with their wording quoted from the page: III.A.1, III.A.2 with its items a to i, III.D.2.c.ii, III.E.3.c and III.F.2. The page shows no date of its last change.

**What the policies ask, and where the app does it:**

- **A link to YouTube's Terms of Service, and own terms that bind the user to them** (III.A.1). `PRIVACY.md` begins with terms of use that say so. The link is on the welcome step, in the About window and in the Help menu.
- **A privacy policy the user agrees to "before users can access the API Client's features"** (III.A.2). The welcome step's button is now "Agree and continue". Before it, vibes reads nothing from Spotify and asks no service anything: the resolver's work of its own (refreshing stored YouTube data, the songs queued for tomorrow) waits for it too, where it used to start five minutes after launch. Settings and the Library do not open, because both can reach YouTube (the key's check, a pinned link). The About window opens, because it holds the policy.
- **What the policy must contain** (III.A.2.b to g): that vibes uses YouTube API Services, a link to the Google Privacy Policy (at the address the policy gives), what vibes reads, keeps and sends where, that YouTube's player can show ads, and that it can set cookies on the user's Mac. Items h and i are for clients that use a user's Google account, which vibes does not. The policy has a contact (GitHub issues) and the link to Google's security settings page anyway, because III.D.2.c.ii asks it of every client.
- **"Prominently displayed and easily accessible to users at all times"** (III.A.2.a): the Help menu, the About window and the foot of Settings.
- **Accepting again when the policy grows** (III.E.3.c): `TERMS_VERSION` (`src/shared/about.ts`) is stored when the user agrees. Raising it brings back a one-step setup (`terms`) for everyone, before vibes reads or sends anything. Someone who finished the setup before today, Melih included, sees that step once.
- **YouTube named as the source of its content** (III.F.2): "Video from YouTube" begins the row under the player while a video shows, "Videos from YouTube" heads a song's videos in the Library, and the menu bar's menu says "Music video from YouTube". Text only, no logo: RELEASE.md keeps YouTube's logo off vibes's own pages, and YouTube's player shows its own name and logo after every load (D-062), which nothing covers.

**Where the policy lives:** `PRIVACY.md` in the repository, opened on GitHub by every link. One text, public, at an address that can go into YouTube's forms later. The cost is that reading it needs the network, and that a build links to the newest version, not its own. Showing it inside the app, from the same file, would need a Markdown renderer, a dependency the architecture rules ask about first.

**The About window** is a fourth window with the same page (`src/main/about-window.ts`), not macOS's panel, which cannot hold links. It shows the version, where the videos, facts, lyrics and covers come from, the credits, the policies, "not affiliated", the license and the source. The app menu's "About vibes" opens it.

**The version is 0.1.0.** `package.json` says it, the About window and the User-Agent show it. Nothing is released under it (D-065).

**Checked:** `npm run check`; `npm run smoke -- packaged` passed on the packaged app (built before the background work waited for the terms, which the smoke check does not run); and in the dev build on a throwaway store (`VIBES_RESOLVER=off`, `VIBES_SETUP=show`, `--user-data-dir`): the welcome step, Settings and the Library not opening before it, the About window, the key step and Settings. Not seen: the `terms` step (it needs the real resolver behind it), and the links' pages.

**Open:** the words. The welcome step's new paragraph and button, the `terms` step, the About window, the three source labels, and the policy's own wording are drafts for Melih (`setup-text.ts`, `about-text.ts`, `match-text.ts`, `library-text.ts`, `PRIVACY.md`). The policy is not a lawyer's work: it describes what the code does, and was checked against it on 2026-12-18.

## D-069 · 2026-12-18 · The YouTube key: a guide in three steps, and a check at once (open)

The second step of the order in D-067, for the step RELEASE.md calls the one "where most new users would stop".

- **The setup says first what a key adds** and that vibes works without one: covers, lyrics, and a video where MusicBrainz or TheAudioDB link one. "Later" stays.
- **Three steps, each with a button** that opens its page of the Google Cloud console: a new project, the YouTube Data API v3 in its library, and Credentials. The addresses are in `src/main/help.ts`, opened by name like every link of the app. They were not opened on 2026-12-18 (they need a Google sign-in): to be tried by hand. Google's own guide stays linked under them. Settings has the same guide, unfolded while there is no key.
- **A key is checked as soon as it is stored:** one `videos.list` for the public video the gate already uses as its probe, through the quota gate. One unit of the day's 10,000, never one of the 100 searches. The answer is "accepted", "refused", "could not reach YouTube" or "no answer" (today's units spent, a busy service). In the last two the key is kept and tried with the next song.
- **Why YouTube refused a key is told apart** (`youTubeFailure`), because each is fixed elsewhere in the console: the key is not one or has expired (`keyInvalid`, `keyExpired`, `API_KEY_INVALID`), the API is not enabled for its project (`accessNotConfigured`, `SERVICE_DISABLED`), or the key's restrictions forbid it (`API_KEY_*_BLOCKED`, or a bare `forbidden`). The reason travels in the snapshot (`apiKeyRefusal`) and Settings says what to do about it. These reason codes are the ones D-030 classified, from the live API on 2026-12-14; only the first group was seen live.
- **"Check again"** for a refused key, so that after enabling the API the key need not be pasted again. A refused key was never sent again before (D-030); now the user can ask for one more try.
- **A key YouTube has answered for is shown as working** (`works`), until the app quits. `present` now means "not tried yet".
- **Settings shows today's searches:** how many of the 95 are left, that a new song takes one or two, and when they start again.

Not done: RELEASE.md's "answer at once" is, for a key pasted while offline, "tried with the next song"; and a key that worked yesterday shows `present` again after a restart.

**Open:** the words of the guide and of every answer (`settings-text.ts`, `match-text.ts`) are drafts for Melih.

## D-070 · 2026-12-18 · Demo mode: two fixture songs, silent, before Spotify is asked (open)

M8, and the third step of the order in D-067: something a new user can see before vibes has asked for anything.

**Silent, with songs Melih chose.** Asked on 2026-12-18 how the demo should sound, Melih first chose a bundled song, as the stand-in for Spotify that the muted video follows. For songs, the free ones that qualified were offered: official videos under CC BY on YouTube, the licence checked on Wikimedia Commons, with synced lyrics on LRCLIB. They were NEFFEX's (six songs, from the artist's own channel), Cavetown's "Green" and Rudy Mancuso's "Mama". He turned them down and asked for well-known, copyrighted songs. Their audio cannot be in a public repository (D-065), so the choice was between Deezer's 30-second previews, streamed (a new host, Deezer's API terms to read, and where each preview starts to be measured), the user's own files outside git, or no sound. He chose no sound. The player is muted as always, and the video and lyrics follow a song nobody hears. The tag beside the song's name says so.

**The songs** are two of the ten fixture tracks, which the repository already names: Drake, "B's On The Table (feat. 21 Savage)", and PureSnow, "I Wanna Be Honest", each with the official video Melih confirmed for M2 (`src/main/demo/songs.ts`). On 2026-12-18 both videos could be embedded (YouTube's oEmbed answered) and LRCLIB had synced lyrics for both. The covers are Spotify's, at `i.scdn.co`, which the CSP already allows. No new host.

**How it runs.** The demo is a source of songs, not a second app:

- **The songs:** the smoke check's simulated song (D-045) now plays a list, one after the other and round again, with a `next`. The real engine and song clock read it, so the window gets the snapshots and events it would get from Spotify.
- **Spotify waits:** `demo/demo-mode.ts` stops reading Spotify while the demo plays, so no Apple event is sent, and starts again when it ends, if the setup allows it by then.
- **The videos:** a fixed resolver (`resolver/fixed.ts`) gives each demo song its video and offset. The offset is `expected`, so it shows no "unconfirmed" mark. No search is made, and no key is needed.
- **The real resolver never hears of a demo song.** A router (`demo/match-router.ts`) sends every action that names a demo song to the demo, and every other to the real resolver. The key, its check and the background work always go to the real one. While the demo plays the window gets the demo song's match, with the key and the quota as the real resolver has them.
- **Nothing is written about a demo song.** A song in the store's `tracks` table is in the Library, so what is chosen to show with a demo song, and its lyrics, are kept in memory (`demo/memory-store.ts`). The demo songs have URIs of their own (`spotify:track:vibesdemo…`), so nothing kept for the real songs reaches the demo either.
- **Lyrics** come from LRCLIB as for any song, by the demo song's title and artist.

**Where it starts:**

- **The welcome step**, and the `terms` step, have "Agree and watch a demo" beside "Agree and continue". It accepts the terms as Continue does, because the demo asks YouTube and LRCLIB about its songs (D-068), but the step stays, so that macOS asks nothing about Spotify yet. The demo's last button, "Set up vibes", ends it, and the setup goes on as after Continue.
- **Help > Demo**, a check mark, starts and ends it at any time after the terms. Its end button then says "End demo", and Spotify is read again.
- **`VIBES_DEMO=1`** starts it as soon as the terms are accepted, for recording the README's animation.

The privacy policy needs no change: the demo reads nothing of the user's, keeps nothing, and sends only the demo songs' names to LRCLIB.

**Checked:** `npm run check`, with tests for the list of songs, the router, the memory store, the switch, the setup and the channels. In the dev build, on a throwaway store: the welcome step, the demo started from it, both songs with their videos locked (drift 2 and 10 ms) and synced lyrics, "Next song", and "Lyrics". The store held only the terms afterwards. Not seen: the demo's end (Spotify would have been read), and Help > Demo.

**Open:**

- **The offsets.** Drake's song begins 29 s into its video, as Melih measured on 2026-12-18. PureSnow's is 0 s and not measured: its video is as long as the song.
- **The words** are drafts: `demo/demo-text.ts`, and the setup's button and line (`setup-text.ts`).
- **"Wrong video" and the pin field** show during the demo and do nothing there.

## D-071 · 2026-12-23 · One check script, for people, CI and Claude Code

`scripts/check.sh` runs the typecheck, the lint and the tests side by side, and `npm run check` is now that script. The new CI workflow runs it on every pull request and on `main`, on macOS because the app only runs there. Claude Code's Stop hook (`.claude/hooks/on-stop.sh`) runs it before a session ends its turn, and lets go after three failed tries. One script means the three cannot disagree about what "passes" means.

Hooks run outside Claude Code's sandbox and its permission checks, so the tests run with the user's own access. That is accepted here, because the tests use neither the network nor Spotify.

Two hard rules are now enforced in `.claude/settings.json` and not only written down: the files with keys cannot be read, and git commands that throw away uncommitted work are refused. Creating a GitHub release is refused too (D-065).

**Revisit if** the check takes longer than a minute, or the hook sends sessions back for things they did not break.

## D-072 · 2026-12-27 · A changelog, a private way to report security problems, and a bug-report form

The last three pieces of step 1 of `docs/RELEASE.md`. Melih chose the private reports on GitHub; the rest are my calls.

- **`CHANGELOG.md`** is for the people who use vibes: what changed, not why. 0.1.0 is in it as "not released yet", because nothing is released (D-065).
- **`SECURITY.md`** sends security problems to GitHub's private vulnerability reporting, turned on for the repository on 2026-12-27. No email address has to be public. The file lists the promises whose breaking counts, and promises no time for an answer.
- **The bug report** (`.github/ISSUE_TEMPLATE/`) asks for a trace, written with `VIBES_TRACE=1` and only stdout kept in the file. Tried on the packaged app: the file held nothing but trace lines. Warnings go to stderr, which may name a song, so the form does not ask for them. It says that issues are public, and what a trace does hold: times, the songs' lengths and the position in them.
- **Blank issues stay possible,** because `PRIVACY.md` sends questions about data there.

**Not seen:** the form as GitHub draws it, which takes a push to `main`.

**To know when testing:** any value of `VIBES_RESOLVER` skips the setup, the terms included, so that the live check can run by itself (`setupModeFrom` in `src/main/setup.ts`). A run with it reads Spotify at once, on an empty profile too.

## D-073 · 2026-12-27 · YouTube takes policy questions through a compliance audit only (open)

D-067 has Melih send YouTube the open questions, and the draft named a form for it. On 2026-12-27 the form and the policies were read again, before sending. Nothing was sent.

- **The form is an application for a compliance audit** ("Audit and Quota Extension Form"), with no choice for a question. The compliance guide says to apply for that audit when "you're unsure whether your service is allowed". No address or other form for questions was found. `docs/YOUTUBE-QUESTIONS.md` lists what it asks for.
- **So asking is a bigger step than D-067 assumed.** It is a review with a result, not a letter. Its attestations say that Google may suspend or end access if the app does not comply.
- **The third question matters more than D-067 thought.** III.D.1.c says "you must create exactly one (1) API Project for that API Client". Everyone bringing their own key means one project for each user of the same client. III.D.1.d forbids credentials in an open source project, so one shared project would need a server. The draft now asks this as a full question.
- **The sentences quoted in D-017 and D-031 still stand.** The policies page was last updated on 2026-11-06, the guide on 2026-09-14.

**Melih's decision, 2026-12-27:** he works on the application for the audit himself. Open until YouTube answers; "source only" (D-065) stays the rule until then.

## D-074 · 2026-12-28 · Full screen on 16:9: the strip lies over the foot of the video (its shade and what it covers, superseded by D-077)

This replaces what D-060 says about a 16:9 display and about the mouse over the player. On 16:9 the video gave way by 40 px when the strip came and took them back about 3 s later, each in a single frame. Melih saw it as a snap with every move of the mouse and wanted it gone.

**YouTube's terms forbid this.** The Required Minimum Functionality, read again on 2026-12-28: "You must not display overlays, frames, or other visual elements in front of any part of a YouTube embedded player, including player controls." The Developer Policies add that a client must not obscure links in the player (III.I.4) or YouTube's attribution (III.F.2.c).

**Melih's decision, 2026-12-28,** knowing that: the strip may lie over the player. It holds for this one strip, in full screen, where there is no other place for it, and for nothing else. Every other rule about the player stays, but for the mouse in full screen (below).

**To be looked at again before** the application for YouTube's audit (D-073) and before any public release (D-067). `docs/YOUTUBE-QUESTIONS.md` says it as it is.

- **On a 16:9 display** the strip fades in over the foot of the video and out again, in 250 ms, and the player's rectangle stays the same. A dark shade, soft towards the picture, keeps the text readable on a white video. While the strip is away it does not catch the mouse. With "reduce motion" on in macOS it comes and goes without the fade.
- **A strip that always shows** (the setting in D-060) still has 40 px of its own under the video. Nothing jumps there, and the video would otherwise be covered for good.
- **With YouTube's own controls on** (D-063) the strip lies above them, 128 px from the foot. They take the lowest 126 px of the player, measured with players 1280, 1920 and 2560 px wide.
- **The mouse brings only the strip,** on every display. Melih saw YouTube's overlay come up together with it. YouTube's player answers a mouse over it with its title, a pause button, "More videos" and its logo, and the frame took the mouse again at the first move (D-060). In full screen it now never takes it, and the page sees every move itself. Tried with the real player and a made-up mouse: before, all of the overlay was there within 0.3 s of the first move; since, none of it. The player did not pause, play or seek either time.
- **What that costs:** in full screen a click on the video does nothing. That goes for the links in the player and for the "Skip" button of an ad, although the Developer Policies forbid to disable links in the player (III.I.4) or to "block any portion or functionality" of it (III.I.6). It is part of what has to be looked at again. The player takes the mouse as always in the normal window and the mini player, and in full screen with YouTube's own controls on.
- **An ultrawide and a 16:10 display** are otherwise as in D-060, and so are the times the strip stays. The cover still gives way on a display lower than 804 px.

What the strip covers while it shows, from the same measurement:

- **YouTube's logo and "More videos",** 12 to 60 px from the foot. YouTube shows them for the first 4 s of a video (D-062), and the strip comes with every new song.
- **Part of the lower line of captions,** if they are on.
- **With YouTube's controls on,** one row of the menu under the gear: "Speed". "Quality", which the setting is for, lies just above the strip. The list it opens was not measured; the normal window shows it whole.

`stripPlace` alone decides this (`src/renderer/src/layout/strip-place.ts`): where it says `overPlayer`, saying `needsRoom` brings D-060 back. Its tests hold the exception to full screen, to a strip that goes, and to displays without a bar for it. The smoke check (`--full`) compares the player's rectangle with the strip shown and gone, and fails if the player takes the mouse. When it does is decided by `playerTakesMouse` (`strip-presence.ts`).

## D-075 · 2026-12-28 · Full screen on 16:10: a setting that fills the display

On a display taller than 16:9, such as a MacBook's, the video has a bar above and below it. Melih asked for a setting that has it fill the display instead: "Fill the display with the video in full screen", off by default. The player gets larger until it covers the display, still 16:9 and in the middle, and the window cuts off what is too much. At 1512x945 that is 84 px, or 5% of the picture, on each side.

**YouTube's terms do not allow this.** The Developer Policies forbid to "modify, build upon, or block any portion or functionality of a YouTube player" (III.I.6), and the Required Minimum Functionality forbids changes to the player "that are not explicitly described by the API documentation". Read on 2026-12-28.

**Melih's decision, 2026-12-28,** knowing that: the app may do it where the user turned it on, in full screen, on a display taller than 16:9, and nowhere else. The normal window and the mini player never crop.

**To be looked at again before** the application for YouTube's audit (D-073) and before any public release (D-067), like D-074.

- **The strip** has no bar then, so it lies over the foot of the video as on a 16:9 display (D-074), and the video does not move for it. A strip that always shows keeps its own 40 px, and the video fills the rest.
- **Not while YouTube's own controls are on** (D-063): the ends of their bar would be cut off.
- **Not beside a panel.** With lyrics beside the video, filling a MacBook's display would cut off a third of the picture, and on an ultrawide a quarter or more. Those stay as they are.
- **The player is not loaded again** when the setting changes: only its size does, and the frame keeps its place on the page (D-051).
- **Stored by name,** `fit` or `fill`, and not as a yes or no, because a third choice is planned: the area beside a MacBook's notch too. A name this version does not know is read as `fit`.

What the cut takes from YouTube's own title and logo, which show for the first 4 s of a video (D-062), measured with a player of 1680x945: the channel's picture, the edge of the title's first letter, the share button, and the right third of the logo. A larger display cuts more: at 1800x1130 it is 104 px on each side, which reaches further into the title and takes more than half of the logo.

`src/renderer/src/layout/player-box.ts` decides it, and its tests hold it to these limits. The smoke check (`--full`) tries it on a page laid out as on a 16:10 display. On 2026-12-28 it was also looked at on a MacBook's own display, at 1800x1130, with the demo.

## D-076 · 2026-12-28 · The logo: Melih's rounded V

Melih supplied his own logo, which replaces "Levels" (D-057) everywhere. The old drawings and the page of options are gone.

- **The app's icon** is his `build/icons/vibes-icon.icns`, taken as it is. It has the rounded shape and the margin macOS expects, and nothing makes it any more.
- **The menu bar's** is made from `build/icons/vibes-mark-black.svg` by `npm run icons`, 13 points high like the one before it.
- **The picture for shared links** (`docs/images/social-preview.png`) has the white V where the old icon was. The rest of the picture is unchanged.
- **Taken out of the SVG:** its Content Credentials (C2PA), about 7.5 KB that say where the file came from. The shape is untouched, and Melih keeps the originals.

**Not seen:** the icons in the real Dock and menu bar. Both were looked at as pictures, the app's as macOS 27 draws it for the packaged app.

## D-077 · 2026-12-28 · The main window's look: soft glass, with its colours from the cover

Melih approved a mockup and its values on 2026-12-28. Only the main window has the new look. Settings, the Library, the setup and About keep theirs, so the old values in `styles.css` stay and the new ones belong to `.app`.

**Melih's three choices:** the controls for the match and the sync sit behind one button, "Video and sync", with a dot while the sync is unconfirmed. The lyrics have the full height, and the strip is only under the video. The backdrop is quiet: no spot in it is brighter than the panels.

**Reading the cover's pixels.** The accent and the window's base colour come from the cover (`art/cover-colours.ts`, pure). The browser hands out another host's pixels only for an image loaded with `crossOrigin`, so the cover is loaded a second time that way (`art/useCoverColours.ts`).

- **The CSP stays as it is.** Such an image still goes by `img-src`, which has allowed Spotify's image server since D-024. `connect-src 'none'` only rules out `fetch`. The server answers `access-control-allow-origin: *`.
- **`TERMS_VERSION` stays as it is.** The second load came from the cache when it was tried. With an empty cache it is one more request for the same cover to the same server, which `PRIVACY.md` names. That server then also sees `Origin: vibes://app`, and the user agent names vibes already. The colours are worked out on the Mac and are neither kept nor sent.
- **Where it cannot be read,** or there is no cover, the window has fixed greys.
- **From song to song** the last colours stay until the new cover's are known. After an ad, an episode or a song without a cover, the window starts from the greys, however slowly the next cover loads (`art/cover-follower.ts`).

**What keeps the text readable, whatever the cover:**

- The accent takes only its hue, and some of its chroma, from the cover. Its lightness is always .81, and a cover without colour gives a light grey. The base is equally dark for every cover.
- The blurred cover is dimmed by its own brightest part, so a white one ends up as dark as the others, and it shows at .32 over the base.
- The accent stands for state only: a pressed button, the progress line, the dot, "Sync is right", the focus ring. No text to read is in it.
- Measured on 2026-12-28 in the app itself, under a panel, at both ends of the backdrop's drift, with covers of plain white, black, yellow, blue, green, magenta, cream and red: text has a contrast of at least 4.6, and an accent icon on its pressed button 3.4. WCAG AA asks for 4.5 and 3. The lyrics' lines that fade at the panel's ends are not counted.

**The layout:**

- **The drawer** opens over the song inside the strip, so neither the song nor the button moves. The rows stay mounted while it is closed, because the smoke check presses their buttons. They go side by side by the panel's width, not by wrapping, so that nothing jumps under the mouse.
- **The room for panels is worked out with the drawer closed** (`roomFor` in `layout.ts`). Otherwise the smaller video would leave room at its sides, and lyrics would come in when the drawer opens.
- **Beside the cover** the lyrics have the column they have beside a video. In full screen they still take half.
- **The player keeps its place in the page** (D-051): the drawer, Lyrics, Cover and the mini player were tried one after the other, and its frame did not load again.
- **The debug panel** is off until "Show the debug panel" is on in Settings. The smallest window is 520x427 without it and 520x480 with it: the player's 200 px, the rows around it, and 63 px for the drawer, which scrolls.
- **A drawer with more in it than shows** says so with a slim scrollbar, and its rows fade out at the edge that has more. The fade alone was not enough: at 604x430 with the lyrics open, the edge falls right after a row. A control that takes the focus from the keyboard scrolls into view, clear of the fade.

**The words** that came with it are settled (2026-12-28): "Video and sync", its tooltip "Wrong video, a link to pin, the offset and the lyrics’ times", "Video and sync: unconfirmed sync", "Show the debug panel" and "The clock, the sync and the match in numbers". Where no video is found, the message says "paste a YouTube link in Video and sync" and no longer "below", because the field is in the drawer, which may be closed.

**Full screen.** Where the strip goes and when it shows stays as in D-074 and D-075. Its look replaces D-074's shade: a plate of at most 760 px in the middle of the video's column, 24 px from the foot. Its fill alone carries the text on a white video, and the blur makes it calmer.

- **The blur works over YouTube's player.** Without it, captions show through the plate.
- **What it costs:** on a 1920x1080 display at 2x, the app's GPU process took 20% of a core with the blur and 10 to 12% without. That is only while the strip shows over the video.
- **YouTube's logo is free now,** which D-074 says the strip covers: seen at 1280, 1440 and 1920 px. "More videos" is free from 1440 px up. At 1280 the plate covers its words.

**What it costs in the normal window:** the strip gets narrower when Lyrics is pressed, so its buttons move, by 327 px in a window of 1280. That follows from the second choice.

## D-078 · 2026-12-29 · The other windows and the setup: the main window's soft glass

Settings, the Library, About and every step of the first-run setup now look like the main window (D-077), at Melih's word on 2026-12-29. The glass values in `styles.css` belong to every window, and the ones they replace are gone. The debug panel keeps its plain dark look.

- **One frame for all four** (`window/WindowFrame.tsx`): the backdrop, a row of 40 px in place of the title bar with macOS's own buttons in it, and the page on panels of glass. The three windows are 40 px higher than before, for that row. macOS still lists each window by its own name.
- **They follow the song that is playing,** as the main window does. The setup's first screens stay on the neutral greys, because no song is read before the terms are accepted.
- **In the Library an open row is sunk into the sheet,** a little darker than the rows around it. A lighter one made what is in it hard to read (D-079).
- **The accent is for state here too:** a chosen filter, a ticked box, the theme in use, the focus ring. Links and buttons are white, so that nothing to read is in a colour that changes with the song.
- **The logo with the name** (D-076) is on the setup's first screen, the `terms` step, the About window and at the top of the README, there in black or white by the reader's GitHub theme. In the app it is drawn from the paths of Melih's file, and a test compares the two. The Content Credentials are taken out of these SVGs as well.
- **`TERMS_VERSION` and the CSP stay as they are.** Each window loads the song's cover from Spotify's image server, which `PRIVACY.md` names, and sends nothing the main window does not send.
- **The main window did not change:** the styles and the places of everything in the normal window, with the drawer open and in the mini player were compared with those from before, and are the same.

**Not seen:** macOS's window buttons on the three windows. The pictures were taken from the page, which does not include them.

## D-079 · 2026-12-29 · Themes: the album art, five fixed ones, and a colour of one's own

Melih's decisions on 2026-12-29: the album art stays the default. Beside it are a neutral graphite and four colours, and a field for any colour, whose lightness the app adjusts. There is no light theme. The theme colours every window, and is chosen at the top of Settings.

- **A theme is one colour,** and the accent, the window's base and a soft light behind the panels are made from it by one rule (`art/theme-colours.ts`, pure). The four colours are hues of equal lightness and strength in OKLCH, so none is louder than another: blue 252, green 158, amber 75 and rose 8 degrees. Their accent is as light as the one a cover gives (D-077).
- **With a theme the cover is not behind the window,** because it would clash with the theme's colours. It shows everywhere else it did. "Album art" works exactly as before.
- **One's own colour keeps its hue.** Its accent is made lighter up to .81 where it is darker than that, and stays as picked where it is lighter, up to .93. Without that, a dark blue would vanish on its own pressed button. A colour that a display cannot show at that lightness gives up some of its strength, not its hue.
- **What stays readable is tested, not judged by eye:** `theme-colours.test.ts` reads the colours and the fills from the rules of `styles.css`, stacks them as the windows do, and works out the contrast on the lightest spot of a window. It does so for every fixed theme, 228 colours of one's own, and ten covers of one plain colour. Text has at least 4.5, and marks of state at least 3.
- **Its first version missed the stacked fills.** A review measured the Library's "playing" tag at 4.2 in an open row and 3.8 with the mouse on it, over a white cover. "No video found" was as low, and on some displays a refusal and a button under the mouse in an open row were at 4.1 and 4.2. An open row is now sunk into the sheet instead of raised, the tag is in the full white, and the amber of "No video found" is lighter in the Library than elsewhere. In the app's pixels, over white and beige covers and in every theme, the lowest is now 4.8: "No video found" in a row under the mouse.
- **The display counts too.** Chromium mixes see-through colours in the display's own colour space. On a display with a gamma of 1.961, white glass over a dark window came out up to 6 levels of 255 lighter than on one with sRGB's curve, and the contrast lower. The test works out both.
- **Two things in the main window are still below that over a pale cover,** and were before the themes. They are left as they are, because "Album art" was to look the same there: the strip's tag ("local file", "demo, no sound"), 4.3 on the second kind of display (4.6 on the first), and a pressed icon under the mouse, 2.6 on the second and 2.9 on the first. (Corrected on 2026-12-30: this said about 2.9. The icon was also under 3 in four of the fixed themes, and has the contrast since D-082.) The test leaves out disabled buttons, the debug panel, whose colours are its own, and the strip over a video in full screen (D-077).
- **Kept as a setting,** `theme` in the store, with the colour picked last beside the name, so that it is still there after another theme. A value this version does not know falls back to the album art. No migration.
- **The player stays** when the theme changes: only YouTube's controls are in the app's key (D-051). In the running demo, with all four windows open, every tile changed all of them within 120 ms, and the video played on in the same frame without a load, a pause or a seek. The choice was there after a restart.
- **Nothing new is read or sent,** so `TERMS_VERSION` stays as it is: `PRIVACY.md` says that settings are kept on the Mac.

**Open, for Melih:** the themes' names and the words around them (`settings-text.ts`), and the colours themselves (`THEMES` in `theme-colours.ts`). Amber is close to the colour of a message that needs attention. The colour field opens macOS's or Chromium's own picker, which was not tried by hand.

## D-080 · 2026-12-29 · The README's animations: from demo mode, taken from the page

Melih's decision on 2026-12-29: demo mode and vibes only, without Spotify's window. The two files keep their names and are no larger than the ones they replace: `docs/images/vibes.gif` (6.96 MB, 14.6 s) and `docs/images/vibes-full-screen.gif` (3.2 MB, 8.7 s), both 900 px wide at 10 frames a second.

**How to make them again.** Nothing of this is in the repository, because it needs an encoder that vibes does not.

- **The app:** the built one (`npm run build`), `VIBES_DEMO=1`, and Electron's `--user-data-dir` on a new folder whose store has only the terms and the setup accepted, so that nothing of the user's can show. Leave `VIBES_RESOLVER` alone: `off` turns the lyrics off too. `--remote-debugging-port` lets a script press the buttons and take the pictures.
- **The pictures:** `Page.startScreencast` of the DevTools protocol, which gives the page with the video in it and needs no permission for screen recording. macOS's window buttons and the mouse pointer are not in it. The window has to be in view, or the video pauses.
- **The first scene,** a window of 1080x670: PureSnow's song with its lyrics from 0:29.4, "Next song", Drake's for 4.6 s without lyrics, "Next song", PureSnow's again. Drake's lyrics stay closed, because they begin with words that do not belong in a README.
- **The second scene,** 1440x900: PureSnow's song from 0:23, right after 0.6 s where its video itself is black. Then "Lyrics", and "Cover". 2.3 s are left out of the middle, for the size of the file.
- **The encoder:** gifski 1.7.1, at quality 73 and 69. Encoded in one piece, traces of the lyrics stayed on the plain backdrop after a change of layout. So each stretch between two changes is encoded alone, which starts it with a whole picture, and the pieces are joined.

**Not a real full screen:** the Mac was in use, so the second scene is the full-screen view in a window of 1440x900, a MacBook's shape, instead of a Space of its own. The page draws the same in both.

The captions in the video are YouTube's own.

## D-081 · 2026-12-30 · A load that YouTube never answers is sent again

In one packaged smoke run on 2026-12-29 the player said `buffering` at 0.00 s with a length of 0 for the last 27 s of the run, with no error. A seek changed nothing but the word, to `unstarted`, and the lock never loaded the video again. Two later runs passed.

**What it is.** The built app in demo mode, with single requests of YouTube's player held back or failed over the debugging port:

| What is lost                                 | What the player says                                                       | What it does about it                                                            |
| -------------------------------------------- | -------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| The request for what the video is, at a load | `buffering` at 0 s, no length, no error; `unstarted` after a seek or pause | Nothing, in 45 s, of which 25 with the network back. No play or seek revives it. |
| The video itself, at a load, for 20 s        | `unstarted` at its start, with its length                                  | Asks again every 5.4 s, and played 2 s after the network was back                |
| The video itself, while it plays, for 75 s   | plays on for 25 s, then `buffering` with its length                        | Asks again, 5 s apart at first and 27 s at last; played 26 s after               |

The first row has every sign of the run of 2026-12-29. Loading the same video again brought it back in 0.6 s. Why the request was lost that day is not known.

**What the lock does.** A player without a length for the video, while it is told to play, has no answer yet. After 8 s of that the lock loads the video again, where the song is by then, then after 16 s more, and after 32 s more (`ANSWER_WAIT_MS`, `MAX_LOAD_RETRIES`).

- **Why 8 s, and why it goes by the length.** The answer is 10 KB. It took 0.15 s here, 0.8 s at 400 kbps, 2.2 s at 100 kbps and 3.8 s at 50 kbps with 800 ms of delay. The video itself then took 14 to 22 s to start on those, so a wait for the picture would have cut off connections that were only slow. Once the answer is in, a load is never sent again, however long it buffers.
- **After the last try** the player is left as it is, told to play. It is not reported as a video that cannot play: the video is not to blame, and the resolver would turn it down, look for another, and could spend a search on that.
- **What starts the count over:** another song or video, an answer, and the song paused or the window away. After those two the wait starts from the beginning, with all its tries, because somebody was there and may be trying whether it helps. Each try still takes 8 s of the video being wanted and on screen, so there is no quick loop.
- **Never off screen or with the song paused.** The rules for those come first, as for every other load, and the time does not count.
- **It costs no quota.** It is the player's own load. The resolver hears nothing of it.
- **Buffering in the middle of a video is left alone.** The player asks again by itself, and the lock puts it right when it plays. A load would throw away what it has, start its waiting over and bring YouTube's title back for 4 s (D-062). The price: after a long break the player can take most of half a minute to notice that the network is back.

**Tried with the real player,** requests held as above. Lost once: loaded again after 8.0 s, playing 0.4 s later, 38 ms off. The same for the first load of a run. Lost for 20 s: the third load played. Lost for good: three more loads, and nothing after them. The page told 3 s into it that it was hidden, for 20 s: nothing until it was back, and a load 8.0 s after that. A paused song and a change of song during it are tested against the simulated player only. The steps of the run of 2026-12-29 again, with that one load lost: the video was back 8.3 s after the load, and the next step was in step.

**The smoke check** called a player that waits for YouTube the network's doing in the lock's steps, and a failure in the others. Now one rule goes for every step after the first play (`waitedForYouTube` in `smoke-sync.ts`): a step that fails while the player waited for YouTube for over a second proves nothing, so the run is inconclusive and is tried again. That is the lock's first `locked`, leaving the screen and coming back, the video given back, the song paused and everything the lock follows after it, the small nudges, the video's end, the mini player and back, and full screen.

- **What the rule does not excuse.** A wait counts from the lock's last load, seek or play, so a lock that seeks without end, faster than YouTube can answer, is never excused, nor is one that sends more than four of them in a step (D-046). A player that was told to stop waits for nothing. One that plays with the song paused or the window away, or stands still when it should play, is a failure, whatever it waited for before. So is all that needs nothing from YouTube: a late stop at the video's end, what the stage shows, the window's size, a nudge that the lock does not take.
- **The first play is the exception:** a video that has not played after 45 s fails the run (`never-played`), although the player waits there too. Nothing has shown by then that this build can play a video at all. One that cannot, for example because its policy keeps out the hosts YouTube's videos come from, waits in just the same way.
- **What the app has to do about it** is judged at the end of the run. A load without an answer must be sent again within 2 s of when it is due (`unanswered-load-not-sent-again`), and one that was answered must not be (`answered-load-sent-again`). A run whose last load is still not answered 8 s after the last retry fails too (`load-never-answered`), for the reason of the first play. So a network that goes away and stays away fails a run.
- **In full screen** an interruption of up to a second still fails the run, as does a pause. A longer wait does not, although changing the player's size may have caused it: it is inconclusive, and never a pass.
- The hard timeout is 210 s, so that a run that waits all the way ends by its own verdict.

With the real player, that one request held back in the smoke check from the moment the video is given back: lost once or twice in a row, the run is inconclusive. Lost for good, it fails with `load-never-answered`, and with the retry taken out and the request lost once, with `unanswered-load-not-sent-again`. Nothing else fails in any of the four. With the video itself held back from second 1 to 40, the player waited as the window came back and with the song paused, and the run was inconclusive. Not run, only tested in parts or read: full screen, and a player that waits as the window goes away.

(Corrected the same day. The first version said that a waiting player was the network's doing in all steps. A review held the request back twice in a row, and the run failed at the paused song and at the step after it. It also found the first play and full screen left out, and that a lock seeking without end as the window came back would have been excused.)

**Not known:** a slow connection and an ad in front of a video, outside of emulation. An ad should come after the answer, and so not count; if it did, each wait is longer than the one before. **Not covered:** YouTube's script not arriving at the first load of a run. There is no player then to say anything, and the host page does not ask for it again.

## D-082 · 2026-12-30 · A pressed icon under the mouse: lighter, on the same fill

A pressed icon is in the accent, on a fill of 20% of the accent, and under the mouse on 30%. There it had 2.6 to 2.9 to 1 over covers, the pale ones above all, and 2.8 to 2.9 in blue, green, amber and rose on the second kind of display (D-079). A mark needs 3.

- **Under the mouse the icon is now three quarters accent and one quarter white,** and so is the dot on "Video and sync". The lowest is 3.07. The fill, and the icon when the mouse is elsewhere, are as they were.
- **Not a weaker fill:** it would have had to go down to 22%, and a pressed icon would then hardly have changed under the mouse.
- `theme-colours.test.ts` works it out for every theme, colour and cover it has.
