# Status and next steps

Read this first in a new session. It says where the project stands, what is waiting on Melih, and what to do next. Update it whenever work stops: at the end of a milestone, or midway if a session ends early.

Last updated: 2026-12-15, with M5 merged and Melih's list of improvements written down. Nothing on the list is started.

## Where things stand

- **M0 to M5 are done** and on `main`. Melih merged M5 (Mac polish, D-053 to D-057) on 2026-12-15. Apart from the list below, his words were "everything else is really good so far".
- **Next: the list below**, which he wants to work on from 2026-12-16. Suggested after it: M7 (match manager), then M8 (demo mode); he has not settled the order. M6 waits for the D-017 decision.
- **Not reported yet:** whether he did the checks at the screen further down, the first run of the packaged app above all.
- **What last passed, on 2026-12-15 before the merge:** `npm run check` (104 files, 2,966 tests), the packaged smoke check, `npm run live`, and `npm run live -- --plays`. `npm run live -- --lock` passed but for Spotify's reopening, which cannot be judged while his Spotify is in full screen (D-053).

## Improvements: Melih's list (2026-12-15)

In the order suggested for building them. Work on a branch of its own (D-002), with a commit per item. What YouTube allows was read in its player documentation on 2026-12-15.

### 1. Bigger nudges

- **Asked for:** larger steps in the video sync. He expects it to matter less once M7 can edit offsets.
- **Today:** `NUDGES` in `src/renderer/src/sync/sync-actions.ts` is ±0.1 s and ±1 s. An offset may be up to an hour either way, so only the buttons are missing.
- **Suggested:** add ±5 s, and let the offset itself be typed. The sync row already scrolls sideways under about 800 px, so check the narrow window.

### 2. Full screen: the song's name without a smaller video

- **Asked for:** the name and artist in a block, transparent or not, instead of making the video slightly smaller.
- **Not possible as a block on the video:** YouTube forbids overlays in front of any part of the player, see-through ones included (CLAUDE.md, guardrails).
- **Today:** a 40 px strip under the video (`.app[data-mode='full'] .now-playing` in `styles.css`). On a 16:9 display it costs the video those 40 px. On a 16:10 one it should cost nothing, because the video leaves more than that free anyway.
- **Suggested:** the video takes the whole height, and the strip appears for a few seconds when the song changes or the mouse moves, with the video giving way for it and growing back. On an ultrawide the left panel already names the song, so the strip can go there.
- **Check:** that resizing the player does not make it stutter or load again, and that Exit and the other buttons in the strip stay reachable.

### 3. Album cover instead of the video

- **Asked for:** a switch to the cover, above all together with the lyrics.
- **Today:** the cover screen exists, with the lyrics on its right half, but shows only when there is no video (`stageContent` in `src/renderer/src/player/stage-plan.ts`, `layoutFor` with `video: false`).
- **Suggested:** a "Cover" button beside "Lyrics", a menu bar item, and perhaps a hotkey. The video must stop while the cover shows, because a player nobody sees may not play. Going back to the video puts it where the song is.
- **Worth having:** while the cover is the choice for every song, a new song need not be searched for, which saves the day's 100 searches.

### 4. Options saved per song

- **Asked for:** "save per song options".
- **Today, saved per song:** the sync offset (per video), a pinned video, and the videos turned down. **For all songs at once:** the "Lyrics" button.
- **Suggested:** also save per song cover or video (item 3), lyrics shown or not, and a shift for the lyrics' times (under "Left over from M4"). A song with no choice of its own follows the general setting.
- **How:** a new table (migration 4). These are the user's data, so `salvage.ts` has to copy them out of a damaged file too. Do it together with item 3.
- **To ask Melih:** whether he means anything beyond these.

### 5. More YouTube options: captions, quality

