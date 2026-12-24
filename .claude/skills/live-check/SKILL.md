---
name: live-check
description: Run vibes against the real Spotify app and judge the now-playing readings or the sync lock. It operates Melih's own Spotify.
disable-model-invocation: true
argument-hint: '[--lock | --plays]'
---

Melih typing `/live-check` is the permission to use his Spotify, for this one run (D-020). It lasts about five minutes. The script mutes Spotify, plays, pauses, seeks, skips, quits and reopens it, then puts the track, position, play state and volume back (D-027).

Which run:

- `npm run live`: after a change under `src/main/now-playing/`.
- `npm run live -- --lock`: after a change to the sync engine or its numbers. It also judges the sync lock (D-046).
- `npm run live -- --plays`: before and after a change to the first seconds of play. It measures and judges nothing.

Before starting, ask Melih to confirm that Spotify is open and paused on a track, that the vibes window can stay in view on this Space with no app in full screen, and that nobody needs Spotify meanwhile.

While it runs, edit nothing under `src/`: it runs the dev build, which reloads.

Afterwards:

- Exit code 0 is a pass, 2 a failed expectation, and 3 a run that could not be judged. A 3 proves nothing either way, so say that instead of calling it a pass.
- If the script died, put Spotify back with `npm run live -- --restore --out <dir>`, using the output folder it printed.
- Never put a track's name, artist or artwork in the answer, a file or a commit. What Melih listens to is private.
- Update "What last passed" in `docs/NEXT.md`.
