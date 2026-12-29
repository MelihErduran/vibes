# vibes: music videos for whatever Spotify is playing

This is the brief Melih gave Claude Code at the start of the project, so "you" is Claude Code and "me" is Melih. A few personal lines were reworded when the repository was made public. The technical content is as it was, and where the app went another way, `docs/DECISIONS.md` says so.

You're building a macOS desktop app in this repo. Before writing code, save this brief as `docs/BRIEF.md` and write a short `CLAUDE.md` (commands, architecture rules, the compliance guardrails below) so future sessions keep context. Log notable decisions in `docs/DECISIONS.md`.

## The product
When a song plays in the Spotify desktop app on the Mac, vibes shows that song's official YouTube music video in its own window, muted and time-locked to the song. Audio always stays in Spotify. No music video? vibes falls back to other official clips, then an artist photo + album art slideshow, with synced lyrics whenever available.

## Decisions already made
- macOS (Apple Silicon) first. Electron + TypeScript + React (e.g., electron-vite). Keep platform code behind interfaces so Windows/Linux can come later.
- Now-playing source: the Spotify desktop app via AppleScript/JXA (`osascript`). No Spotify Web API in v1.
- One separate window: normal, fullscreen on any display, or a small mini player. It should work well on external monitors, up to a 32:9 ultrawide.
- A personal tool first, open source later: local-first, no backend server, bring-your-own API keys, no secrets in git.
- Sync: lock the video to the song with a per-song offset I can nudge; remember it.
- Visual priority: official music video → other official clips (visualizer, lyric video, live or studio session) → slideshow (artist photos + album art) → album art alone. Synced lyrics alongside whenever they exist.
- Turkish music, hip hop above all, is a main case for the matching. The design is dark and moody.

## Architecture
- Main process: `NowPlayingSource` interface (macOS AppleScript adapter now; Windows SMTC, Linux MPRIS, Spotify Web API later) → `SongClock` (interpolated position + play/pause/seek/track events) → `Resolver` (pure scoring core + I/O adapters) → `Store` (SQLite via better-sqlite3 in userData).
- Preload: typed IPC bridge. contextIsolation on, nodeIntegration off, strict CSP allowlisting only the hosts we use.
- Renderer: player stage, ambient backdrop, slideshow, lyrics, layouts (normal/fullscreen/mini), settings, dev debug panel.

## Now playing (AppleScript)
- One JXA call per poll returning JSON: track URI, name, artist, album, duration, player position, player state, artwork URL.
- Check that Spotify is running before any `tell` (JXA `Application('Spotify').running()`), or polling will launch Spotify.
- Verify known quirks early: position has been reported stale or in milliseconds, artwork URL can be missing, crossfade skews position. Add unit sanity checks and stale-position detection (fall back to interpolation).
- Poll about 4x/sec while playing, slower when paused or closed. A jump of more than ~1 s from the prediction is a seek.
- Skip `spotify:ad:` and `spotify:episode:`; match `spotify:local:` tracks by title and artist.
- Packaged builds need `NSAppleEventsUsageDescription` (plus the apple-events entitlement if hardened runtime is on). Onboarding explains the macOS "control Spotify" prompt.
- Optional later: a tiny Swift helper listening for Spotify's playback-changed distributed notification for instant events (verify the name).

## Resolver: finding the right video
1. Cache first (SQLite): trackId → ranked candidates, chosen video, type, offset, confidence, pinned, validatedAt.
2. Free sources before quota: TheAudioDB's music-video field and MusicBrainz URL relationships (respect MusicBrainz's 1 req/s and User-Agent rules). Also look up the artist's official YouTube channel (MusicBrainz or Wikidata P2397) and use it as a strong signal.
3. YouTube Data API v3: `search.list` (type=video, videoEmbeddable=true), then one `videos.list` call (1 unit, up to 50 ids) for duration, embeddability, region restrictions, channel, and views.
   - Default quota is only 100 `search.list` calls/day in their own bucket, plus 10,000 units/day for everything else, reset at midnight Pacific. Add a quota guard: when searches run out, show fallback visuals and queue the track for tomorrow. Exactly one Google Cloud project, no quota sharding.
4. Scoring is a pure, deterministic function that returns its reasons (shown in the debug panel):
   - Classify: music video, visualizer, lyric video, live, session/studio, behind the scenes, art track, other.
   - Boost: official artist/label/VEVO channel; title contains song + artist; "Official Video", "Official Music Video", Turkish "Klip", "Resmi Video", "Resmi Klip".
   - Reject: covers, reactions, karaoke, slowed/reverb/sped up/8D/nightcore, fan edits, hour-long loops, instrumentals, remixes (unless the Spotify title is one), and "- Topic" auto-generated art tracks (a static image is no better than our own album art).
   - Duration: music videos may run long (intro/outro); visualizers and lyric videos should be within a few seconds of the track.
   - Turkish-aware matching: search with the original title, but compare normalized strings (NFD, strip combining marks, map ı to i). Watch the JS bug where `'İ'.toLowerCase()` leaves a combining dot. Strip "feat.", "(with ...)", "prod.", "- Remastered" for matching while keeping live/remix flags.
   - Turkish clip keywords: canlı (live), sözleri (lyrics), akustik, stüdyo, kamera arkası (behind the scenes). I'll add more.
5. Keep the top ~5 candidates so "wrong video" steps to the next one, and let me paste a YouTube link to pin a match.
6. YouTube's policies generally cap stored API data at 30 days: re-validate older entries with a cheap `videos.list`. Never download or store video or audio.

