# Two questions for YouTube

A draft, for Melih to send; nothing has been sent. It asks YouTube's API Services team the two questions that D-017 and D-031 left open, before any build of vibes is shared (D-067). When it is sent, and when an answer comes, both are recorded here and in `docs/DECISIONS.md`.

**Where it goes:** YouTube's API Services support form, <https://support.google.com/youtube/contact/yt_api_form>. Check on the day that this is still the form for policy questions.

**Before sending:**

- Read the quoted sentences again on YouTube's own pages. They were read on 2026-12-13, and the policies last changed on 1 June 2026 (D-031).
- Fill in the name, the contact address and the Google Cloud project number.
- Decide about the third question. It is not in D-017 or D-031: it came up while planning the release, and it can be left out.

## The message

**Subject:** Policy questions about an open-source desktop app that embeds the YouTube player

Hello,

I am the developer of vibes, an open-source app for macOS (MIT license, <https://github.com/MelihErduran/vibes>). Before I offer builds of it to others, I would like to be sure that it complies with the YouTube API Services Terms and Developer Policies. I have two questions.

**What the app does.** While the user's own Spotify desktop app plays a song, vibes shows the official music video for that song in the YouTube embedded player.

- It uses the IFrame Player API only, with documented parameters and methods. It never downloads, stores or alters video or audio.
- The player is always muted, with `player.mute()`. The sound the user hears comes from their own Spotify app.
- The app keeps the video in time with the song by calling `seekTo` and `setPlaybackRate`.
- Nothing is drawn over the player. It plays only while it is visible, and there is one player.
- Every embed request carries a Referer that identifies the app.
- To find the video, the app calls `search.list` and `videos.list` of the YouTube Data API with an API key that each user creates in their own Google Cloud project. The key is not part of the app or of its source.
- Stored API data is refreshed or deleted within 30 days. The Made for Kids status of each video is looked up. The app has no tracking, no accounts and no server.

**Question 1: a muted embed beside other audio.** The Developer Policies say that API clients must not "separate, isolate, or modify the audio or video components of any YouTube audiovisual content", with the example "you must not apply alternate audio tracks to videos". vibes does not touch YouTube's stream. But the user sees a muted official video while the same song plays from another app, and the video is kept in time with it. Is that permitted?

**Question 2: choosing which video to embed.** Policy III.E.4.h says that API clients must not "access or use API Data to create new or derived data or metrics". To choose the official video among the search results, vibes gives each result a score from its title, channel and length, and sorts it into a kind (music video, lyric video, live clip). It also compares the channel with the artist's official channel as MusicBrainz and Wikidata name it. The view count earns no points; it only orders results that are otherwise equal. The score and the kind are used to pick the video and for nothing else: they are not shown to users as facts about a video, and are not exported. Is that permitted?

**Question 3 (optional): each user's own API key.** Because the app is open source and has no server, each user creates an API key in a Google Cloud project of their own. Is that acceptable, or should an app like this use a single project?

If any of this is not permitted, I would be grateful to know what would have to change.

Thank you,

_name_
_contact address_
_Google Cloud project number_
