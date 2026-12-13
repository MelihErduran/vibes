# Decisions

Notable calls, newest last. Each entry says what was decided, why, and what would make us revisit it. "Open" means Melih still has to confirm.

## D-001 · 2026-12-13 · npm as the package manager

npm (the version that ships with the installed Node 26). electron-builder and native modules such as better-sqlite3 behave most predictably with npm's flat `node_modules`; pnpm needs extra hoisting configuration for packaging. Revisit only if install times become a problem.

## D-002 · 2026-12-13 · One branch per milestone; `main` holds approved milestones

Each milestone is built on its own branch (`m0-spike-scaffold`, `m1-now-playing`, ...) and committed there. After Melih's go-ahead the branch is fast-forwarded into `main`, so `main` only ever contains work he has seen. M0 was merged on 2026-12-13, which created `main`.

## D-003 · 2026-12-13 · TypeScript 6.0, not 7

typescript-eslint 8.75 declares `typescript >=4.8.4 <6.1.0`, so type-aware linting does not run on TypeScript 7 yet. Pinned to the 6.0 line. Revisit when typescript-eslint supports 7.

## D-004 · 2026-12-13 · Placeholder bundle ID `dev.placeholder.klip` (open)

YouTube requires embeds from desktop apps to send `Referer: https://<app id>`, where the app ID is the OS-registered identifier (the macOS bundle ID). The name "Klip" is a working title, so the bundle ID is a placeholder defined in one place. It deliberately contains no personal identifier, because it is sent to YouTube with every embed request. Melih picks the real one (naming is his call); a common choice for an open-source app without its own domain is `io.github.<username>.<app>`.

## D-005 · 2026-12-13 · The UI and YouTube's code live in two separate pages

The window loads `klip://app`: our React UI. It has the IPC bridge and runs no remote code. That page frames `klip://player`, a small page of ours (the "player host") that loads YouTube's IFrame API script and owns the player. The two are different origins, so YouTube's script, which is remote code that changes without notice, cannot reach the UI's DOM or `window.klip`. They talk through a typed `postMessage` protocol (`src/shared/player-protocol.ts`) that both sides validate. The preload runs only in the top frame, and the main process accepts IPC only from the top frame of the UI origin.

Why: the brief asks for a strict CSP, and the IFrame API needs `script-src https://www.youtube.com`. Allowing that on the page that owns the bridge would give a third-party script the same powers as our UI. Checked in the spike: a script in the inner page gets a `SecurityError` when it touches the parent's document.

Cost: one extra frame and one message hop per command. Revisit if YouTube stops allowing an embed inside a nested frame (it already knows: the widget API sends our ancestor origin along as `aorigins`).

## D-006 · 2026-12-13 · Pages are served from a custom scheme, `klip://`

The brief offered two ways around YouTube's Error 153: serve the renderer from `http://127.0.0.1:<port>`, or set the Referer with `session.webRequest`. We do the second (D-008) and serve our pages from a privileged custom scheme with `session.protocol.handle`.

- No listening socket. A loopback server can be reached by every local process and by any page in the user's browser.
- Stable origins (`klip://app`, `klip://player`) that do not depend on a free port, a secure context, and CSP delivered as real response headers.
- A loopback page's own Referer is `http://127.0.0.1:<port>/`. That plays today (measured), but it does not identify the app the way YouTube's Required Minimum Functionality asks: an HTTPS URL whose domain is the app ID.

In `npm run dev` the UI comes from Vite's dev server on `http://localhost:<port>` for hot reload. The player host is still `klip://player`, built ahead of time, so the code that touches YouTube is byte-identical in dev and in a packaged app.

## D-007 · 2026-12-13 · CSP allowlist

Policies are built in `src/main/security/csp.ts`, unit-tested, and sent as response headers.

- UI page: `default-src 'none'`; scripts, styles and fonts only from itself; images from itself and `data:`; may frame only `klip://player`; no network access (`connect-src 'none'`). In dev only, what Vite's hot reload needs is added (`'unsafe-inline'`, the dev server's websocket).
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

The widget API appends to every embed URL the full URL of the page hosting the player (`forigin`, query string included) and its ancestor origin (`aorigins`). So the player host URL is always exactly `klip://player/`: video ids, track names and settings never go into it, only through `postMessage`. The page also requests nothing from YouTube until the UI asks for a first video, so a session that only ever shows fallbacks never contacts YouTube.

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

`npm run smoke -- dev|preview|packaged` starts the app with `KLIP_SMOKE_OUT` set (`src/main/smoke.ts`). It passes only if the real YouTube player plays for 3 s, muted and inaudible, both pages enforce a CSP, and playback pauses while the window is hidden and while it is minimized and resumes afterwards. It writes a JSON result with a timeline and a screenshot. It is not part of `npm run check` because it needs the network and a visible desktop.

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

1. YouTube API Services Developer Policies forbid apps to "separate, isolate, or modify the audio or video components of any YouTube audiovisual content", with the example "you must not apply alternate audio tracks to videos". Klip does not touch YouTube's stream: it mutes an official embed with a documented function while the user's own Spotify plays. But a muted video kept in sync with another audio source is close to what that example describes, and the page says nothing about muting. It matters most once the project is public, or if it ever needs a quota extension, which comes with a compliance audit.
2. Spotify's Developer Policy (section III) says "Do not synchronize any sound recordings with any visual media, including any advertising, film, television program, slideshow, video, or similar content" and "Do not create any product or service which is integrated with streams or any other content from another service". These bind apps that use the Spotify Platform (Web API, SDKs). v1 reads the desktop app through AppleScript and uses no Spotify API, so by the policy's own definitions it is not such an app. M6 (Web API login for queue prefetch) would make it one, and its core feature is what that sentence forbids. M6 should not be built as planned without a decision on this.

The technical details in the brief's M6 paragraph still hold as of today: the Personal tier (the new name for Development Mode; owner needs Premium, up to five other users), loopback redirects must use `http://127.0.0.1:<port>` and not `localhost`, and refresh tokens last 180 days and end with `invalid_grant`.

## D-018 · 2026-12-13 · Prior art: Vidify

Read: README and wiki only, no code. It detected the song through MPRIS on Linux and the SwSpotify library on macOS and Windows (its own docs say that library cannot read the playback position), searched YouTube for the title, and played the result by downloading it with youtube-dl/yt-dlp into VLC or mpv. Its optional "audiosync" (Linux only) recorded the desktop audio and cross-correlated it with the downloaded YouTube audio to find the offset. LGPL-3.0, archived in 2023.

Nothing is reused: every playback path downloads YouTube streams, which is off the table, and audiosync depends on that download. Klip does not need it anyway, because Spotify reports the position directly. The one idea kept is a user-set calibration offset in milliseconds, which the brief already has as the output-latency setting and the per-song nudge.

## D-019 · 2026-12-13 · A first look at whether the videos can be embedded at all

Three official videos by well-known Turkish hip hop artists, in the spike player: UZI "Umrumda Değil" and BLOK3 "SEVMEYİ DENEMEDİN" played (first frame after 1.2 s and 0.9 s, no pre-roll ad). Ezhel "Geceler" failed with player error 150: the owner, or an age restriction, does not allow embedded playback.

Three videos is an anecdote, not a rate, but it settles two things for M2. The resolver has to ask `videos.list` for `status.embeddable` and the age rating before it picks a video, and at run time errors 101 and 150 mean "step to the next candidate" (`isVideoUnplayable` in `src/shared/player-protocol.ts` already says so). Some headline songs will only ever get a fallback.
