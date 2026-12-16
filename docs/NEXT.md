# Status and next steps

Read this first in a new session. It says where the project stands, what is waiting on Melih, and what to do next. Update it whenever work stops: at the end of a milestone, or midway if a session ends early.

Last updated: 2026-12-15, with M4 built and waiting for Melih to look at it.

## Where things stand

- **M0 to M3 are done and approved**, and on `main`.
- **M4 (fallbacks) is built**, on the branch `m4-fallbacks`, not merged and not pushed. It waits for Melih to try it.
- **What M4 added.**
  - When a song has no official video, the app searches once more for a live or studio clip of it. Such a clip plays freely instead of locked, round and round, and pauses with the song (D-049).
  - Otherwise the album art, over a slowly drifting blurred copy of itself, which also fills the space beside a video (D-050).
  - Lyrics from LRCLIB, with the current line from the song clock: beside the cover, beside the video where there is room, or with the "Lyrics" button (D-048, D-050).
  - Full screen on a chosen display and a mini player, in the same window (D-051).
- **Left out on purpose:** the slideshow of artist photos (D-047).
- **What passed on 2026-12-15:**
  - `npm run check`: 97 files, 2,908 tests.
  - `npm run package`, then `npm run smoke -- packaged`: pass, now with the mini player as a step.
  - `npm run live -- --lock`, twice, **without a clean pass overall** (D-052). Every step that could be judged passed in at least one of the two runs. Steady drift: 10 ms at the median, 21 to 23 ms at the 95th percentile. Spotify was put back as it was both times.
  - The real app driven through full screen, Esc, mini and back: the video was loaded once.
- M4's decisions are D-047 to D-052 in `docs/DECISIONS.md`.
- **The store moved to version 3** (lyrics). A build from `main` older than M4 finds the file too new and runs without its memory for that session; the file is left alone.

## Waiting on Melih

1. **M4: try it with real songs, then say whether to merge.** Worth looking at: a song with no video, lyrics in step or not, the mini player, full screen, and on an external display the "▾" button and the side panels.
2. **The M4 look and words:** the size and weight of the lyrics, how dark the backdrop is and how fast it drifts (`styles.css`), and the buttons' words "Lyrics", "Mini", "Full screen", "On top", "Back", "Exit" (`src/renderer/src/layout/ViewButtons.tsx`).
3. **The list of channels trusted for live and studio clips** (`SESSION_CHANNELS` in `src/main/resolver/core/vocabulary.ts`): he may know more, Turkish ones above all.
4. **The M3 wording and look** (D-044): everything in `src/renderer/src/sync/sync-text.ts`, and the row itself. Under about 800 px of width it scrolls sideways.
5. **Choices in the M2 window** that were kept neutral and are his (D-037): the controls row and its labels, every message in `src/renderer/src/match/match-text.ts`, and the debug panel's new fields. The M1 choices (D-025) are still open too.
6. **The M1 checks that need him at the screen** (below). Still open.
7. **More fixture kinds, if he wants them.** The ten have no live version, no visualizer-only track, no English video with a long intro, and no song whose best clip is a live one. `npm run fixtures:capture` adds the track Spotify is playing; `npm run fixtures:record` then records it (two or three searches).
8. **Policy:** the two risks in D-017 and the scoring question in D-031. None blocks a personal build; M6 and open-sourcing need them decided.

## The fixtures

