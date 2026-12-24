---
name: smoke-check
description: Run vibes against the real YouTube player to check playback, muting, the CSP, the Referer and the sync lock. Use after touching the player, the sync engine, the CSP, the Referer hook, window visibility, the view (normal, full screen, mini) or packaging.
---

`npm run check` cannot see any of this, because it never opens the app.

1. `npm run package`, then `npm run smoke -- packaged`. The smoke check does not build: it runs whatever is in `release/`. Use `packaged` rather than `dev`: dev serves the UI over `http://localhost`, and only a build uses `vibes://`, where a missing Referer means YouTube's Error 153.
2. Add `--full` after a change to full screen.

It needs the network and a desktop in view. A small window sits in the top right corner for about 75 seconds and is hidden, minimized and covered along the way, so tell Melih before starting.

Exit code 0 is a pass and 2 a failed check. 3 means it could not be judged, usually because the window was not in view: report it as not run.
