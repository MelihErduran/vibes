# Status and next steps

Read this first in a new session. It says where the project stands, what is waiting on Melih, and what to do next. Update it whenever work stops: at the end of a milestone, or midway if a session ends early.

Last updated: 2026-12-13, at the end of M1.

## Where things stand

- **M0 (spike + scaffold) is done** and merged into `main`.
- **M1 (now-playing engine + basic window) is built and committed on the branch `m1-now-playing`.** It is not merged: `main` takes a milestone only after Melih's go-ahead (D-002).
  - The app reads the Spotify desktop app and shows the track, album art, a song clock and the play state in a strip under the player. It follows play, pause, seek, skip, and Spotify quitting and reopening. The debug panel shows song time, video time, drift, offset and the last clock event.
  - The video is still picked by hand (a text box in the debug panel, starting at a test video) and is not synced to the song. Those are M2 and M3.
  - `npm run check`, `npm run smoke -- packaged` and `npm run live` (new: the app against the real Spotify) all pass. The numbers are in D-027.
  - Some M1 checks need Melih at the screen. They are listed below; nothing measured so far suggests they will fail.
- After M1 was committed, the app was renamed from the working title Klip to vibes, with the bundle ID `io.github.meliherduran.vibes` (2026-12-13, D-028).
  - After the rename `npm run check` and the smoke check (packaged and dev) pass. `npm run live` has not been run since: Spotify was in use, and the rename changed only comments under `src/main/now-playing/`. Run it once before building on the reader.
- **M2 has not been started.** Start it only when Melih says so.
- M1's decisions are D-020 to D-027 in `docs/DECISIONS.md`. D-027 has what the live check measured.

## Waiting on Melih

1. **Look at M1 and say go, or say what to change.** `npm run dev` with Spotify open.
2. **Four checks that need him at the screen** (next section).
3. **Visual choices in the M1 window.** They were made neutral on purpose and are his to change (D-025):
   - album art at 48 px with 3 px corners, and a dark gradient square when there is none
   - the progress line: 2 px along the top edge of the strip, the full window width
   - the play state as a word ("PLAYING" / "PAUSED"), not an icon, so nothing looks clickable; the clock dims while paused
   - an amber colour for the "not allowed to read Spotify" title, and a brighter text colour for track names
   - the strip is not centred under the player on wide windows; there is one layout, with no side column on ultrawide yet
   - the wording of the empty states (`src/renderer/src/now-playing/empty-state.ts`)
4. **About 10 fixture tracks for M2.** The brief lists the kinds.
5. **The two policy risks in D-017.** Not discussed yet. Neither blocks a personal build, but M6 should not be built as planned without a decision, and both matter before open-sourcing.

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

After Melih's go-ahead for M1:

```sh
git switch main && git merge --ff-only m1-now-playing   # D-002
git switch -c m2-resolver
npm install      # only if node_modules is missing
npm run check    # should pass before anything is changed
```

Then read the M2 line and the "Resolver" section of `docs/BRIEF.md`, and D-016, D-019, D-021 and D-027.

If he asks for changes to M1 instead, stay on `m1-now-playing`. After touching anything under `src/main/now-playing/`, run `npm run live`; it operates his Spotify, so ask first in each session (D-020).

## Next: M2, the resolver and its cache

From the brief: "free sources, YouTube search, scoring, SQLite, quota guard, 'wrong video' and paste-to-pin", with Vitest fixtures from about 10 of Melih's tracks.

Where it connects to M1:

- The clock's `track` event (`src/main/now-playing/song-clock.ts`) is where resolving starts. It carries the `TrackInfo`. `track: null` means there is nothing to resolve (an ad, an episode, something unsupported, no track): show the fallback. `kind: 'local'` has no catalogue id and is matched by title and artist.
- The debug panel's "match" field is a placeholder for the scoring reasons, and the hand-picked video box goes away. `videoIdFromInput` (`src/renderer/src/player/video-link.ts`) already parses pasted YouTube links, for paste-to-pin.
- Every new host needs a CSP entry and a DECISIONS entry, as D-024 did for album art. API calls belong in the main process; the UI's `connect-src` stays `'none'`.

What M0 found that still applies:

- Ask Melih for the fixture tracks before starting.
- Check `status.embeddable` and the age rating in `videos.list` before picking a video. At run time, player errors 101 and 150 mean "try the next candidate" (D-019).
- With crossfade on, Spotify reports a duration shorter than the catalogue's by the crossfade time (D-011). Duration matching needs that tolerance.
- better-sqlite3 13 needs no native build (D-016). Check that its `.node` file is unpacked from the asar in a packaged build. `npm run package` currently logs "no node modules returned", which is expected while there are no runtime dependencies and has to change when better-sqlite3 arrives.
- Nothing has been tried against the free sources yet (TheAudioDB, MusicBrainz, Wikidata), so their coverage of Turkish hip hop is unknown.

## Later milestones: what M0 and M1 already tell us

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

- `release/` holds the packaged app (`release/mac-arm64/vibes.app`) and the spike app. Rebuild with `npm run package`.
- `~/Library/Application Support/vibes` is the app's user-data folder. `~/Library/Application Support/Klip` is left over from the working title: it holds only the browser's caches and cookies, and can be deleted.
- `spikes/**/results/` holds raw measurements, including the names of tracks Melih was listening to. Keep it out of git and out of any request to an outside service.
- The live check writes its trace and results to a directory under the OS temp dir (or `--out`). They contain no track names, artists or URIs: tracks appear as numbers.
