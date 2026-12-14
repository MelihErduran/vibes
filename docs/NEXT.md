# Status and next steps

Read this first in a new session. It says where the project stands, what is waiting on Melih, and what to do next. Update it whenever work stops: at the end of a milestone, or midway if a session ends early.

Last updated: 2026-12-14, at the end of M2.

## Where things stand

- **M0 and M1 are done** and merged into `main`.
- **M2 (resolver + cache) is built and committed on the branch `m2-resolver`**, which is pushed (D-029). It is not merged: `main` takes a milestone only after Melih's go-ahead (D-002).
  - When the track changes, the app finds its video: the cache first (SQLite in the user-data folder), then the free sources (TheAudioDB, MusicBrainz, Wikidata), then at most two YouTube searches, with every candidate checked through `videos.list` and scored. The best one plays; the next four are kept for "Wrong video".
  - Under the strip there is a controls row: "Wrong video", a field to paste a YouTube link and pin it, "Unpin", "Try again", and the YouTube API key (stored with `safeStorage`, never shown again). The debug panel shows the match, its reasons, the day's quota and how many tracks are queued for tomorrow.
  - With no video, the player stops and leaves the stage, and a message says why (nothing found, no key, quota used up, offline).
  - The video still starts at 0 and is not synced to the song. That is M3.
- **What passed on 2026-12-14**, on the code as committed:
  - `npm run check`: 71 files, 2,260 tests (10 of them are the fixture replays, which run only where the recordings are).
  - `npm run package`, then `npm run smoke -- packaged`: pass, including the new "song with no video" step and the store probe (the SQLite module loads from outside the asar).
  - `npm run live`: pass, with Spotify put back as it was. It now runs the app with the resolver off (D-036).
  - The ten fixture tracks recorded from the real services and replayed offline: nine get a video, one gets "no video" (D-038).
- **Not done, and why:** the app has not been run with the real resolver against a real song. That would look up videos for whatever is in Melih's Spotify, which development does not do without him (D-029). It is the first thing in the list below.
- M2's decisions are D-029 to D-038 in `docs/DECISIONS.md`.

## Waiting on Melih

