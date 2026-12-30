# Changelog

What changed in vibes for the people who use it, newest first. The reasons behind a change are in [`docs/DECISIONS.md`](docs/DECISIONS.md).

Versions are numbered `major.minor.patch`. While the first number is 0, a new minor version may change how things work.

## 0.1.0, not released yet

The first version. There is no download yet: you build it from the source, as the [README](README.md#setup) explains.

**The video**

- Shows the official YouTube music video for the song the Spotify app is playing, always muted, and keeps it in time with the song through pauses, seeks and skips.
- Loads a video again, up to three times, when YouTube leaves it buffering without an answer, and goes on where the song is by then.
- Looks for the video in TheAudioDB, MusicBrainz and Wikidata first, then on YouTube with your own API key.
- Shows a live or studio clip when a song has no official video, and the album cover when there is none of those either.
- "Wrong video" takes the next best one, and a pasted YouTube link pins the video you want.
- "Song starts now", nudges and a typed offset set where the song begins in its video. vibes remembers it for that song and video.
- A setting for the delay of Bluetooth headphones.

**The window**

- Normal, full screen and a mini player.
- Its colours come from the song's cover, behind panels of soft glass. Buttons have icons, and their words show when the mouse rests on them.
- Themes, in Settings: the album art, five fixed ones (graphite, blue, green, amber and rose), or a colour of your own, which is made lighter where it has to be to stay readable. The theme colours every window.
- One button, "Video and sync", opens the controls for the video, its offset and the lyrics' times over the song. A dot on it says that the sync is not confirmed yet.
- In full screen the song's name fades in on a small plate for a few seconds when the song changes or the mouse moves, and the video stays as it is. A setting keeps the name there. YouTube's title and logo do not come up with the mouse there, and a click on the video does nothing, a "Skip" button on an ad included. With YouTube's own controls on, the video takes clicks there too.
- A setting that fills a MacBook's display with the video in full screen, by cutting off its left and right edges.
- Synced lyrics from LRCLIB beside the video or the cover, over the full height of the window. Their times can be shifted for each song.
- "Cover" shows the album cover instead of the video, for one song or for all of them.
- YouTube's own controls, as a setting.
- A debug panel, as a setting, off at first: the clock, the sync and the match in numbers.

**The app**

- The logo, a rounded V, as the app's icon and in the menu bar, and with the name in the setup and the About window.
- Settings, the Library, About and the setup have the main window's look and, like it, follow the colours of the song that is playing.
- A menu bar icon, global hotkeys you can change, and open at login.
- The Library: every song vibes kept something for, with its videos, and your say in each of them.
- A first-run setup that explains the permission to read Spotify and guides you to a YouTube API key, which is checked as soon as you paste it.
- Demo mode: two songs with their videos and lyrics, without Spotify and without sound.
- A [privacy policy and terms of use](PRIVACY.md), accepted in the setup before vibes reads or sends anything.
