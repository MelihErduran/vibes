# Status and next steps

Read this first in a new session. It says where the project stands, what is waiting on Melih, and what to do next. Update it whenever work stops: at the end of a milestone, or midway if a session ends early.

Last updated: 2026-12-13, at the end of M0.

## Where things stand

- **M0 (spike + scaffold) is done** and merged into `main`. `npm run check` passes (typecheck, lint, 60 tests). The app plays one fixed test video, muted, in dev and as a packaged `.app`. It does not read Spotify yet.
- **M1 has not been started.** Start it only when Melih says so: the brief asks to stop after each milestone and wait for his go-ahead.
- What M0 found, and every decision so far, is in `docs/DECISIONS.md`. The entries M1 depends on are D-011 (reading Spotify), D-012 (sync numbers) and D-015 (when the player counts as on screen).

## Waiting on Melih

Ask these at the start of the next session. None has been answered yet.

1. **Operating Spotify during tests.** M0 only ever read from Spotify. M1 has to be tested against pause, seek, skip, quit and relaunch. May Claude do those to his Spotify (it interrupts his music), or will he do them by hand while Claude watches the output?
2. **Bundle ID and app name.** `dev.placeholder.klip` is a placeholder, and it is sent to YouTube with every embed (D-004). It is set in `src/shared/app-identity.ts` and `electron-builder.yml`; a test keeps the two equal.
3. **The two policy risks in D-017.** YouTube's rule against "alternate audio tracks", and Spotify's rule against syncing recordings with video. Neither blocks a personal build, but M6 should not be built as planned without a decision, and both matter before open-sourcing.

## Starting a session

```sh
git switch main && git switch -c m1-now-playing   # one branch per milestone (D-002)
npm install      # only if node_modules is missing
npm run check    # should pass before anything is changed
```

Then read the M1 line and the "Now playing" section of `docs/BRIEF.md`, and D-011, D-012 and D-015.

## Next: M1, the now-playing engine and a basic window

From the brief: "track info, album art, song clock, play/pause/seek/skip, debug panel (song time, video time, drift, offset, match reasons) outside the player". Read "play/pause/seek/skip" as things Klip detects in Spotify and reflects, not as buttons that control Spotify: nothing else in the brief has Klip sending commands to Spotify. Confirm with Melih if a design choice depends on it.

Work, roughly in order:

1. **`NowPlayingSource` interface** and its types, with nothing macOS-specific in them, so Windows and Linux adapters can be added later.
2. **macOS adapter**: one long-lived JXA helper that prints a JSON line per poll. Port it from `spikes/nowplaying/stream.jxa.js`, which already finds Spotify by pid (so it cannot launch it) and exits when its parent dies. Still to add:
   - Read id, position, id, and drop the sample when the two ids differ (the track-boundary race in D-011).
   - Convert `duration` from milliseconds. Skip `spotify:ad:` and `spotify:episode:`; flag `spotify:local:`.
   - Poll about 4 times a second while playing, slower when paused or when Spotify is not running.
   - Restart the helper if it dies. Report "not authorized" (error -1743) as a state of its own, because macOS asks for permission on the first Apple event and the answer may be no.
   - Decide how the script ships: `osascript` cannot read a file inside the asar, so either unpack it or pass the script text on the command line or stdin.
3. **`SongClock`**: pure, no I/O, no `Date.now()`. Samples go in; the interpolated position and events come out (track change, play, pause, seek, Spotify gone). From M0: keep re-anchoring, because the first samples of a track are 25 to 73 ms off. A jump of more than about 1 s from the prediction is a seek, except at a track change. Fall back to interpolation if the position ever goes stale. This is code people will read, so test it thoroughly, with synthetic traces.
4. **Spotify's change notification**: try `systemPreferences.subscribeNotification('com.spotify.client.PlaybackStateChanged', ...)` and use it to trigger an immediate poll, never as the source of truth. Find out whether it fires on pause and seek.
5. **IPC and UI**: a typed channel for the now-playing state (send clock anchors, not a stream of positions). Then track info, album art, the song clock and the play state in the window, and the debug panel outside the player. Album art needs `https://i.scdn.co` in the UI's `img-src`, with an entry in DECISIONS.
6. **Close the on-screen gap in D-015**: a window that is shown while it is not actually on screen still plays. The proposed fix is in D-015. It has to be tried with the real window and Melih at the screen: normal desktop, a full-screen app in front, another Space, locked screen, display asleep.
7. **Test against the real thing**, using the answer to question 1: quit and relaunch, pause, seek, skip, a podcast episode, a local file, sleep and wake. Check the first Apple event from a packaged build, where macOS shows the "control Spotify" prompt. Ads will not come up on a Premium account, so that path gets unit tests only.

There is no resolver until M2, so there is no real video for a song yet. Keep a dev-only way to load a video id, so that video time and drift in the debug panel are real numbers.

M1 is done when `npm run check` and `npm run smoke -- packaged` pass, DECISIONS and this file are updated, and the work is committed on the branch. Then stop and show Melih.

## Later milestones: what M0 already tells us

The plan for each is in `docs/BRIEF.md`. These are the M0 findings that change how they should be built.

- **M2 (resolver + cache)**
  - Ask Melih for about 10 fixture tracks before starting. The brief lists the kinds.
  - Check `status.embeddable` and the age rating in `videos.list` before picking a video. At run time, player errors 101 and 150 mean "try the next candidate" (D-019).
  - With crossfade on, Spotify reports a duration shorter than the catalogue's by the crossfade time (D-011). Duration matching needs that tolerance.
  - better-sqlite3 13 needs no native build (D-016). Check that its `.node` file is unpacked from the asar in a packaged build.
  - Nothing has been tried against the free sources yet (TheAudioDB, MusicBrainz, Wikidata), so their coverage of Turkish hip hop is unknown.
- **M3 (sync lock)**: the numbers are in D-012. Seek ahead by the measured lag, and do not correct errors under about 100 ms. After the window has been off screen the player resumes where it stopped, so re-sync when it returns.
- **M5 (Mac polish)**: builds are ad-hoc signed, so macOS asks for the Spotify permission again after every rebuild (D-013). Sharing builds needs a Developer ID.
- **M6 (Spotify login)**: blocked on question 3 above.

## On this machine, not in git

- `release/` holds the packaged app (`release/mac-arm64/Klip.app`) and the spike app. Rebuild with `npm run package`.
- `spikes/**/results/` holds raw measurements, including the names of tracks Melih was listening to. Keep it out of git and out of any request to an outside service.