Ten tracks in `src/main/resolver/fixtures/tracks.json`, each with the answer Melih confirmed (`expect`). `npm run fixtures:report` replays them offline and prints every pick with its reasons; `--all` adds every candidate that was scored. The recordings behind it are on this machine only and expire on 2027-01-13 (YouTube's 30-day rule); `npm run fixtures:record` makes them again for at most 28 searches. Without recordings the replay tests are skipped, not failed.

## Checks that need Melih at the screen

Use the debug panel: "on screen" says whether the player may play, "spotify" says what the app thinks Spotify is doing, "event" is the last thing the clock noticed.

1. **The packaged app and macOS's permission prompt** (D-013, D-022). Run `npm run package`, then open `release/mac-arm64/vibes.app` from Finder with Spotify open.
   - macOS should ask whether vibes may control Spotify. Until it is answered the strip says "Looking for Spotify…".
   - Allow: the strip shows the track within a second or two.
   - To see the refusal: quit vibes, run `tccutil reset AppleEvents io.github.meliherduran.vibes`, open vibes again and choose Don't Allow. The strip should say "vibes is not allowed to read Spotify" and where to fix it. After turning it on in System Settings > Privacy & Security > Automation, the track should appear within about 5 s without restarting vibes.
   - Run `npm run package` again and open the app: D-013 expects the prompt again, because an ad-hoc signature changes with every build.
2. **The on-screen rule** (D-026), in the packaged app or `npm run dev`. The failure to look for is the window plainly in view while "on screen" says no for more than a second. Before each resume "no" for about 0.2 s is normal.
   - Launch on a normal desktop: "yes" within about a second, and the video plays. (Seen in dev, 0.4 to 0.9 s.)
   - Launch behind a full-screen app: put an app in full screen, run `sleep 5; open -g release/mac-arm64/vibes.app` from a terminal, switch to the full-screen app within 5 s, wait 15 s, then switch to vibes. The video should start within about a second, where the song is, and not have played before (the lock's reports in the trace say when it loaded).
   - Another Space: switch Space for 10 s, come back. It should resume within about a second, where the song is by then.
   - Lock the screen (Ctrl+Cmd+Q) for 15 s and unlock: the same.
   - `pmset displaysleepnow`, wait, wake with a key: the same.
   - The app's own full screen (the green button), in and out: "yes" and playing in both.
   - Cover the window completely with another app's window and uncover it; Cmd+H and click the Dock icon; Cmd+M and restore: each should end in "yes" and playing. (Covered by one of the app's own windows is part of the smoke check and passed in all seven runs.)
   - If any of these fails, the useful evidence is the trace: `VIBES_TRACE=1 npm run dev` prints a `window` line for every change.
3. **Sleep and wake with a song playing.** Close the lid or run `pmset sleepnow`, wait a minute, wake the Mac. The strip should show the right position within a second or two, and "event" should not show a seek. (The stand-in, freezing the app for 25 s, passes in the live check.)
4. **A podcast episode and a local file.** An episode should show "A podcast episode is playing". A local file should show its name and artist with a "local file" tag. Ads cannot be produced on a Premium account, so that path has unit tests only.

## Starting a session

If M4 is approved, merge it and delete the branch (D-039), then for M5:

```sh
git switch main
git switch -c m5-mac-polish     # D-002: one branch per milestone, deleted once merged (D-039)
npm install      # only if node_modules is missing
npm run check    # should pass before anything is changed
```

- After touching anything under `src/main/now-playing/`, run `npm run live`; it operates his Spotify, so ask first in each session (D-020).
- After touching the sync engine: the smoke check, and `npm run live -- --lock` with the same permission (D-046).
- After touching the player, the CSP, window visibility or packaging: `npm run package`, then `npm run smoke -- packaged`. The smoke check does not build (D-038).
- After touching the scorer: `npm run fixtures:report` shows what changed for the ten tracks, offline.
- The schema changes only by adding a migration (D-038).

## Left over from M4, none of it blocking

- **The first seconds after play** missed the live check's 4 s limit once in two runs (D-052). The cure is the one listed under M3 below.
- **No real song has shown a loose clip yet.** None of the ten fixtures has one; the behaviour is tested against the simulated player only (D-049).
- **Full screen on a second display** is tested with a simulated window only: one display was connected.
- **The mini player does not float over another app's full-screen window** (D-051).
- **Lyrics can be a second or so off** where LRCLIB's versions disagree about the times (D-048). There is no way yet to pick another version or shift them.
- **Full screen does not hide the mouse pointer.**

## Left over from M3, none of it blocking

- **A first guess for music videos with an intro.** Melih noticed it with real songs and put it off (2026-12-15); until then "Song starts now" sets it by hand. The brief asks for intro-length heuristics tested against the fixtures. It needs offsets measured by ear first (D-042): Melih sets them in the app for the ten fixture tracks, they go into `tracks.json`, and a report compares guesses with them. Not built.
- **The first seconds after play or a seek.** Spotify's sound starts 75 to 350 ms after it says "playing", so the video can be up to about 0.2 s ahead until it is corrected, 2.6 to 3 s later (D-046). Starting it a little late on purpose would shorten that.
- **Not measured:** ads in front of a video, a slow connection, real sleep, Bluetooth, and the brief's "video on screen within about 1.5 s of a track change when cached".
- **The video's own end cards** can show in its last 10 s or so. They are part of the video, and nothing may cover them (D-040).
- If storing a new output latency fails, the field keeps showing the typed value although the old one is in force.

Follow-ups from M2, none of them blocking:

- MusicBrainz: the per-artist video search the D-032 probe used is not in the adapter (D-035). It would find more video links for artists MusicBrainz knows.
- A "slowed" fan edit can be a late candidate for a "sped up" track (D-038).
- `SetApiKeyResult` has no "too long" answer; the UI says "could not save". The quota's shape is described twice (store and shared). `OfficialChannel.source` allows `theaudiodb`, which nothing produces.
- Electron's `net.fetch` was not tried; the sources use Node's `fetch` (D-035).
- The next song cannot be found ahead of time: AppleScript does not say what is queued. That needs the Web API (M6).

## To explore after M2

- **Genius as a fourth free source for the video link** (Melih's idea, 2026-12-14). The Genius API's song endpoint returns a `media` list whose entries name a provider (YouTube among them) and a URL, and Genius is strongest where MusicBrainz and TheAudioDB were weakest in D-032: hip hop and small artists. A spike should answer, before any code in the app:
  - coverage and link quality on the D-032 probe set and on the ten fixture tracks: how often is there a YouTube link, and is it the official video;
  - the current API terms and rate limits (not read yet), and what attribution they ask for;
  - the cost: an access token (bring-your-own, like the YouTube key, and optional), and two requests per track (a search for the song id, then the song, because `media` is only on the song endpoint).
  - If it earns its place it is one more adapter behind `FreeSources` (`src/main/resolver/sources/`), a new host in the allowlist and a DECISIONS entry. Its link is a candidate like any other: checked with `videos.list` and scored.
  - Why it matters more than it did: on the ten fixture tracks the free sources gave no video link at all, and an official channel for two of seven artists (D-038). Every new track costs one or two of the day's 100 searches.
  - Not for lyrics: the API returns no lyric text, getting it would mean scraping genius.com, and Genius lyrics carry no timestamps. Synced lyrics stay with LRCLIB (M4).
- **Clips of the artist as a background** (Melih, 2026-12-14 and 15): when a song has no video and no live or studio clip of its own, show something of the artist's (a studio session, a clip of another song) before falling back to the album art. For after M4 (D-047). The artist's uploads can be listed with `playlistItems.list`, which costs a unit and not a search; that needs the artist's channel id, which the free sources gave for two of seven fixture artists, and which a found video's facts also carry. An artist's "Official Audio" upload is not that fallback (D-039).
- **The slideshow** of artist photos and other covers (the brief's M4) was left out on purpose (D-047).

## Later milestones: what M0 to M4 already tell us

The plan for each is in `docs/BRIEF.md`. These are the findings that change how they should be built.

- **M5 (Mac polish)**: builds are ad-hoc signed, so macOS asks for the Spotify permission again after every rebuild (D-013). The menu bar's mini and full-screen items go through `ViewController` (`src/main/view.ts`), which enters either only from the normal window. The "not allowed" state already exists in the strip; onboarding should explain the prompt before it appears. Sharing builds needs a Developer ID.
- **M6 (Spotify login)**: blocked on the D-017 decision.
- **M9 (other platforms)**: only macOS has a now-playing source. Elsewhere the UI stays at "Looking for Spotify…" (D-023).

## On this machine, not in git

- `.env.local` holds the YouTube API key for development (`VIBES_YOUTUBE_API_KEY`, D-029). Never printed, never committed.
- `src/main/resolver/fixtures/recordings/` holds the ten recordings (YouTube API data: 30 days at most, D-031, D-038).
- `release/` holds the packaged app (`release/mac-arm64/vibes.app`) and the spike app. Rebuild with `npm run package`.
- `~/Library/Application Support/vibes` is the app's user-data folder: the browser's caches, and since M2 the store (`vibes.sqlite3`) and, once a key is pasted in, `youtube-api-key.bin`.
- `spikes/**/results/` holds raw measurements, including the names of tracks Melih was listening to. Keep it out of git and out of any request to an outside service.
- The live check writes its trace and results to a directory under the OS temp dir (or `--out`). They contain no track names, artists or URIs: tracks appear as numbers.
