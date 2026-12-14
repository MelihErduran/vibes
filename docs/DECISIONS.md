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
