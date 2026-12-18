# vibes: privacy policy and terms of use

Version 1, 18 December 2026, for vibes 0.1.0.

vibes is an open-source app for macOS that shows the music video for the song the Spotify app is playing. It has no server, no accounts and no analytics. What it reads stays on your Mac, except what is listed under "What is sent where". The developer receives nothing from it.

## Terms of use

- vibes uses YouTube API Services. By using vibes you agree to be bound by the [YouTube Terms of Service](https://www.youtube.com/t/terms).
- vibes is free software under the [MIT License](LICENSE). It comes without warranty of any kind.
- vibes is not affiliated with, endorsed by or sponsored by Spotify or YouTube.

## What vibes reads

From the Spotify app on your Mac, through AppleScript and with the permission macOS asks you for: the song that is playing (its title, artist, album, album artist, length and Spotify id), where in the song Spotify is, whether it is playing, and the address of the song's cover. Nothing else: not your Spotify account, your playlists or your history.

## What vibes keeps on your Mac

In its folder, `~/Library/Application Support/vibes`:

- A database of the songs that played while vibes was open: their title, artist, album and length, the videos found for them with YouTube's facts about those videos, the songs' lyrics, and what you chose for a song (a pinned video, a video you turned down, an offset, the cover instead of the video). YouTube's data in it is refreshed or deleted within 30 days.
- Your settings, and how many YouTube requests were made today.
- Your YouTube API key, if you gave one, encrypted with a key that macOS keeps in your login keychain.
- The browser storage of vibes's windows, including the cookies of YouTube's player (see below).

## What is sent where

Every request goes from your Mac straight to the service. Like any request on the internet, it shows the service your IP address.

- **The YouTube Data API** (Google): searches made of a song's title and artist, YouTube video ids, your API key, and the region your Mac is set to. Google counts these requests against your own Google Cloud project.
- **YouTube's embedded player** (Google): the video to play. The request that loads the player names the app (`io.github.meliherduran.vibes`), as YouTube asks desktop apps to do.
- **TheAudioDB, MusicBrainz and LRCLIB:** a song's title and artist. MusicBrainz may also be asked about an artist by their MusicBrainz id.
- **Wikidata:** an artist's Wikidata id, to find their YouTube channel.
- **Spotify's image server:** the address of the cover that Spotify gave.

Requests to TheAudioDB, MusicBrainz and Wikidata carry vibes's name, its version and a link to the developer's GitHub profile, because these services ask apps to say who they are. vibes makes no request to any other service: it refuses any host that is not on its list.

## YouTube's player, cookies and ads

The videos are played by YouTube's embedded player, which YouTube runs and vibes cannot look into. YouTube may show ads in it, and it may place, read and recognize cookies and similar storage on your Mac, in vibes's folder. What Google does with that is explained in the [Google Privacy Policy](https://www.google.com/policies/privacy). vibes itself sets no cookies and does no tracking.

## Your choices

- vibes works without a YouTube API key: it then shows covers and lyrics, and a video only where MusicBrainz or TheAudioDB link to one. You can clear a key in Settings at any time.
- To delete everything vibes keeps, quit it and delete the folder `~/Library/Application Support/vibes`. That also removes YouTube's cookies.
- To stop vibes from reading Spotify, turn it off in System Settings > Privacy & Security > Automation.
- vibes never signs in to Google and asks for no access to your Google account. Google's [security settings page](https://security.google.com/settings/security/permissions) lists the apps that do have access to your account and lets you remove them.

## Changes

If vibes starts to read, keep or send anything this policy does not describe, the policy changes first, with a new version number, and vibes asks you to accept the new version before it goes on. Every earlier version is in the history of this file.

## Contact

For questions or complaints about how vibes handles your data, open an issue at <https://github.com/MelihErduran/vibes/issues>.
