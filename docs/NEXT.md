# Status and roadmap

Where vibes stands, what is planned, what is still open, and which checks need a person at the screen. Read it at the start of a session and update it whenever work stops: at the end of a milestone, or midway if a session ends early. The milestones come from `docs/BRIEF.md`; "D-0xx" is an entry in `docs/DECISIONS.md`.

Last updated: 2026-12-30.

## Status

| Milestone                                                   | State                                            |
| ----------------------------------------------------------- | ------------------------------------------------ |
| M0 to M3: spikes, now playing, resolver, sync lock          | done                                             |
| M4: lyrics, album art, live and studio clips, layouts       | done, without the artist photo slideshow (D-047) |
| M5: menu bar, hotkeys, settings, first-run setup, packaging | done                                             |
| A round of improvements after first use (D-058 to D-064)    | done                                             |
| M7: match manager, the Library window (D-066)               | done                                             |
| Onboarding: terms, About, the key guide (D-068, D-069)      | done, its words still drafts                     |
| M8: demo mode (D-070)                                       | done                                             |
| The main window's new look, soft glass (D-077)              | built, Melih has not tried it yet                |
| Other windows, logo, themes, animations (D-078 to D-080)    | merged, manual checks 8 and 9 are still open     |
| A video that YouTube leaves without an answer (D-081)       | a pull request, for Melih to merge               |
| M6: Spotify login                                           | blocked on a policy decision (D-017)             |
| M9: other platforms                                         | the source is public (D-065), the rest is open   |

**What last passed, on 2026-12-30, with a load sent again that YouTube never answers (D-081):** `npm run check`, and `npm run smoke -- packaged` on a fresh build, twice in a row. Neither met such a load by itself: that was provoked in smoke runs of their own, and with the real player in demo mode. A smoke step in which the player waits for YouTube is now inconclusive wherever it is, except at the first play, where it fails the run, and a run whose last load is never answered fails as well (D-081). On 2026-12-28, with the main window's new look (D-077), also `npm run smoke -- preview --full` on a 1920x1080 display; nothing about full screen has changed since but its colours, and how the check judges a video that waits for YouTube there, which has not been run. In full screen the player's rectangle is the same with the strip shown and gone, and the video plays on while it makes room for a strip that stays and while it fills a 16:10 page (D-074, D-075). The player does not take the mouse there, and does in the normal window. The smoke check plays its own song, not the demo. Three small nudges go by speed, with no seek. Somebody who uses the Mac during `--full` can make macOS leave the full-screen Space; the check then says that it could not judge.

**Not passed since D-064 changed the sync engine:** `npm run live -- --lock` and `npm run live -- --plays`. The first was tried on 2026-12-16 and proved nothing: something other than the test paused Spotify 4 to 5 s after each of its three plays. The app sends Spotify nothing (D-020). The cause was not looked into, by Melih's decision, and the second was not run. If the sync ever seems off with the real Spotify, start with these two.

## Roadmap

### Next

- **A release people can install** (D-067, `docs/RELEASE.md`): signed and notarized, installed with Homebrew, everyone with their own key. Its first three steps are done (D-068, D-069, D-070, D-072): the terms accepted in the setup, YouTube named as the source, an About window, version 0.1.0, a changelog, a security contact, a bug-report form, a guided key step with a check at once, and the demo as a new user's first screen. With Melih: the application for YouTube's compliance audit, the only way found to ask it the policy questions (D-073), and the Apple Developer Program. Before the first release: the two live checks that have not passed since D-064 (above), and another look at the strip over the player (D-074) and the setting that crops it (D-075), which also comes before the application.

### Later

- **M6, Spotify login** through the Web API, to find the next song's video ahead of time, which AppleScript cannot do because it does not say what is queued. Not to be built as planned without a decision on D-017.
- **M9, other platforms:** only macOS has a now-playing source. Elsewhere the UI stays at "Looking for Spotify…" (D-023). Sharing builds on macOS is planned in `docs/RELEASE.md` (D-067).

