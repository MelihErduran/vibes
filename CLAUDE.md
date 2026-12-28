# vibes

- `docs/BRIEF.md` is the spec and the milestones. Read it before starting a milestone.
- `docs/DECISIONS.md` holds the decisions and their evidence (D-0xx). Append an entry for every notable call.
- `docs/NEXT.md` is the status. Read it at the start of a session and update it whenever work stops.
- Update `README.md` with any command, requirement or behaviour it describes, and `CHANGELOG.md` with any change a user would notice.

## Commands

```sh
npm run check              # typecheck, lint, tests: the same script CI and the Stop hook run
npm run package            # signed .app in release/
npm run fixtures:report    # replays the ten fixture tracks offline; after touching the scorer, add -- --all (D-038)
```

`/smoke-check` and `/live-check` test what `npm run check` can't: the real YouTube player and the real Spotify. After touching `src/main/now-playing/` or the sync engine, ask Melih to run `/live-check`. It operates his Spotify, so only he starts it (D-020).

Settings for `npm run dev`:

- `VIBES_RESOLVER=off` reads Spotify and asks no outside service about the song. Use it whenever a test plays Melih's Spotify, because what he listens to is private (D-036).
- `VIBES_RESOLVER=fixed` shows one known video for every track, for work on the sync lock (D-045).
- `VIBES_SETUP=show` shows the first-run setup again. `VIBES_DEMO=1` starts demo mode, for recordings (D-070).
- `VIBES_TRACE=1` prints a JSON line per clock event, snapshot and window change (`2` adds every reading). Keep names, artists, artwork and URIs out of it and out of test output.

## Architecture rules

What the code does not say about itself, or says far from where it would be broken.

- The song clock, the resolver's scoring core and the sync engine stay pure: no I/O, no `Date.now()`, no Electron imports. They are the code people will read, and the tests depend on it.
- Song position never streams to the UI. The main process pushes a snapshot with a clock anchor only when something changes.
- Every player status reaches the sync engine one by one, never through React state, which can merge two into one (D-043). The engine is the only thing that commands the player.
- The player's iframe keeps its place in the React tree, or YouTube's player loads again (D-051).
- The player page's URL stays exactly `vibes://player/`, because YouTube is sent that URL. Keep that page small: it is the only place remote code runs, and it has no bridge.
- `src/main/view.ts` is the only code that moves or sizes the window, and `src/main/library/library.ts` the only code that writes the user's choice for a song that is not playing.
- The JXA helper stays dumb. Judgements about a reading belong in `macos/helper-protocol.ts`, which can be tested.
- Platform-specific code stays behind interfaces, so that Windows and Linux can be added without touching the core.
- A new host needs an edit to the CSP (`src/main/security/csp.ts`) or the list in `src/main/resolver/sources/http.ts`, and its reason in `docs/DECISIONS.md`. Every YouTube request goes through the quota gate.
- Nothing is sent to Spotify or any service before the terms are accepted in the setup. Raise `TERMS_VERSION` with the version in `PRIVACY.md` whenever vibes starts to read, keep or send something the policy does not describe: everyone is then asked again (D-068).
- Nothing about a demo song is written to the store, because a song in the store shows in the Library (D-070).
- The store's schema changes only by adding a migration. Pins, rejections, sync offsets, song options and settings are the user's; everything else is a cache.
- No backend server. API keys are the user's own, kept with `safeStorage`, and never reach the repo, the logs or the renderer.
- Ask before adding a heavy dependency or changing this architecture.

## Compliance guardrails

YouTube's terms shape the UI, so do not work around these:

- Official IFrame Player API only, with documented parameters and methods. No yt-dlp, scrapers, Invidious, Piped or other unofficial sources. Never download or store video or audio.
- The player is always muted, with `player.mute()`: `mute` is not a documented parameter.
- Nothing overlays or obscures any part of the player: no lyrics on top, no cropping to fill the screen. Letterbox it, and put everything else outside its rectangle. The one exception, by Melih's decision against the terms: in full screen, where there is no bar for it, the strip lies over the foot of the player while it shows (D-074).
- One exception to "no cropping", also his: the setting that fills a display taller than 16:9, off by default, in full screen only, and not beside lyrics or with YouTube's own controls on (D-075).
- Name YouTube as the source wherever the app shows a video or a video's title. Text only, no YouTube logo (D-068).
- The player is at least 200x200 (a 16:9 mini player at least 356x200).
- Playback starts only while the player is visible, and pauses when the window is hidden or minimized. Anything that starts or resumes it goes through `usePlayerVisibility`, because `document.visibilityState` alone is not enough on macOS (D-015). One playing player at a time.
- Every embed request carries an HTTP `Referer` that names this app, or YouTube returns Error 153. Electron keeps one `onBeforeSendHeaders` listener per session, so registering another anywhere silently replaces the one in `src/main/security/youtube-referer.ts`.
- One Google Cloud project, no quota sharding. `search.list` has 100 calls a day, everything else shares 10,000 units, and both reset at midnight Pacific. Stored API data is refreshed or deleted within 30 days.

Spotify:

- vibes reads the desktop app through AppleScript/JXA only. No Web API until M6.
- The app never sends Spotify a command (D-020), and never launches it by polling: check that it is running before sending any Apple event.
- Skip `spotify:ad:` and `spotify:episode:`. Match `spotify:local:` tracks by title and artist.

MusicBrainz, LRCLIB, Deezer, TheAudioDB and Wikimedia: respect the rate limits, send a descriptive User-Agent, and keep attribution where it is required.

## Working agreement

- Stop after each milestone, show Melih, and wait for a go-ahead before the next.
- Commit each self-contained piece as it is finished and passes `npm run check`, not one big commit at the end.
- Ask Melih about naming and visual taste. Make other calls yourself and log them in `docs/DECISIONS.md`.
- If something in the brief turns out to be wrong or outdated, say so and adapt.
- The repository is public (D-065): nothing private in files, commit messages or test output, and only claims the code or `docs/DECISIONS.md` supports.
- Source only: no GitHub releases and no shared builds. Sharing one needs notarization and the duties in D-031 first.

## Gotchas

- The repo's path can have a space in it. Quote paths in scripts.
- Spotify's AppleScript `duration` is in milliseconds (its dictionary says seconds), `player position` in seconds. With crossfade on, the duration is shorter than the catalogue's by the crossfade time (D-011).
- Spotify reports "stopped, no track" for a moment while it quits and starts. With crossfade on, the position can stick at the duration for about 4.5 s while it says "playing" (D-027).
- macOS ties the "control Spotify" permission to the code signature. `npm run signing:create` makes this Mac's certificate; without it every rebuilt `.app` asks again (D-055). In `npm run dev` the permission belongs to the terminal.
- Window `show`/`hide` events follow what the window server reports, not what the code just called. Read `isVisible()` and `isMinimized()` instead; `src/main/window-shown.ts` is the one deliberate exception (D-026).
- JXA hands back `NSUInteger` values (`NSArray.count`, `NSData.length`) as strings. Convert with `Number()`.
- Node 26 cannot run the app's TypeScript by itself. Scripts that need it call `registerTypeScript()` from `scripts/typescript-hooks.mjs`.
