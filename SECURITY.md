# Reporting a security problem

Please do not open a public issue for it. [Report it privately on GitHub](https://github.com/MelihErduran/vibes/security/advisories/new) instead: only you and the maintainer can read the report. You need a GitHub account.

Say what you found, how to make it happen, and which version or commit you used. Never put your YouTube API key in a report. If your key may have leaked, delete it in the [Google Cloud console](https://console.cloud.google.com/apis/credentials) first.

vibes is one person's project, so there is no promised time for an answer, and no bounty.

## Which version

Only the newest commit on `main` gets fixes. There are no released builds yet.

## What counts

Anything that breaks one of these promises:

- The YouTube API key you paste is stored encrypted and is sent to the YouTube Data API only. Once stored, it never goes back to the window, and it is never written to a log.
- YouTube's code runs on a page of its own, and can reach neither the interface nor the app's main process.
- vibes sends data only to the services listed in [`PRIVACY.md`](PRIVACY.md), and only what is described there.
- vibes only reads from Spotify. It never controls it.
- A trace (`VIBES_TRACE`) never names a song, an artist or a video.

A problem in YouTube's player, Spotify, Electron or macOS itself belongs with whoever makes it. If the way vibes uses one of them makes it worse, report it here too.