### Ideas, not planned yet

- **A first guess for music videos with an intro.** Until then "Song starts now" sets it by hand. The brief asks for intro-length heuristics tested against the fixtures, and that needs offsets measured by ear first (D-042): they are set in the app for the ten fixture tracks, go into `tracks.json`, and a report compares guesses with them.
- **Genius as a fourth free source for the video link.** Its song endpoint returns a `media` list whose entries name a provider (YouTube among them) and a URL, and it is strongest where MusicBrainz and TheAudioDB were weakest in D-032: hip hop and small artists. A spike should answer, before any code in the app:
  - coverage and link quality on the D-032 probe set and on the ten fixture tracks: how often is there a YouTube link, and is it the official video;
  - the current API terms and rate limits (not read yet), and what attribution they ask for;
  - the cost: an access token (bring-your-own, like the YouTube key, and optional), and two requests per track (a search for the song id, then the song, because `media` is only on the song endpoint).
  - If it earns its place it is one more adapter behind `FreeSources` (`src/main/resolver/sources/`), a new host in the allowlist and a DECISIONS entry. Its link is a candidate like any other: checked with `videos.list` and scored.
  - Why it matters: on the ten fixture tracks the free sources gave no video link at all, and an official channel for two of seven artists (D-038). Every new track costs one or two of the day's 100 searches.
  - Not for lyrics: the API returns no lyric text, getting it would mean scraping genius.com, and Genius lyrics carry no timestamps. Synced lyrics stay with LRCLIB.
- **Clips of the artist as a background:** when a song has no video and no live or studio clip of its own, show something of the artist's (a studio session, a clip of another song) before falling back to the album art (D-047). The artist's uploads can be listed with `playlistItems.list`, which costs a unit and not a search; that needs the artist's channel id, which the free sources gave for two of seven fixture artists, and which a found video's facts also carry. An artist's "Official Audio" upload is not that fallback (D-039).
- **The slideshow** of artist photos and other covers, left out of M4 on purpose (D-047).
- **More options per song** than the three there are (D-061).
- **A softer start:** YouTube shows its title for about 4 s after every load, play and seek, whatever the app does (D-062). Since D-064 small corrections no longer bring it back. One allowed way to soften the first 4 s is left: the video starts small beside the cover and grows once the title has gone.
- **MusicBrainz's per-artist video search**, which the D-032 probe used and the adapter does not (D-035). It would find more video links for artists MusicBrainz knows.

## Open questions

**Policy.** None of these blocks a build for one's own use.

1. A muted YouTube video kept in time with another audio source, and what Spotify's policy says about M6 (D-017).
2. Scoring and classifying YouTube's videos (D-031). Both this and the first question are for YouTube to answer, and so is the fourth.
3. The duties in D-031, point 3, are met (D-068). Its privacy policy (`PRIVACY.md`) was written from the code, not by a lawyer.
4. Every user's own key in a project of their own, where the policies ask for one project for each app (D-073).
5. The strip over the foot of the player in full screen, where the player does not take the mouse either (D-074), and the setting that fills a 16:10 display by cropping the player (D-075). YouTube's terms forbid all three. To be looked at again before the audit application or a public release.

**Look and wording,** kept neutral until Melih settles them:

- "Cover", the settings' sections, the lyrics' field in the drawer, and how long the strip stays in full screen (`STRIP_MS` in `src/renderer/src/layout/strip-presence.ts`).
- "Fill the display with the video in full screen" and the two lines under it, in the settings' General section (D-075, `src/renderer/src/settings/Settings.tsx`).
- The themes (D-079): their names "Album art", "Graphite", "Blue", "Green", "Amber", "Rose" and "Your own", "Your own colour" and the two lines under it (`THEME_LABELS` and `THEME_TEXT` in `src/renderer/src/settings/settings-text.ts`), and the colours themselves (`THEMES` in `src/renderer/src/art/theme-colours.ts`).
- The titles that the other windows now draw themselves (D-078): "Settings", "Library" and "About vibes", in the text file of each.
- The buttons' words, now in their tooltips (`src/renderer/src/layout/ViewButtons.tsx`).
- Everything else in `src/renderer/src/sync/sync-text.ts` (D-044) and `src/renderer/src/match/match-text.ts` (D-037), beside the words that D-077 settles, and the debug panel's fields (D-025).
- The Library (D-066): every word in `src/renderer/src/library/library-text.ts`, the ⌘L shortcut, the three columns of a row and the look of an open one (`styles.css`).
- Demo mode (D-070): every word in `src/renderer/src/demo/demo-text.ts`, and the welcome step's "Agree and watch a demo" and the line under it (`setup-text.ts`).
- Onboarding (D-068, D-069): `PRIVACY.md`; the welcome step's new paragraph, its "Agree and continue" and the `terms` step (`setup-text.ts`); the About window (`about-text.ts`); "Video from YouTube" under the player, "Videos from YouTube" in the Library and "from YouTube" in the menu bar; the key guide and every answer to a key (`settings-text.ts`, `match-text.ts`); the Help menu's items (`app-menu.ts`).

**Data that could grow:**

- The channels trusted for live and studio clips (`SESSION_CHANNELS` in `src/main/resolver/core/vocabulary.ts`), Turkish ones above all.
- The fixtures. The ten have no live version, no visualizer-only track, no English video with a long intro, and no song whose best clip is a live one. `npm run fixtures:capture` adds the track Spotify is playing; `npm run fixtures:record` then records it (two or three searches).

## M8, demo mode (2026-12-18)

Two songs that play with their videos and lyrics, with nobody's Spotify read (D-070). Merged into `main` on 2026-12-18, at Melih's word.

- **The songs:** Drake, "B's On The Table (feat. 21 Savage)", and PureSnow, "I Wanna Be Honest", two of the fixtures, with the videos Melih confirmed. Melih's choice, after turning down free CC BY songs.
- **Silent:** the player is muted as always, and the songs' audio cannot be in a public repository. Melih chose no sound over 30-second previews or his own files.
- **Where it starts:** "Agree and watch a demo" on the welcome step, which accepts the terms but asks nothing of Spotify yet, and the setup goes on when the demo ends ("Set up vibes"); Help > Demo at any time after; `VIBES_DEMO=1` for recordings.
- **While it plays:** Spotify is not read, the real resolver hears of no demo song and makes no search, and nothing about the demo songs is written to the store, so they never appear in the Library. A tag beside the song's name says "demo, no sound"; "Next song" and the end button sit in the strip.
- **Offsets:** Drake's song begins 29 s into its video (Melih's measure). PureSnow's is 0 s, not measured: its video is as long as the song.
- **Not done:** "Wrong video" and the pin field show in the demo and do nothing there.

## Onboarding (2026-12-18)

The first two steps of `docs/RELEASE.md`'s order (D-068, D-069). Nothing outside the app was needed.

- **Terms:** `PRIVACY.md` is the privacy policy and terms of use. The welcome step's button accepts them. Someone who finished the setup before sees a `terms` step once, and again whenever `TERMS_VERSION` is raised. Before that, vibes reads nothing from Spotify and asks no service anything; Settings and the Library do not open.
- **YouTube named** under the player, in the Library and in the menu bar's menu.
- **About vibes** (app menu): the version, the sources, the credits, the policies, the license. A Help menu links the policy and YouTube's terms. Version 0.1.0.
- **The key step:** what vibes does without a key, three steps with a button each, and a check of the key at once (one unit, no search). A refused key says why and can be checked again. Settings has the same guide, and today's searches.

## M7, the Library (2026-12-17)