- **Asked for:** captions off, quality, and so on.
- **What YouTube offers:**
  - Captions: no documented way to turn them off. `cc_load_policy=1` forces them on; without it the viewer's own preference decides. We do not set it.
  - Quality: nothing. The functions for it have done nothing since before 2019, and YouTube chooses by "viewing conditions". `onPlaybackQualityChange` still reports what it chose.
- **First find out** whether the captions he saw are YouTube's or part of the picture. Part of the picture cannot be removed; "Wrong video" may find another upload.
- **Suggested:** a setting that shows YouTube's own controls (`controls: 1` in `src/player-host/host.ts`, now 0), which should bring its captions button and its settings menu. To test: whether the choice lasts to the next video, and what the sync lock does when someone pauses or seeks in the player. The app must stay silent whatever is pressed there (D-009). It needs the player to be created again.
- **Also:** show the quality in the debug panel, then see whether a larger player gets a better one.

### 6. YouTube's title when a song first opens

- **Asked for:** not to see the title and the rest that also show when the mouse moves over the player.
- **What YouTube says:** the title and channel always show before playback, when paused and at the end. The parameter that hid them (`showinfo`) was removed in 2018. Covering or cropping them is forbidden, so this may not be fixable completely.
- **First measure**, with `spikes/youtube`: how long it stays, and whether it comes with every song, or only with the first one, a seek or a pause. `controls: 1` (item 5) may change it too.
- **If it always shows:** one allowed way is to start the video small beside the cover and let it grow once the title has gone. Whether that looks better is for Melih to say.

### Small things that could go with these

Claude's suggestions, described further down: hide the mouse pointer in full screen (with item 2), shift the lyrics' times (with item 4), a first guess for videos with an intro, and the Genius spike.

## Waiting on Melih

1. **The M4 look and words:** the size and weight of the lyrics, how dark the backdrop is and how fast it drifts (`styles.css`), and the buttons' words "Lyrics", "Mini", "Full screen", "On top", "Back", "Exit" (`src/renderer/src/layout/ViewButtons.tsx`).
2. **The list of channels trusted for live and studio clips** (`SESSION_CHANNELS` in `src/main/resolver/core/vocabulary.ts`): he may know more, Turkish ones above all.
3. **The M3 wording and look** (D-044): everything in `src/renderer/src/sync/sync-text.ts`, and the row itself. Under about 800 px of width it scrolls sideways.
4. **Choices in the M2 window** that were kept neutral and are his (D-037): the controls row and its labels, every message in `src/renderer/src/match/match-text.ts`, and the debug panel's new fields. The M1 choices (D-025) are still open too.
5. **The M1 checks that need him at the screen** (below). Still open.
6. **More fixture kinds, if he wants them.** The ten have no live version, no visualizer-only track, no English video with a long intro, and no song whose best clip is a live one. `npm run fixtures:capture` adds the track Spotify is playing; `npm run fixtures:record` then records it (two or three searches).
7. **Policy:** the two risks in D-017 and the scoring question in D-031. None blocks a personal build; M6 and open-sourcing need them decided.

## The fixtures

