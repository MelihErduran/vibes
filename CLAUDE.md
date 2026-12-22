# vibes

macOS desktop app that shows the official YouTube music video for whatever the Spotify desktop app is playing, muted and time-locked to the song. Audio always stays in Spotify.

- Full spec and milestones: `docs/BRIEF.md` (the source of truth; read it before starting a milestone).
- Decisions and the evidence behind them: `docs/DECISIONS.md`. Append an entry for every notable call.
- Status and roadmap: `docs/NEXT.md`. Read it at the start of a session, and update it whenever work stops.
- The public face: `README.md`. Update it with any command, requirement or behaviour it describes.

## Commands

```sh
npm run dev         # electron-vite dev server + Electron with HMR
npm run check       # typecheck + lint + test: the gate before calling a milestone done
npm run typecheck   # tsc for main/preload (node) and renderer (web)
npm run lint        # eslint
npm test            # vitest run
npm run build       # typecheck, then electron-vite build into out/
npm run package     # build, then electron-builder --dir: signed .app in release/
npm run package:dmg # the same, and a disk image
npm run icons       # the icons from their drawings in build/icons/
npm run smoke -- packaged   # or dev | preview: runs the app against the real YouTube player; --full adds full screen
npm run live        # runs the app against the real Spotify, and operates it: see below
npm run fixtures:report     # the ten fixture tracks, replayed offline: each pick and its reasons
npm run fixtures:record     # records them again from the real services: see below
npm run fixtures:capture    # adds the track Spotify is playing to the fixtures
```

`npm run smoke` needs the network and a desktop you can see; it is not part of `check`. Run it (at least `packaged`, about 80 s) after touching the player, the sync engine, the CSP, the Referer hook, window visibility, the view (normal, full screen, mini), or packaging. It does not build: `packaged` runs whatever is in `release/`, so run `npm run package` first.

`npm run live` (about five minutes) operates Melih's Spotify: it mutes it, plays, pauses, seeks, skips, quits and reopens it, then puts the track, position, play state and volume back (D-027). Run it after touching anything under `src/main/now-playing/`, and only when Melih has said tests may use his Spotify in this session (D-020). It needs Spotify open and paused on a track.

`npm run live -- --lock` does the same with one known video for every track and judges the sync lock too (D-046). Run it after touching the sync engine or its numbers. The app's window stays on top by itself, but must stay on the Space in view for the whole run, with no app in full screen, and nothing under `src/` may be edited meanwhile: it runs the dev build.

`npm run live -- --plays` (about five minutes, same conditions) only plays and pauses, 21 times, after a short pause, a long one and a seek in turn, and reports how long the video takes to be in step after each play. It judges nothing: use it before and after a change to the first seconds.

`npm run fixtures:record` uses the YouTube key in `.env.local` and up to 28 of the day's 100 searches (`--dry-run` shows the plan). Its recordings (`src/main/resolver/fixtures/recordings/`) are YouTube API data: never committed, deleted after 30 days. `npm run fixtures:report -- --all` lists every candidate scored; use it after touching the scorer (D-038).

`npm run dev` looks up a video for whatever Spotify plays, with the key in `.env.local` when none is stored. `VIBES_RESOLVER=off npm run dev` reads Spotify and asks no outside service, LRCLIB included; the live check runs that way (D-036). `VIBES_RESOLVER=fixed` shows one known public video for every track and asks nobody about the track: for work on the sync lock (D-045).

`VIBES_SETUP=show npm run dev` shows the first-run setup again. It is skipped whenever `VIBES_RESOLVER` is set alone.

`VIBES_DEMO=1 npm run dev` starts demo mode as soon as the terms are accepted (D-070), for recordings. Spotify is not read while it plays.

`VIBES_TRACE=1 npm run dev` prints a JSON line per clock event, snapshot, Spotify notification and window change (`2` adds every reading). Tracks appear only as per-run numbers: keep names, artists, artwork and URIs out of the trace and out of test output.

Spikes (M0 measurements, kept runnable) live in `spikes/`; see the header comment of each script for usage.

## Architecture rules

