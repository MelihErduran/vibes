<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="build/icons/vibes-logo-white.svg">
    <img src="build/icons/vibes-logo-black.svg" alt="vibes" height="56">
  </picture>
</h1>

vibes is a macOS desktop app that shows the official YouTube music video for whatever the Spotify desktop app is playing. The video is muted and kept in time with the song, and the sound always comes from Spotify. A song without an official video gets a live or studio clip, or its album cover, and synced lyrics are shown when LRCLIB has them.

![vibes shows a music video with synced lyrics beside it. The song changes twice, and each time the video and the window's colours change with it](docs/images/vibes.gif)

In full screen, the video first alone, then with the lyrics beside it, and then the album cover in its place:

![vibes in full screen: a music video, then the same video with synced lyrics beside it, then the album cover with the same lyrics](docs/images/vibes-full-screen.gif)

Both show the [demo](#demo), which plays two songs without Spotify and without sound.

## How it works

```
Spotify app ──► now-playing source ──► song clock ──┬──► resolver: which video, which offset ──┐
                                                    │                                          ▼
                                                    └──► song position ─────────────────► sync engine ──► YouTube player
```

It is an Electron app in TypeScript and React. The parts that decide things (song clock, scorer, sync engine) are pure: no I/O, no timers, and the time comes in as an argument. That is what makes it possible to test them with whole simulated songs.

**Now playing.** One long-lived [JXA script](src/main/now-playing/macos/spotify-helper.jxa.js) reads the track, position and play state from Spotify through AppleScript, four times a second while a song plays. It checks that Spotify is running first, so it never launches it. Starting a process for every reading cost about a quarter of a CPU core, and the single script about 2% ([D-011](docs/DECISIONS.md)).

**Song clock.** [`song-clock.ts`](src/main/now-playing/song-clock.ts) turns those readings into a position and into events: play, pause, seek, track change. It takes the median of the last seven readings, so a single bad one does not move it. The position is never streamed to the window: the window gets a reference point only when something changes, and works out the rest itself ([`now-playing.ts`](src/shared/now-playing.ts)). In steady play it stayed within 1.5 ms of Spotify's own readings (D-027).

**Resolver.** It asks TheAudioDB, MusicBrainz and Wikidata first, because they are free, and then searches YouTube through the official Data API.

- [`score.ts`](src/main/resolver/core/score.ts) scores every candidate. The score is the sum of stated reasons (channel, title, length, kind of video, version), and [`reasons.ts`](src/main/resolver/core/reasons.ts) lists each one with its points and why. Below 60 points nothing is shown, except live and studio clips from a channel that could have filmed them.
- Covers, reactions, karaoke, fan edits and audio-only uploads are ruled out, whatever they score, unless you paste the link yourself.
- [`text.ts`](src/main/resolver/core/text.ts) compares titles across spellings, Turkish letters above all (`İ`, `ı`, `ş`, `ğ`).
- On ten recorded test tracks, with the answers confirmed by hand, it is right for all ten: nine videos, and one song that has none (D-039). That is a small set, and one fix was made because of it (D-038).

**Sync engine.** The video belongs at `song position + offset - output latency`. The offset is remembered per song and video, and the latency is for Bluetooth headphones. [`sync-engine.ts`](src/renderer/src/sync/sync-engine.ts) is the only code that commands the player, at most one command at a time, and [`sync-tuning.ts`](src/renderer/src/sync/sync-tuning.ts) holds its numbers with the measurement behind each.

- It leaves a drift under 100 ms alone. Up to 400 ms it plays the video slightly faster or slower for a moment, because YouTube shows its title for about 4 seconds after every seek. Beyond that it seeks (D-064).
- In a test against Spotify itself, steady drift was 19 ms at the median and 23 ms at the 95th percentile (D-053). The target was 150 ms. That was before small corrections went by speed. Since then the lock has been tested with the real YouTube player and a simulated song, but not yet again over a full run with Spotify.

**Library.** A second window lists every song vibes has kept something for. There you can choose another of a song's videos, pin one by its link, turn one down or allow it again, set a video's offset, and choose the cover instead, for any song and not only the one playing ([D-066](docs/DECISIONS.md)).

**The window.** Its colours come from the song's cover: the app reads the picture's pixels and takes a base colour and an accent from them, in limits that keep the text readable on any cover ([`cover-colours.ts`](src/renderer/src/art/cover-colours.ts), [D-077](docs/DECISIONS.md)). Settings has five fixed themes instead, and a field for a colour of your own, which is made lighter where it has to be. A test holds the text on the panels, in each of these and in any colour of your own, to the contrast that WCAG AA asks for, also in a row that is open or under the mouse ([`theme-colours.ts`](src/renderer/src/art/theme-colours.ts), D-079). The Library, Settings and About take the same colours. "Show the debug panel" in Settings adds two rows with the clock, the sync and the match in numbers.

**The player.** YouTube's script runs on a page of its own, on another origin than the interface, and the two exchange [validated messages](src/shared/player-protocol.ts). YouTube's code can therefore reach neither the interface nor the app's main process (D-005). Only the official embedded player is used, it is always muted, and it pauses when it cannot be seen. Nothing covers it, with one exception that YouTube's rules do not allow: in full screen, where the video leaves no black bar under it, a small strip with the song's name lies over its foot for a few seconds ([D-074](docs/DECISIONS.md)). Nothing crops it either, unless you turn on "Fill the display with the video in full screen", which cuts off its left and right edges on a display taller than 16:9, such as a MacBook's. YouTube's rules do not allow that either, and it is off by default (D-075).

## Setup

There is no download. You build vibes on your own Mac.

### Requirements

- A Mac with Apple Silicon and macOS 13 or later. It was developed and tested on macOS 27 only.
- The Spotify desktop app.
- Node.js 26 (see [`.nvmrc`](.nvmrc)), with npm.
- A YouTube Data API key, if you want vibes to search YouTube. It is free.

### Install and run

```sh
git clone https://github.com/MelihErduran/vibes.git
cd vibes
npm ci
npm run dev
```

To build the app itself:

```sh
npm run signing:create   # optional, once: see "Permission to read Spotify"
npm run package
open release/mac-arm64/vibes.app
```

### YouTube API key

The first-run setup walks you through these steps, with a button for each page; Settings has them too.

1. Create a project in the [Google Cloud console](https://console.cloud.google.com/projectcreate).
2. [Enable "YouTube Data API v3"](https://console.cloud.google.com/apis/library/youtube.googleapis.com) for it.
3. Under [Credentials](https://console.cloud.google.com/apis/credentials), create an API key and restrict it to that API.
4. Paste it into the setup, or later in Settings. It is stored encrypted on your Mac with Electron's `safeStorage`.

vibes checks a key as soon as you paste it, with one request that costs none of the day's searches. If YouTube refuses it, vibes says whether the key is wrong, the API is not enabled for its project, or the key's restrictions do not allow it. Fix that, then press "Check again". Settings shows how many of the day's searches are left. Google's [getting started page](https://developers.google.com/youtube/v3/getting-started) explains the steps in more detail.

For development you can put it in `.env.local` at the top of the repository instead, which git ignores:

```sh
VIBES_YOUTUBE_API_KEY=your-key
```

Without a key, vibes shows covers and lyrics, and a video only where MusicBrainz or TheAudioDB link to one.

### Permission to read Spotify

The first-run setup explains this step, and then macOS asks whether vibes may control Spotify. vibes only reads the song and its position. It never plays, pauses or skips. If you refused, turn it on in System Settings > Privacy & Security > Automation. With `npm run dev` the permission belongs to the terminal you started it from.

macOS ties the permission to the app's signature, which changes with every build. `npm run signing:create` makes a self-signed certificate in your login keychain, so that the permission outlasts a rebuild. The first time it signs, macOS asks for your login password.

### Demo

To see what vibes does before you set anything up, choose "Agree and watch a demo" on the first step of the setup, or Help > Demo later. Two songs play with their videos and lyrics, without Spotify, and without sound: the video is always muted, and the songs' audio is not part of vibes. Nothing about them is kept. When the demo ends, the setup goes on, or vibes goes back to what Spotify plays.

### Privacy and terms

The first-run setup asks you to accept vibes's [privacy policy and terms of use](PRIVACY.md), which also bind you to YouTube's Terms of Service. Until you do, vibes reads nothing from Spotify and asks no service anything. The About window, the Help menu and Settings link to the policy at any time.

### What is sent where

There is no server behind vibes. Your Mac sends the artist and title of the song to the YouTube Data API (with your key), TheAudioDB, MusicBrainz and LRCLIB, and asks Wikidata for the artist's channel. Covers come from Spotify's image server. The videos are YouTube's, under [YouTube's Terms of Service](https://www.youtube.com/t/terms) and [Google's Privacy Policy](https://policies.google.com/privacy). [`PRIVACY.md`](PRIVACY.md) has the details.

If you pass on a fork, change the bundle ID, the contact address and the repository address in [`app-identity.ts`](src/shared/app-identity.ts): they tell these services who is asking, and the app links to the privacy policy there.

## Limitations

- **macOS only for now.** Reading Spotify sits behind an interface, but there is no version for Windows or Linux yet.
- **100 YouTube searches a day** is what Google gives a key. A new song takes one or two, or three when no video turns up. Results are stored, so playing a song again usually takes none. When the searches run out, new songs show their cover and are looked up the next day.
- **Videos with an intro need a hand.** vibes assumes that song and video start together. Where they do not, open "Video and sync" under the video and press "Song starts now" or nudge the video, and it remembers.
- **YouTube's title** lies over the video for the first 4 seconds or so. YouTube's rules do not allow hiding it.
- **In full screen a click on the video does nothing,** a "Skip" button on an ad included. Otherwise YouTube's title and logo would come up with every move of the mouse. The video takes clicks in the normal window, and in full screen with "Show its own controls over the video" on (D-074).
- **Some videos cannot be embedded,** because their owner or an age limit forbids it. vibes then takes the next best one.

## Tests

```sh
npm run check
```

This runs the type checker, the linter and about 3,300 unit tests, and needs neither Spotify nor the network. The sync engine runs whole songs against a [simulated player and a simulated Spotify](src/renderer/src/sync/sync-closed-loop.test.ts) that misbehave as the real ones were measured to. Ten tests are skipped in a fresh clone: they replay recorded YouTube answers, which may be kept for 30 days only and are not in the repository.

Two more checks run the real app:

- `npm run smoke -- packaged` plays a real YouTube video with a made-up song and checks the sync, the window and the security policies. It needs the network, a screen, and `npm run package` first.
- `npm run live` operates the Spotify on your Mac (it mutes, plays, pauses, seeks, skips and quits it, then puts it back) and checks that vibes noticed. Read the top of [`live-check.mjs`](scripts/live-check.mjs) before you run it.

## Reporting a problem

[Open an issue](https://github.com/MelihErduran/vibes/issues/new/choose). The bug report asks for a trace, which vibes prints when it is started from a terminal with `VIBES_TRACE=1`: the form has the command. A trace holds times and numbers, and never names a song, an artist or a video.

Report a security problem [privately](SECURITY.md) instead.

## Documentation

- [`CHANGELOG.md`](CHANGELOG.md): what changed in each version.
- [`docs/DECISIONS.md`](docs/DECISIONS.md): every notable decision with its reasons and measurements. The D-numbers above are its entries.
- [`docs/BRIEF.md`](docs/BRIEF.md): the plan the app was built from.
- [`docs/NEXT.md`](docs/NEXT.md): status, roadmap and known gaps.
- [`docs/RELEASE.md`](docs/RELEASE.md): what a release people can install would take, and what is decided about it.

## Credits and license

vibes uses data from [TheAudioDB](https://www.theaudiodb.com/), [MusicBrainz](https://musicbrainz.org/), [Wikidata](https://www.wikidata.org/) and [LRCLIB](https://lrclib.net/).

Not affiliated with, endorsed by or sponsored by Spotify or YouTube.

Built with [Claude Code](https://claude.com/claude-code).

[MIT](LICENSE) © 2026 Melih Erduran