A window that lists every song vibes kept something for, and gives the user their say in any of them (D-066).

- **Open it** from the Window menu (⌘L), the menu bar's menu, or "Library…" under the player.
- **The list:** name, artist, and what vibes has for the song. A search over names, artists, albums and video titles, and four filters: all, with a video, without one, changed by you.
- **A row opens in place:** the song's videos, each with "Use this video" or "Pin", "Unpin", "Wrong video" or "Allow again", "Open on YouTube" and its offset; a field to pin a pasted link; and "Show the cover instead of the video".
- **A change to the song that is playing** shows in the main window at once. Any other song takes it up when it plays.
- **To look at it on another store than your own:** `VIBES_RESOLVER=off npx electron-vite dev -- --user-data-dir=<a folder>` runs the dev build on the store in that folder, and asks no outside service. That is how it was checked, on invented songs.

## The round of improvements (2026-12-16)

D-058 refers to these by number.

1. **Nudges** of 5 s, and an offset that can be typed (D-059).
2. **Full screen:** the video has the whole height; the song's name comes for a few seconds with a new song or the mouse, and can be made to stay in the settings (D-060). The mouse pointer hides with it. On a 16:9 display it lies over the foot of the video (D-074). A setting has the video fill a 16:10 display (D-075).
3. **"Cover"** beside "Lyrics", ⌃⌥⌘C, and in the menus; for every song in the settings. No search is spent on a song that shows its cover (D-061).
4. **Kept per song:** cover or video, lyrics or not, and a shift of the lyrics' times (D-061).
5. **YouTube's own controls,** a setting (D-063). One press of CC, or one choice of quality, lasts with the setting off again, so it is needed once.
6. **YouTube's title** cannot be removed (D-062). Small corrections and nudges go by the video's speed, so it no longer comes back with them (D-064).

## Known gaps, none of them blocking

- **Demo mode** shows "Wrong video" and the pin field, which do nothing for a demo song (D-070).
- **The Library** cannot remove a song, look one up again while it is not playing, or act on several songs at once (D-066). A song whose stored videos have expired shows what is left of them until it plays again.

- **Contrast in the main window over a pale cover** (D-079): the strip's small tag has 4.3 instead of 4.5 on some displays.
- **YouTube's script not arriving at the first load of a run** (D-081): the player is never made, and nothing asks for the script again until vibes is started again.
- **The strip's buttons move** when Lyrics is pressed in the normal window, because the strip gets narrower (D-077). In a window under about 730 px with the lyrics open, the song's clock gives way to the buttons, and in the demo its name.
- **"More videos"** in YouTube's player is partly under the strip in full screen on a 16:9 display narrower than 1440 px, for the first 4 s of a video (D-077).
- **No real song has shown a loose clip yet.** None of the ten fixtures has one; the behaviour is tested against the simulated player only (D-049).
- **Full screen on a second display** is tested with a simulated window only.
- **The mini player does not float over another app's full-screen window** (D-051). The window setting that allows it takes the Dock icon away while it is on, and the Dock icon was chosen over it (D-054).
- **Lyrics can be a second or so off** where LRCLIB's versions disagree about the times (D-048). Their times can be shifted per song (D-061); there is no way yet to pick another version.
- **After a network break of a minute or so in the middle of a video,** the player can take up to about half a minute to notice that the network is back (D-081).
- **Not measured:** ads in front of a video, a slow connection other than an emulated one (D-081), real sleep, Bluetooth, and the brief's "video on screen within about 1.5 s of a track change when cached".
- **The video's own end cards** can show in its last 10 s or so. They are part of the video, and nothing may cover them (D-040).
- If storing a new output latency fails, the field keeps showing the typed value although the old one is in force.
- A "slowed" fan edit can be a late candidate for a "sped up" track (D-038).
- `SetApiKeyResult` has no "too long" answer; the UI says "could not save". The quota's shape is described twice (store and shared). `OfficialChannel.source` allows `theaudiodb`, which nothing produces.
- Electron's `net.fetch` was not tried; the sources use Node's `fetch` (D-035).