- Main process pipeline: `NowPlayingSource` (interface; macOS adapter now) → `SongClock` → `Resolver` (`src/main/resolver/`: `core/` is the pure scorer, `sources/` the HTTP adapters, `service.ts` decides what happens when) → `Store` (SQLite in `userData`, `src/main/store/`). Platform-specific code stays behind interfaces so Windows/Linux adapters can be added without touching the core.
- Song position never streams to the UI. The main process pushes a `NowPlayingSnapshot` with a clock anchor only when something changes, and both sides work out the position with `positionAt` (`src/shared/now-playing.ts`).
- A source reports only readings it trusts (`src/main/now-playing/source.ts`). Judgements about a reading belong in `macos/helper-protocol.ts`, which is pure; the JXA helper stays dumb.
- The song clock, the resolver's scoring core and the sync engine (`src/renderer/src/sync/sync-engine.ts`) are pure: no I/O, no `Date.now()`, no Electron imports. Time and data come in as arguments. They must stay unit-tested; this is the code people will read.
- The sync engine is the only thing that commands the player. Its numbers are in `sync-tuning.ts`, each with its measurement. Every player status must reach it one by one, never through React state (D-043). It moves the video up to 400 ms by its speed and further with a seek, because YouTube shows its title after every seek (D-064).
- Renderer gets no Node access: `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`. Everything crosses a typed IPC bridge defined once in `src/shared/` and exposed by the preload.
- Two pages, two origins. `vibes://app` is our UI: it has the bridge and runs no remote code. It frames `vibes://player` (the "player host", `src/player-host/`), the only place YouTube's script runs: no bridge, and a typed `postMessage` protocol (`src/shared/player-protocol.ts`) validated on both sides. Keep the host small and dumb; decisions belong in code that can be unit tested. Its URL stays exactly `vibes://player/`, because YouTube is sent that URL.
- CSP is strict, per page, sent as response headers, and allowlists only hosts we actually use (`src/main/security/csp.ts`). Adding a host means editing the CSP and saying why in `docs/DECISIONS.md`.
- The resolver's and the lyrics' requests are made by the main process, not by a page, and only to the hosts listed in `src/main/resolver/sources/http.ts`. Adding one means editing that list and saying why in `docs/DECISIONS.md`. Every YouTube request goes through the quota gate (`src/main/resolver/youtube-gate.ts`).
- Lyrics: `src/main/lyrics/`. `lrc.ts` and `pick.ts` are pure; the service asks LRCLIB once per new song and caches the answer (D-048).
- The menu bar, the app menu and the hotkeys run the same commands (`src/main/commands.ts`). Closing the main window hides it (`main-window.ts`), and a new song is not looked up while it is hidden or minimized (`track-gate.ts`). The settings window is a second window with the same page and no player (D-056).
- The library window is a third window with the same page and no player (D-066), and the About window a fourth (D-068). `src/main/library/library.ts` is the only code that writes the user's say in a song that is not playing: it writes the store, then tells the resolver (`storeChanged`), which shows the playing song again from the store. `describe.ts` is pure and uses the resolver's own ranking. Side windows are made by `src/main/side-window.ts`.
- Demo mode (`src/main/demo/`, D-070) plays two fixture songs in Spotify's place, silent, and Spotify is not read meanwhile. The real resolver never hears of a demo song (`match-router.ts`), and nothing about one is written to the store (`memory-store.ts`): a song in the store is in the Library.
- What shows with a song (cover or video, lyrics, the lyrics' times) is chosen per song and kept by `src/main/showing.ts`. While the cover shows, the player is stopped and no video is looked up (D-061).
- Nothing is sent to Spotify, and no service is asked anything, not even by the resolver's background work, before the privacy policy and terms of use (`PRIVACY.md`) are accepted in the first-run setup (`src/main/setup.ts`, D-068). Raise `TERMS_VERSION` (`src/shared/about.ts`) with the policy's own version whenever vibes starts to read, keep or send something it does not describe: everyone is then asked again.
- In full screen the strip that names the song comes and goes (`layout/strip-presence.ts`), and the video makes room for it where it would lie over the player (`layout/strip-place.ts`, D-060).
- YouTube's own controls are a setting (D-063). The player has them or not from its creation, so `Root.tsx` starts the app again when it changes, and the host creates nothing before the UI's `hello` has told it.
- Normal window, full screen and mini player are one window and one page (D-051). `src/main/view.ts` is the only code that moves or sizes it. The player's iframe must keep its place in the React tree, or YouTube's player loads again. Where the panels go is decided in `src/renderer/src/layout/layout.ts`, which is pure (D-050).
- The store's schema changes only by adding a migration (`src/main/store/schema.ts`). A read never throws because of what is stored. Pins, rejections, sync offsets, song options and settings are the user's; everything else is a cache.
- No backend server. Bring-your-own API keys, stored with Electron `safeStorage`, never written to the repo, logs, or the renderer.
- Ask before adding heavy dependencies or changing this architecture.

## Compliance guardrails

YouTube (these shape the UI; do not work around them):

- Official IFrame Player API only. No yt-dlp, scrapers, Invidious/Piped, or other unofficial sources. Never download or store video or audio.
- Documented player parameters and methods only. `mute` is not a documented parameter: mute with `player.mute()`.
- The player is always muted.
- Nothing may overlay or obscure any part of the player: no lyrics on top, no cropping the iframe to fill the screen. Letterbox it; backdrop, lyrics, and track info go outside the player rectangle.
- Name YouTube as the source wherever the app shows a video or a video's title (D-068). Text only: no YouTube logo on vibes's own pages.
- Player viewport at least 200x200 (a 16:9 mini player is at least 356x200; 480x270 recommended).
- Only start playback while the player is visible (more than half on screen). Pause when the window is hidden or minimized: no background playback. One playing player at a time. Cueing the next video without playing is fine.
  - Anything that starts or resumes playback must go through `usePlayerVisibility` (page visible AND the main process says the window is shown). `document.visibilityState` alone is not enough on macOS; see D-015.
- Every embed request must carry an HTTP `Referer` identifying this app (`https://<bundle id>`), or YouTube returns Error 153. Verify in a packaged build, not only in dev (`npm run smoke -- packaged`).
  - The header is added in `src/main/security/youtube-referer.ts`. Electron keeps one `onBeforeSendHeaders` listener per session, so never register another one elsewhere: it would silently replace this one.
- YouTube Data API: exactly one Google Cloud project, no quota sharding. `search.list` has its own bucket of 100 calls/day; everything else shares 10,000 units/day; both reset at midnight Pacific. Stored API data must be refreshed or deleted within 30 days.

Spotify:

- v1 reads the desktop app through AppleScript/JXA only. No Spotify Web API until M6.
- The app never sends Spotify a command: it reflects playback and has no controls (D-020). Only the live check does, as a test.
- Never launch Spotify as a side effect of polling: check that it is running before sending it any Apple event.
- Skip `spotify:ad:` and `spotify:episode:`. Match `spotify:local:` tracks by title and artist.

Other services (MusicBrainz, LRCLIB, Deezer, TheAudioDB, Wikimedia): respect rate limits, send a descriptive User-Agent, keep attribution where required.

## Working agreement

- Milestones are in `docs/BRIEF.md`. Stop after each one, show Melih, and wait for a go-ahead before starting the next.
- A milestone is done only when `npm run check` passes. Commit each self-contained piece as it is finished and passes its checks, not one big commit at the end.
- Ask Melih about naming and visual taste. The license is MIT (D-065). Make other calls yourself and log them in `docs/DECISIONS.md`.
- If something in the brief turns out to be wrong or outdated, say so and adapt; don't silently follow it.
- No secrets in git.
- The repository is meant for the public (D-065): nothing private in files, commit messages or test output, and only claims the code or `docs/DECISIONS.md` supports.
- Source only (D-065): no GitHub releases and no shared builds. Sharing one needs notarization and the duties in D-031 first.

## Gotchas

- The repo can be checked out under a path with a space in it, and is on Melih's Mac. Quote paths in scripts.
- Spotify's AppleScript `duration` is in milliseconds (the dictionary says seconds); `player position` is in seconds. With crossfade on, the reported duration is shorter than the catalogue's by the crossfade time. More in D-011.
- macOS ties the "control Spotify" permission to the code signature. Packaged builds are signed with this Mac's own certificate, so it lasts across rebuilds (D-055); without one (`npm run signing:create`) they are signed ad hoc and every rebuilt `.app` asks again. In `npm run dev` the permission belongs to the terminal that launched Electron.
- On macOS, window `show`/`hide` events and the page's visibility follow what the window server reports, not what the code just called. Read state (`isVisible()`, `isMinimized()`) instead of trusting an event name. The one use of the events is deliberate: `src/main/window-shown.ts` requires the last of them to be `show`, because that is macOS saying the window can be seen (D-026).
- JXA hands back `NSUInteger` values (`NSArray.count`, `NSData.length`) as strings. Convert with `Number()`.
- The fixture report and the replay tests name the ten fixture tracks, which are committed test data. The trace still never names a track, and nothing else Melih listens to goes into a request made during development: use `VIBES_RESOLVER=off` when a test plays his Spotify.
- Node 26 cannot run the app's TypeScript by itself; scripts that need it call `registerTypeScript()` from `scripts/typescript-hooks.mjs`.
- Spotify reports "stopped, no track" for a moment while it quits and while it starts, and at the end of a song with crossfade on its position can stick at the duration for about 4.5 s while it says "playing". More in D-027.
