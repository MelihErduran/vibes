# Questions for YouTube

A draft, for Melih to send; nothing has been sent. It asks YouTube's API Services team the two questions that D-017 and D-031 left open, and a third about API keys, before any build of vibes is shared (D-067). When it is sent, and when an answer comes, both are recorded here and in `docs/DECISIONS.md`.

**Where it goes is open (D-073).** YouTube has no form for policy questions that we could find. This page used to name <https://support.google.com/youtube/contact/yt_api_form>, but that is the "Audit and Quota Extension Form": an application for a compliance audit. YouTube's compliance guide sends anyone "unsure whether your service is allowed" to that audit. It asks for more than this message:

- The applicant's legal name and postal address, and a contact.
- The Google Cloud project number, the daily quota and a reason for it.
- An architecture diagram, a user flow diagram and screenshots, the privacy policy's among them.
- Attestations, one of them that Google may suspend or end access if the app does not comply.

If Melih applies, the message below goes into the form's description of the work (at most 5,000 characters). He submits it himself, because he signs the attestations.

**Before sending:**

- Read the quoted sentences again on YouTube's own pages. They were last read, unchanged, on 2026-12-27; the policies page said it was last updated on 2026-11-06.
- Fill in the name, the contact address and the Google Cloud project number.
- Decide about the strip over the player (D-074) and the setting that crops it (D-075). YouTube's rules forbid both, and also that the player does not take the mouse in full screen (D-074). Either these go before this is sent, or the message says it, as it does now.
- Keep the third question. The policies ask for "exactly one (1) API Project" for each API client (III.D.1.c), and vibes has every user make their own (D-073).

## The message

**Subject:** Policy questions about an open-source desktop app that embeds the YouTube player

Hello,

I am the developer of vibes, an open-source app for macOS (MIT license, <https://github.com/MelihErduran/vibes>). Before I offer builds of it to others, I would like to be sure that it complies with the YouTube API Services Terms and Developer Policies. I have three questions.

**What the app does.** While the user's own Spotify desktop app plays a song, vibes shows the official music video for that song in the YouTube embedded player.

- It uses the IFrame Player API only, with documented parameters and methods. It never downloads, stores or alters video or audio.
- The player is always muted, with `player.mute()`. The sound the user hears comes from their own Spotify app.
- The app keeps the video in time with the song by calling `seekTo` and `setPlaybackRate`.
- In full screen, where the video leaves no black bar under it, a strip with the song's name lies over the foot of the player for a few seconds, when the song changes or the mouse moves. Nothing else is drawn over the player.
- In full screen the player does not receive the mouse, so its links and buttons cannot be used there, unless the user turns on the player's own controls in the settings.
- A setting, off by default, makes the player larger than a display that is taller than 16:9, in full screen. The left and right edges of the player are then outside the window.
- It plays only while it is visible, and there is one player.
- Every embed request carries a Referer that identifies the app.
- To find the video, the app calls `search.list` and `videos.list` of the YouTube Data API with an API key that each user creates in their own Google Cloud project. The key is not part of the app or of its source.
- Stored API data is refreshed or deleted within 30 days. The Made for Kids status of each video is looked up. The app has no tracking, no accounts and no server.

**Question 1: a muted embed beside other audio.** The Developer Policies say that API clients must not "separate, isolate, or modify the audio or video components of any YouTube audiovisual content", with the example "you must not apply alternate audio tracks to videos". vibes does not touch YouTube's stream. But the user sees a muted official video while the same song plays from another app, and the video is kept in time with it. Is that permitted?

**Question 2: choosing which video to embed.** Policy III.E.4.h says that API clients must not "access or use API Data to create new or derived data or metrics". To choose the official video among the search results, vibes gives each result a score from its title, channel and length, and sorts it into a kind (music video, lyric video, live clip). It also compares the channel with the artist's official channel as MusicBrainz and Wikidata name it. The view count earns no points; it only orders results that are otherwise equal. The score and the kind are used to pick the video and for nothing else: they are not shown to users as facts about a video, and are not exported. Is that permitted?

**Question 3: each user's own API key.** Policy III.D.1.c asks for "exactly one (1) API Project" for each API client, and III.D.1.d forbids API credentials in open source projects. Because the app is open source and has no server, each user creates an API key in a Google Cloud project of their own. Is that acceptable, or what should an app like this do instead?

If any of this is not permitted, I would be grateful to know what would have to change.

Thank you,

_name_
_contact address_
_Google Cloud project number_