## Manual checks

These need a person at the screen and are still open. Melih says the packaged app works for him, its first run, the permission and the key included (D-058); the steps below were not ticked off one by one.

First switch on "Show the debug panel" in Settings > General. In it, "on screen" says whether the player may play, "spotify" says what the app thinks Spotify is doing, "event" is the last thing the clock noticed.

1. **The first run of the packaged app, and macOS's permission prompt** (D-055, D-056). Run `npm run package`, then open `release/mac-arm64/vibes.app` from Finder with Spotify open.
   - The setup shows, and macOS asks nothing until Continue. Then it asks whether vibes may control Spotify. Allow: "Connected to Spotify" within a second or two.
   - Paste the YouTube key in the next step, or later in Settings.
   - To see the refusal: quit vibes, run `tccutil reset AppleEvents io.github.meliherduran.vibes`, open vibes again and choose Don't Allow. The strip should say "vibes is not allowed to read Spotify" and where to fix it. After turning it on in System Settings > Privacy & Security > Automation, the track should appear within about 5 s without restarting vibes.
   - Run `npm run package` again and open the app: macOS should **not** ask again, and the YouTube key should still be there (D-055). This needs the certificate `npm run signing:create` makes.
   - **The menu bar and the hotkeys:** the icon's menu names the song and its video. Press each hotkey with another app in front. Close the window and bring it back from the menu, the Dock and ⌃⌥⌘V: the video goes on where the song is.
   - **Open at login:** turn it on in Settings, log out and in: vibes is in the menu bar, without a window.
2. **Onboarding** (D-068, D-069), in the packaged app:
   - Open it as it is: the `terms` step shows once, and nothing plays before "Agree and continue". After it, the song and its video come as before.
   - Each link opens the right page: the policy on GitHub (once `main` is pushed), YouTube's terms, and the three Google Cloud pages of the key guide (signed in to Google).
   - Paste a wrong key: "refused" with "YouTube does not know this key". A key whose project has the API turned off: "not enabled"; turn it on, wait, "Check again": accepted, without pasting again.
   - Settings: "N of today's 95 searches left" under the key, and "About vibes" at its foot.
   - To see the first run from the start: `VIBES_SETUP=show npm run dev`, or a fresh `--user-data-dir`.
3. **The on-screen rule** (D-026), in the packaged app or `npm run dev`. The failure to look for is the window plainly in view while "on screen" says no for more than a second. Before each resume "no" for about 0.2 s is normal.
   - Launch on a normal desktop: "yes" within about a second, and the video plays. (Seen in dev, 0.4 to 0.9 s.)
   - Launch behind a full-screen app: put an app in full screen, run `sleep 5; open -g release/mac-arm64/vibes.app` from a terminal, switch to the full-screen app within 5 s, wait 15 s, then switch to vibes. The video should start within about a second, where the song is, and not have played before (the lock's reports in the trace say when it loaded).
   - Another Space: switch Space for 10 s, come back. It should resume within about a second, where the song is by then.
   - Lock the screen (Ctrl+Cmd+Q) for 15 s and unlock: the same.
   - `pmset displaysleepnow`, wait, wake with a key: the same.
   - The app's own full screen (the green button), in and out: "yes" and playing in both.
   - Cover the window completely with another app's window and uncover it; Cmd+H and click the Dock icon; Cmd+M and restore: each should end in "yes" and playing. (Covered by one of the app's own windows is part of the smoke check.)
   - If any of these fails, the useful evidence is the trace: `VIBES_TRACE=1 npm run dev` prints a `window` line for every change.