1. **Try M2 and say go, or say what to change.** `npm run dev` with Spotify open. In development the app uses the key in `.env.local`; from then on it asks YouTube and the free sources about whatever plays, as the finished app will. (`VIBES_RESOLVER=off npm run dev` reads Spotify and looks nothing up.) Things to try: skip through a few tracks, "Wrong video", paste a link to pin and "Unpin", a track with no video, then the same track again (it should come from the cache at once: the debug panel says `cached`).
2. **Confirm the ten fixture picks** (next section). The 9-of-10 target is checked only against answers he has confirmed.
3. **One policy question from the fixtures: "Official Audio" uploads.** One track's only official upload is titled "Official Audio" on the artist's own channel. D-034 rejects those like art tracks (the brief's reason: a still image is no better than the album art), so that track shows no video. If he would rather see the artist's upload than nothing, it is one cue to remove.
4. **Choices in the M2 window** that were kept neutral and are his (D-037): the controls row and its labels, every message in `src/renderer/src/match/match-text.ts`, and the debug panel's new fields. The M1 choices (D-025) are still open too.
5. **The M1 checks that need him at the screen** (below). Still open.
6. **Policy:** the two risks in D-017 and the scoring question in D-031. None blocks a personal build; M6 and open-sourcing need them decided.

## The ten fixture picks to confirm

`npm run fixtures:report` prints this with every reason; `--all` adds every candidate that was scored. The recordings behind it are on this machine only and expire on 2027-01-13 (YouTube's 30-day rule); `npm run fixtures:record` makes them again for at most 19 searches.

| #   | Fixture                                 | Pick                                                                                                                               | Score |
| --- | --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ----- |
| 1   | `kaanwein-sen-and-ben`                  | https://youtu.be/9z2n-HeTbSs "kaanwein - sen&ben (Music Video)", channel kaanwein                                                  | 98    |
| 2   | `fakemink-chiltern-firehouse`           | https://youtu.be/4nKg4uV8H38 "(official music video)", channel fakemink                                                            | 110   |
| 3   | `drake-make-them-know`                  | https://youtu.be/rThDEqJsRtk "Drake - Make Them Know", DrakeVEVO. **3:11 for a 4:04 song**                                         | 108   |
| 4   | `purc-two-faced`                        | https://youtu.be/Ph7a_LSY6rc "two faced - purc", channel purc. Not labelled a video of any kind                                    | 77    |
| 5   | `puresnow-i-wanna-be-honest`            | https://youtu.be/1_PJiCgloqo "(Official Video)", channel PureSnow                                                                  | 105   |
| 6   | `fakemink-wrong-relief`                 | **no video** (only an "Official Audio" upload; see the question above)                                                             |       |
| 7   | `drake-b-s-on-the-table-feat-21-savage` | https://youtu.be/Z8wKeg_nRVI DrakeVEVO, 2:49 for 2:13                                                                              | 115   |
| 8   | `pastel-ghost-dark-beach-sped-up`       | https://youtu.be/UhZp1-YIh1M "Dark Beach (Sped Up)", channel PASTEL GHOST                                                          | 109   |
| 9   | `serebro`                               | https://youtu.be/ivB-uGCnqOc "SEREBRO – СЛОМАНА", the producer's channel. **Passed at exactly 60**, the lowest score that is shown | 60    |
| 10  | `puresnow-fr-dom`                       | https://youtu.be/9n8Zk9yWsIg "PureSnow - FREEDOM (Official Music Video)" (found after the fix in D-038)                            | 103   |

For each: is it the right video? If another one is right, its link. Then `expect` and `kinds` are filled in `tracks.json` and the gate in `replay.test.ts` starts to count.

The set has no live version, and the brief's list of kinds asks for one (also a visualizer-only track and an English video with a long intro, if none of these ten is one). `npm run fixtures:capture` adds tracks from what Spotify is playing.

## Checks that need Melih at the screen

Use the debug panel: "on screen" says whether the player may play, "spotify" says what the app thinks Spotify is doing, "event" is the last thing the clock noticed.

1. **The packaged app and macOS's permission prompt** (D-013, D-022). Run `npm run package`, then open `release/mac-arm64/vibes.app` from Finder with Spotify open.
   - macOS should ask whether vibes may control Spotify. Until it is answered the strip says "Looking for Spotify…".
   - Allow: the strip shows the track within a second or two.
   - To see the refusal: quit vibes, run `tccutil reset AppleEvents io.github.meliherduran.vibes`, open vibes again and choose Don't Allow. The strip should say "vibes is not allowed to read Spotify" and where to fix it. After turning it on in System Settings > Privacy & Security > Automation, the track should appear within about 5 s without restarting vibes.
   - Run `npm run package` again and open the app: D-013 expects the prompt again, because an ad-hoc signature changes with every build.
2. **The on-screen rule** (D-026), in the packaged app or `npm run dev`. The failure to look for is the window plainly in view while "on screen" says no for more than a second. Before each resume "no" for about 0.2 s is normal.
   - Launch on a normal desktop: "yes" within about a second, and the video plays. (Seen in dev, 0.4 to 0.9 s.)
   - Launch behind a full-screen app: put an app in full screen, run `sleep 5; open -g release/mac-arm64/vibes.app` from a terminal, switch to the full-screen app within 5 s, wait 15 s, then switch to vibes. The video should start from the beginning, not be 15 s in.
   - Another Space: note the video time, switch Space for 10 s, come back. It should resume, having advanced by at most about half a second.
   - Lock the screen (Ctrl+Cmd+Q) for 15 s and unlock: the same.
   - `pmset displaysleepnow`, wait, wake with a key: the same.
   - The app's own full screen (the green button), in and out: "yes" and playing in both.
   - Cover the window completely with another app's window and uncover it; Cmd+H and click the Dock icon; Cmd+M and restore: each should end in "yes" and playing. (Covered by one of the app's own windows is part of the smoke check and passed in all seven runs.)
   - If any of these fails, the useful evidence is the trace: `VIBES_TRACE=1 npm run dev` prints a `window` line for every change.
3. **Sleep and wake with a song playing.** Close the lid or run `pmset sleepnow`, wait a minute, wake the Mac. The strip should show the right position within a second or two, and "event" should not show a seek. (The stand-in, freezing the app for 25 s, passes in the live check.)
4. **A podcast episode and a local file.** An episode should show "A podcast episode is playing". A local file should show its name and artist with a "local file" tag. Ads cannot be produced on a Premium account, so that path has unit tests only.

## Starting a session

After Melih's go-ahead for M2:

```sh
git switch main && git merge --ff-only m2-resolver && git push   # D-002, D-029
git switch -c m3-sync-lock
npm install      # only if node_modules is missing
npm run check    # should pass before anything is changed
```

Then read the M3 line and the sync section of `docs/BRIEF.md`, and D-012, D-026 and D-027.

If he asks for changes to M2 instead, stay on `m2-resolver`.

- After touching anything under `src/main/now-playing/`, run `npm run live`; it operates his Spotify, so ask first in each session (D-020).
- After touching the player, the CSP, window visibility or packaging: `npm run package`, then `npm run smoke -- packaged`. The smoke check does not build (D-038).
- After touching the scorer: `npm run fixtures:report` shows what changed for the ten tracks, offline.
- The schema changes only by adding a migration (D-038).

## Next: M3, the sync lock

From the brief: "offset model, drift correction, nudges, 'song starts now', latency setting, persistence."

Where it connects to M2:

- The match snapshot (`src/shared/match.ts`) says which video is showing and what kind it is; `kind` decides the first guess at the offset (lyric videos and visualizers start near 0, music videos may have an intro).
- The store (`src/main/store/`) is where a confirmed offset belongs, per track and video. That is a new migration.
- What the player is told and when is in `src/renderer/src/player/stage-plan.ts`, a pure function. Sync commands belong next to it.
- The fixtures already show the awkward cases: a video 53 s shorter than its song (fixture 3) and one 36 s longer (fixture 7). The video ending before the song needs a decision in M3.

Follow-ups from M2, none of them blocking:

- MusicBrainz: the per-artist video search the D-032 probe used is not in the adapter (D-035). It would find more video links for artists MusicBrainz knows.
- A "slowed" fan edit can be a late candidate for a "sped up" track (D-038).
- `SetApiKeyResult` has no "too long" answer; the UI says "could not save". The quota's shape is described twice (store and shared). `OfficialChannel.source` allows `theaudiodb`, which nothing produces.
- Electron's `net.fetch` was not tried; the sources use Node's `fetch` (D-035).

## To explore after M2

- **Genius as a fourth free source for the video link** (Melih's idea, 2026-12-14). The Genius API's song endpoint returns a `media` list whose entries name a provider (YouTube among them) and a URL, and Genius is strongest where MusicBrainz and TheAudioDB were weakest in D-032: hip hop and small artists. A spike should answer, before any code in the app:
  - coverage and link quality on the D-032 probe set and on the ten fixture tracks: how often is there a YouTube link, and is it the official video;
  - the current API terms and rate limits (not read yet), and what attribution they ask for;
  - the cost: an access token (bring-your-own, like the YouTube key, and optional), and two requests per track (a search for the song id, then the song, because `media` is only on the song endpoint).
  - If it earns its place it is one more adapter behind `FreeSources` (`src/main/resolver/sources/`), a new host in the allowlist and a DECISIONS entry. Its link is a candidate like any other: checked with `videos.list` and scored.
  - Why it matters more than it did: on the ten fixture tracks the free sources gave no video link at all, and an official channel for two of seven artists (D-038). Every new track costs one or two of the day's 100 searches.
  - Not for lyrics: the API returns no lyric text, getting it would mean scraping genius.com, and Genius lyrics carry no timestamps. Synced lyrics stay with LRCLIB (M4).
- **LRCLIB's coverage of small Turkish artists** is unmeasured. Start M4's lyrics work with a quick spike on the fixture tracks.

## Later milestones: what M0, M1 and M2 already tell us

The plan for each is in `docs/BRIEF.md`. These are the findings that change how they should be built.

- **M3 (sync lock)**
  - The player's numbers are in D-012: seek ahead by the measured lag, and do not correct errors under about 100 ms.
  - After play, a seek or a skip in Spotify, the clock's anchor runs ahead by 75 to 350 ms for about half a second, because Spotify reports the new position before the audio moves (D-027). Do not correct the video in that window: wait for the third reading, or about 0.75 s after a `play`, `seek` or `track` event.
  - Spotify announces nothing for a seek. Seeks are noticed by the poll: within about 250 ms while playing and 600 ms while paused. A pause is noticed about 285 ms after it happens, because Spotify posts its notification that late.
  - At the end of a song with crossfade on, the position can stick at the duration for about 4.5 s while Spotify says "playing" (D-027). The clock carries on through it.
  - After the window has been off screen the player resumes where it stopped, about 0.5 s after the window is back (0.2 s of that is the settle wait in D-026). Re-sync when it returns.
  - `npm run live` is the harness to extend for sync measurements.
- **M4 (fallbacks)**: the strip's layout is one row under the player. Side panels for ultrawide, lyrics and the slideshow need the layout work the brief describes; nothing may overlap the player.
- **M5 (Mac polish)**: builds are ad-hoc signed, so macOS asks for the Spotify permission again after every rebuild (D-013). The "not allowed" state already exists in the strip; onboarding should explain the prompt before it appears. Sharing builds needs a Developer ID.
- **M6 (Spotify login)**: blocked on the D-017 decision.
- **M9 (other platforms)**: only macOS has a now-playing source. Elsewhere the UI stays at "Looking for Spotify…" (D-023).

## On this machine, not in git

- `.env.local` holds the YouTube API key for development (`VIBES_YOUTUBE_API_KEY`, D-029). Never printed, never committed.
- `src/main/resolver/fixtures/recordings/` holds the ten recordings (YouTube API data: 30 days at most, D-031, D-038).
- `release/` holds the packaged app (`release/mac-arm64/vibes.app`) and the spike app. Rebuild with `npm run package`.
- `~/Library/Application Support/vibes` is the app's user-data folder: the browser's caches, and since M2 the store (`vibes.sqlite3`) and, once a key is pasted in, `youtube-api-key.bin`. The store is empty so far.
- `spikes/**/results/` holds raw measurements, including the names of tracks Melih was listening to. Keep it out of git and out of any request to an outside service.
- The live check writes its trace and results to a directory under the OS temp dir (or `--out`). They contain no track names, artists or URIs: tracks appear as numbers.