## Sync engine
- `videoTime = songPosition + offset - outputLatency`, where offset = seconds into the video where the song's 0:00 lands.
- Lyric videos and visualizers start near offset 0. For music videos, test intro-length heuristics against the fixtures for a first guess, and show an "unconfirmed sync" badge until I confirm it once.
- Drift loop (~1 Hz): seek when |drift| > ~0.25 s, with hysteresis so it never stutters. Don't count on fine-grained `setPlaybackRate` (check `getAvailablePlaybackRates`).
- Mirror pause, play, and seek immediately. On track change use `loadVideoById(id, startSeconds)` and re-sync once playback actually starts (buffering, possible pre-roll ads). Keep the backdrop up until the real video is playing.
- Controls: nudge ±0.1 s and ±1 s, plus "song starts now" (sets offset from the current frame). Persist per (track, video).
- Global output-latency setting for Bluetooth/AirPods.
- Live, session, and behind-the-scenes clips play loosely (unlocked, looping if short).
- If a video ends before the song, fade to the slideshow for the rest.

## Fallback visuals
- Slideshow: album art (AppleScript artwork URL or Deezer `cover_xl`), artist photos (Deezer `picture_xl`, no key; optional TheAudioDB and fanart.tv keys; Wikimedia Commons with attribution), and covers from the artist's other albums for variety. Slow Ken Burns pans, dark palette tinted from the album art.
- Lyrics: LRCLIB `/api/get` (track, artist, album, duration; no key; send a descriptive User-Agent). Parse LRC and highlight the current line from the same song clock. Plain lyrics if unsynced, hidden for instrumentals.
- Final fallback: crisp album art over a blurred copy of itself, with lyrics.

## YouTube player rules (these shape the UI)
- Official IFrame Player API only, always muted, documented parameters only. No yt-dlp, scrapers, Invidious/Piped, or other unofficial sources.
- Nothing may overlay or obscure the player: no lyrics on top, no cropping the iframe to fill the screen. Letterbox it and put the backdrop, lyrics, and track info outside the player rectangle (on ultrawide that means side panels). (Two exceptions since, in full screen only: D-074 and D-075 in `DECISIONS.md`.)
- Player viewport at least 200x200, so a 16:9 mini player is at least 356x200 (YouTube recommends 480x270).
- Embeds must send an HTTP Referer identifying the client. Pages loaded from `file://` don't, and YouTube then shows Error 153. Serve the renderer from `http://127.0.0.1:<port>`, or set the Referer for YouTube requests via `session.webRequest` to an app-ID URL as YouTube's Required Minimum Functionality describes. Verify in a packaged build, not only in dev.
- One playing player at a time. Pause when the window is hidden or minimized (no background playback). Cueing the next video without playing is fine.

## Window modes
- Normal resizable window; fullscreen on a chosen display (remembered); mini player (borderless, optional always-on-top, draggable, remembers position).
- Layout scales from 16:9 to 32:9 without cropping the player. (One exception since: D-075.)

## v1 milestones (stop after each one, show me, wait for my go-ahead)
- M0 Spike + scaffold. Prove: (a) AppleScript reads reliable state without launching Spotify, (b) a muted YouTube embed plays in Electron in both dev and a packaged build, (c) seek accuracy and latency. Report findings and risks before M1.
- M1 Now-playing engine + basic window: track info, album art, song clock, play/pause/seek/skip, debug panel (song time, video time, drift, offset, match reasons) outside the player.
- M2 Resolver + cache: free sources, YouTube search, scoring, SQLite, quota guard, "wrong video" and paste-to-pin. Vitest fixtures: ask me for ~10 tracks (Turkish music videos, an English video with a long intro, a visualizer-only track, a deep cut with no video, a live version, a remix, a "feat." track, titles with ğ/ş/ı/İ).
- M3 Sync lock: offset model, drift correction, nudges, "song starts now", latency setting, persistence.
- M4 Fallbacks: clip classification (locked vs loose), slideshow, LRCLIB lyrics, album-art mode, all three layouts.
- M5 Mac polish: menu bar icon (now playing, match status, show/hide, mini/fullscreen, wrong video, nudge, settings, quit), configurable global hotkeys, onboarding (Automation prompt, YouTube key stored with Electron `safeStorage`), electron-builder packaging.

## Later milestones (design for them, don't build yet)
- M6 Optional Spotify login via the Web API's Personal tier (Premium owner, small user cap, personal non-commercial use): Authorization Code with PKCE, loopback redirect `http://127.0.0.1:<port>/callback` (`localhost` is rejected), refresh tokens that expire after 6 months (on `invalid_grant`, send me through login again; don't retry). Use it for queue prefetch (resolve and cue the next song) and playlist pre-scans within the YouTube quota.
- M7 Match manager: library view of matches; swap, pin, paste links, edit offsets.
- M8 Demo mode: sample tracks, no Spotify needed, for trying the app out and for the README GIF.
- M9 Open source: Windows and Linux adapters, CI, README (setup, how it works, limitations, "not affiliated with Spotify or YouTube"), license (ask me).

## v1 acceptance targets
- Correct top pick on at least 9 of 10 fixture tracks; misses fall back gracefully.
- Steady-state drift under ~150 ms on locked videos (per the debug panel).
- Video on screen within ~1.5 s of a track change when cached.
- Survives Spotify quitting/relaunching, sleep/wake, and network drops.

## How to work
- Typecheck, lint, and test before calling a milestone done; commit at the end of each one.
- Ask before adding heavy dependencies or changing the architecture. Ask me about naming, license, and visual taste; make the other calls yourself and log them.
- Keep the scoring core and song clock pure and well tested. That's the code people will read first.
- Prior art: Vidify (archived, Python, LGPL) did a version of this. Skim it for ideas, don't copy its code, and don't copy any approach that downloads YouTube audio.
- APIs change. If anything in this brief turns out wrong, tell me and adapt.