4. **A real mouse in full screen:** moving it over the player brings the strip back, without YouTube's title and logo (D-074), and the pointer hides again when it rests. The smoke check moves a made-up one.
5. **Sleep and wake with a song playing.** Close the lid or run `pmset sleepnow`, wait a minute, wake the Mac. The strip should show the right position within a second or two, and "event" should not show a seek. (The stand-in, freezing the app for 25 s, is part of the live check.)
6. **Demo mode** (D-070), in `npm run dev` or the packaged app:
   - PureSnow's offset (0 s) is not measured: if the singing and the lyrics disagree, its number goes into `src/main/demo/songs.ts` as `offsetSeconds`.
   - From a fresh setup (`VIBES_SETUP=show npm run dev`, or a fresh `--user-data-dir`): "Agree and watch a demo" plays the first song with its video and lyrics, and macOS asks nothing. "Next song" moves on. "Set up vibes" ends it and shows the Spotify step, where macOS asks.
   - After the setup: Help > Demo starts it (checked), and again ends it; the song Spotify is playing comes back within a few seconds.
   - The Library shows no demo song afterwards.
7. **A podcast episode and a local file.** An episode should show "A podcast episode is playing". A local file should show its name and artist with a "local file" tag. Ads have unit tests only: they need a Spotify account that gets them.

8. **The new look** (D-077, D-078), with a real mouse, in the packaged app: the tooltips of the icon buttons, a real song's cover and lyrics (it was looked at with the demo's two covers and invented lyrics), and full screen on a MacBook and on a 16:9 display. In Settings, the Library and About, macOS's window buttons at the top left, which the pictures taken of the pages do not include.
9. **Themes** (D-079): the colour field's own picker, opened and dragged by hand while a video plays, and each theme beside a real song's cover.

## Starting a session

Everything is on `main`, but for the video that is loaded again and the contrast of a pressed icon (D-081, D-082), which are on `stalled-video` until its pull request is merged. Start the next piece on a branch of its own, and merge it when Melih approves (D-039).

```sh
npm install      # only if node_modules is missing
npm run check    # should pass before anything is changed
```

- After touching anything under `src/main/now-playing/`, run `npm run live`; it operates Melih's Spotify, so ask first in each session (D-020).
- After touching the sync engine: the smoke check, and `npm run live -- --lock` with the same permission (D-046).
- After touching the player, the CSP, window visibility or packaging: `npm run package`, then `npm run smoke -- packaged`. The smoke check does not build (D-038).
- After touching the scorer: `npm run fixtures:report` shows what changed for the ten tracks, offline.
- The schema changes only by adding a migration (D-038).
- After changing a command, a requirement or a behaviour the README describes: update `README.md` with it.

## The fixtures

Ten tracks in `src/main/resolver/fixtures/tracks.json`, each with the answer Melih confirmed (`expect`). `npm run fixtures:report` replays them offline and prints every pick with its reasons; `--all` adds every candidate that was scored. The recordings behind it are not in the repository (YouTube's 30-day rule, D-031). The ones on the development Mac expire on 2027-01-13; `npm run fixtures:record` makes them again for at most 28 searches. Without recordings the replay tests are skipped, not failed.

## On the development Mac, not in git

- `.env.local` holds the YouTube API key for development (`VIBES_YOUTUBE_API_KEY`, D-029). Never printed, never committed.
- `src/main/resolver/fixtures/recordings/` holds the ten recordings (YouTube API data: 30 days at most, D-031, D-038).
- `release/` holds the packaged app (`release/mac-arm64/vibes.app`) and the spike app. Rebuild with `npm run package`.
- `~/Library/Application Support/vibes` is the app's user-data folder: the browser's caches, the store (`vibes.sqlite3`) and, once a key is pasted in, `youtube-api-key.bin`.
- `spikes/**/results/` holds raw measurements, including the names of tracks that were playing. Keep it out of git and out of any request to an outside service.
- The live check writes its trace and results to a directory under the OS temp dir (or `--out`). They contain no track names, artists or URIs: tracks appear as numbers.
