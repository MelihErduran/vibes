---
name: record-fixtures
description: Add songs to the resolver's fixtures, or record again what the real services answer for them. Use when the fixtures need new tracks or fresher recordings.
---

To only replay what is recorded, run `npm run fixtures:report` instead. It is offline and free.

1. New songs: Melih plays them in Spotify while `npm run fixtures:capture` runs, then presses Return. The script only reads Spotify.
2. `npm run fixtures:record -- --dry-run` shows what would be recorded and what it costs. The day has 100 YouTube searches, shared with the app, and a full recording takes up to 28. Show Melih the plan before spending them.
3. `npm run fixtures:record`. It reads the key from `.env.local` by itself, so leave that file closed.
4. `npm run fixtures:report -- --all`, to see how the scorer ranks every candidate.

The recordings in `src/main/resolver/fixtures/recordings/` are YouTube API data. They stay out of git and are deleted after 30 days (D-031).