Ten tracks in `src/main/resolver/fixtures/tracks.json`, each with the answer Melih confirmed (`expect`). `npm run fixtures:report` replays them offline and prints every pick with its reasons; `--all` adds every candidate that was scored. The recordings behind it are on this machine only and expire on 2027-01-13 (YouTube's 30-day rule); `npm run fixtures:record` makes them again for at most 28 searches. Without recordings the replay tests are skipped, not failed.

## Checks that need Melih at the screen

Use the debug panel: "on screen" says whether the player may play, "spotify" says what the app thinks Spotify is doing, "event" is the last thing the clock noticed.

1. **The first run of the packaged app, and macOS's permission prompt** (D-055, D-056). Run `npm run package`, then open `release/mac-arm64/vibes.app` from Finder with Spotify open.
   - The setup shows, and macOS asks nothing until Continue. Then it asks whether vibes may control Spotify. Allow: "Connected to Spotify" within a second or two.
   - Paste the YouTube key in the next step, or later in Settings.
   - To see the refusal: quit vibes, run `tccutil reset AppleEvents io.github.meliherduran.vibes`, open vibes again and choose Don't Allow. The strip should say "vibes is not allowed to read Spotify" and where to fix it. After turning it on in System Settings > Privacy & Security > Automation, the track should appear within about 5 s without restarting vibes.
   - Run `npm run package` again and open the app: macOS should **not** ask again, and the YouTube key should still be there (D-055).
   - **The menu bar and the hotkeys:** the icon's menu names the song and its video. Press each hotkey with another app in front. Close the window and bring it back from the menu, the Dock and ⌃⌥⌘V: the video goes on where the song is.
   - **Open at login:** turn it on in Settings, log out and in: vibes is in the menu bar, without a window.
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

Start the improvements on a new branch from `main`; merge it and delete the branch when Melih approves (D-039).

```sh
npm install      # only if node_modules is missing
npm run check    # should pass before anything is changed
```

- After touching anything under `src/main/now-playing/`, run `npm run live`; it operates his Spotify, so ask first in each session (D-020).
- After touching the sync engine: the smoke check, and `npm run live -- --lock` with the same permission (D-046).
- After touching the player, the CSP, window visibility or packaging: `npm run package`, then `npm run smoke -- packaged`. The smoke check does not build (D-038).
- After touching the scorer: `npm run fixtures:report` shows what changed for the ten tracks, offline.
- The schema changes only by adding a migration (D-038).

## Left over from M4, none of it blocking

- **No real song has shown a loose clip yet.** None of the ten fixtures has one; the behaviour is tested against the simulated player only (D-049).
- **Full screen on a second display** is tested with a simulated window only: one display was connected.
- **The mini player does not float over another app's full-screen window** (D-051), and Melih's Spotify is in full screen. The window setting that allows it takes the Dock icon away while it is on, and he chose to keep the Dock icon (D-054).
- **Lyrics can be a second or so off** where LRCLIB's versions disagree about the times (D-048). There is no way yet to pick another version or shift them.
- **Full screen does not hide the mouse pointer.**

## Left over from M3, none of it blocking

- **A first guess for music videos with an intro.** Melih noticed it with real songs and put it off (2026-12-15); until then "Song starts now" sets it by hand. The brief asks for intro-length heuristics tested against the fixtures. It needs offsets measured by ear first (D-042): Melih sets them in the app for the ten fixture tracks, they go into `tracks.json`, and a report compares guesses with them. Not built.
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

## Later milestones: what M0 to M5 already tell us

The plan for each is in `docs/BRIEF.md`. These are the findings that change how they should be built.

- **M6 (Spotify login)**: blocked on the D-017 decision.
- **M7 (match manager)**: comes after the improvements. Pins, rejections and offsets are already stored per song; the store has no way yet to list every song.
- **M9 (other platforms)**: only macOS has a now-playing source. Elsewhere the UI stays at "Looking for Spotify…" (D-023).

## On this machine, not in git

- `.env.local` holds the YouTube API key for development (`VIBES_YOUTUBE_API_KEY`, D-029). Never printed, never committed.
- `src/main/resolver/fixtures/recordings/` holds the ten recordings (YouTube API data: 30 days at most, D-031, D-038).
- `release/` holds the packaged app (`release/mac-arm64/vibes.app`) and the spike app. Rebuild with `npm run package`.
- `~/Library/Application Support/vibes` is the app's user-data folder: the browser's caches, and since M2 the store (`vibes.sqlite3`) and, once a key is pasted in, `youtube-api-key.bin`.
- `spikes/**/results/` holds raw measurements, including the names of tracks Melih was listening to. Keep it out of git and out of any request to an outside service.
- The live check writes its trace and results to a directory under the OS temp dir (or `--out`). They contain no track names, artists or URIs: tracks appear as numbers.
