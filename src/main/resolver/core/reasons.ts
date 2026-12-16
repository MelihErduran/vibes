/**
 * The scorer's vocabulary and weights: every reason it can give for a candidate, what each is
 * worth, and why (docs/BRIEF.md, "Resolver", item 4: "Scoring is a pure, deterministic function
 * that returns its reasons"). The codes are stable: the debug panel and the store may rely on
 * them.
 *
 * A candidate's score is the sum of its reasons' points, nothing else. Points come in four
 * groups, sized against each other:
 *
 * - Is it this song? The title and the artist's name (up to 40), the length (5).
 * - Is it official? The channel (up to 40), a curated source (65), the user's paste (100).
 * - Is it the kind of clip the brief prefers? Music video 25, down to behind the scenes -15.
 * - Is it the right version? +20 for the same, -15 or -30 for another.
 *
 * Priors from YouTube itself (its search rank, its category, a content partner's claim) are
 * worth a few points at most. The view count is worth none: YouTube's Developer Policies
 * (III.E.4.h) frown on scores that factor in views, so it only orders candidates that are
 * otherwise equal (`rank.ts`).
 *
 * ACCEPT_SCORE, below which nothing is shown, is set by what must pass and what must not:
 *
 * | Candidate                                                     | Typical score |
 * | ------------------------------------------------------------- | ------------- |
 * | Official video on a channel a free source names               | 110 to 125    |
 * | Official video on a channel named after the artist            | 95 to 110     |
 * | Official lyric video or visualizer on such a channel          | 85 to 115     |
 * | "Official Video" on a channel nothing places                  | 65 to 80      |
 * | A curated link with no facts at all (no API key)              | 65            |
 * | ACCEPT_SCORE                                                  | 60            |
 * | A live or studio clip on the artist's or a session channel    | 45 to 80      |
 * | CLIP_ACCEPT_SCORE, for live and studio clips on such a channel | 45            |
 * | A live recording on a channel nothing places                  | 15 to 55      |
 * | A lyric video on a channel nothing places                     | 0 to 50       |
 * | The song re-uploaded as is, no cue, unknown channel           | 10 to 35      |
 * | Another artist's song with the same title                     | 20 to 35      |
 *
 * So a lyric video needs a channel or a curated source behind it, a music video needs at least
 * to say it is official, and a curated link is enough on its own. Live and studio clips have a
 * lower line, but only from a channel that could have filmed them: they are what a song without
 * an official video falls back to (D-049), and the points they lose for being another version
 * keep them behind a music video, not out of sight. Rejected candidates are never shown,
 * whatever they score.
 */
import type { RejectCode } from '../types';

export interface Weight {
  /** What the reason adds; for a reason whose points vary, the most it can add. */
  readonly points: number;
  readonly why: string;
}

/** The reason that goes with each rejection. Worth nothing: a rejection is not a weight. */
export type RejectReasonCode = `reject-${RejectCode}`;

const rejectReason = (why: string): Weight => ({ points: 0, why });

export const REASONS = {
  // ---- Where the candidate came from ----
  pasted: {
    points: 100,
    why: 'The user pasted this link: their choice outranks anything found automatically.',
  },
  'curated-link': {
    points: 65,
    why: 'MusicBrainz or TheAudioDB links this video to the recording: editors chose it, so it passes on its own even with no facts.',
  },
  'sources-agree': {
    points: 10,
    why: 'Both curated sources link the same video, independently.',
  },
  'search-rank': {
    points: 3,
    why: "YouTube's own order: 3 for its first result, 2 and 1 for the next two. A weak prior and a tie-breaker.",
  },
  'music-category': {
    points: 2,
    why: 'Filed under Music. Weak: fan uploads are too.',
  },
  'licensed-content': {
    points: 5,
    why: "Claimed by a content partner on its own channel: a label's or distributor's upload rather than a fan's. Art tracks and lyric videos have it too.",
  },
  'no-facts': {
    points: 0,
    why: 'Only the id is known (no API key, or videos.list has not answered): nothing to judge but the source.',
  },
  'pasted-override': {
    points: 0,
    why: 'Would be ruled out, but the user pasted it: their choice stands, unless it cannot play.',
  },

  // ---- Is it this song? ----
  'title-full': {
    points: 25,
    why: 'The title names the song, all of its words in order: the plainest evidence there is.',
  },
  'title-short': {
    points: 20,
    why: 'The title names the song without a part the parser could not place.',
  },
  'title-partial': {
    points: 10,
    why: 'The title has most of the song\'s words: likely, but "Sokak" is not "Sokak Lambası".',
  },
  'title-missing': {
    points: -20,
    why: 'A curated or pasted link whose title does not name the song: kept, as its source vouches for it, but doubted.',
  },
  'artist-in-title': {
    points: 15,
    why: 'The title names a credited artist: with the song, the brief\'s "title contains song + artist".',
  },
  'artist-absent': {
    points: -30,
    why: "Neither the title nor the channel names anyone credited: most likely another artist's song with the same name.",
  },
  'duration-match': {
    points: 5,
    why: 'As long as the track, allowing for crossfade and rounding: the same recording, probably.',
  },
  'duration-intro': {
    points: 0,
    why: 'Longer than the track by an intro or an outro: normal for a music video, or a loose clip.',
  },
  'duration-short': {
    points: -5,
    why: 'Shorter than the track: an edit, perhaps, or not quite this recording.',
  },
  'duration-long': {
    points: -15,
    why: 'Longer than an intro explains, short of absurd: a short film, or something else around the song.',
  },
  'duration-mismatch': {
    points: -15,
    why: 'A lyric video or visualizer should be the song, to within a few seconds; this one is not.',
  },
  'duration-unknown': {
    points: 0,
    why: "The track's or the video's length is unknown, so it says nothing.",
  },

  // ---- Is it official? ----
  'official-channel': {
    points: 40,
    why: "A free source (MusicBrainz, Wikidata, TheAudioDB) says this channel id is the artist's: an id cannot be copied.",
  },
  'vevo-channel': {
    points: 35,
    why: "The artist's VEVO channel: only artists and labels get one, but a name is not an id.",
  },
  'artist-channel': {
    points: 25,
    why: 'The channel is named after a credited artist ("Gölge", "Gölge Official"): usually theirs, though anyone can take a name.',
  },
  'session-channel': {
    points: 20,
    why: 'A station, studio or venue that films artists playing their own songs (KEXP, Akustikhane): official for a live or studio clip.',
  },
  'label-channel': {
    points: 15,
    why: "A known label or distributor, or someone else's VEVO channel: official, but less tied to this artist.",
  },
  'fan-channel': {
    points: -25,
    why: "The channel's name marks it as a lyrics, slowed, cover or fan channel.",
  },
  'official-wording': {
    points: 5,
    why: 'The title says "official" or "resmi". Cheap to write, so worth little alone.',
  },
  'no-official-evidence': {
    points: -20,
    why: 'Nothing says it is official: no known channel, no curated source, not even the word. The brief wants official clips or nothing.',
  },

  // ---- What kind of clip? The brief's order of preference ----
  'kind-music-video': {
    points: 25,
    why: 'The official music video is what the app is for.',
  },
  'kind-visualizer': {
    points: 15,
    why: 'The next best: an official clip that is time-locked to the song.',
  },
  'kind-lyric-video': {
    points: 12,
    why: 'Time-locked too, but the app shows lyrics of its own.',
  },
  'kind-live': {
    points: 8,
    why: 'An official clip, played loosely: the performance is not the recording.',
  },
  'kind-session': {
    points: 8,
    why: 'An official clip, played loosely, like a live one.',
  },
  'kind-behind-the-scenes': {
    points: -15,
    why: 'About the song rather than of it: shown only with strong official evidence and nothing better.',
  },
  'kind-other': {
    points: 0,
    why: 'No cue says what it is.',
  },
  'kind-art-track': {
    points: 0,
    why: 'A still image with the song: never shown.',
  },

  // ---- Which version? ----
  'same-version': {
    points: 20,
    why: 'The track is a live, remixed, acoustic, instrumental or altered version, and so is the video.',
  },
  'studio-for-version': {
    points: -30,
    why: 'The track is a special version and the video is not: at best a weak second (the brief).',
  },
  'version-for-studio': {
    points: -15,
    why: 'The video is a live or acoustic version the track is not: an official clip, but not ahead of the music video.',
  },

  // ---- Other doubts ----
  teaser: {
    points: -30,
    why: 'A teaser, trailer or Short: not the whole song.',
  },

  // ---- Rejections: the candidate is never shown ----
  'reject-not-embeddable': rejectReason('The owner does not allow embedded playback.'),
  'reject-age-restricted': rejectReason(
    'Needs a signed-in viewer, which an embed cannot be (D-019).',
  ),
  'reject-region-blocked': rejectReason("Not available in the user's country."),
  'reject-live-broadcast': rejectReason(
    'A live broadcast or an upcoming premiere, not a finished video.',
  ),
  'reject-art-track': rejectReason(
    'An auto-generated "- Topic" video: a static image, no better than the album art.',
  ),
  'reject-audio-only': rejectReason(
    '"Official Audio": the song over a still image, no better than the album art.',
  ),
  'reject-wrong-song': rejectReason('The title does not name this song.'),
  'reject-cover': rejectReason('Someone else performing or teaching the song.'),
  'reject-reaction': rejectReason('Someone watching, reviewing or discussing the song.'),
  'reject-karaoke': rejectReason('A karaoke or backing-track version.'),
  'reject-fan-edit': rejectReason('A fan edit, mashup or unofficial video.'),
  'reject-loop': rejectReason('An hour-long loop or a compilation.'),
  'reject-duration': rejectReason('Far too short or too long to be this song as it plays.'),
  'reject-remix': rejectReason(
    'A remix of a track that is not one, or another remix than the track.',
  ),
  'reject-instrumental': rejectReason(
    'An instrumental (or a cappella) of a track that is not one.',
  ),
  'reject-altered-audio': rejectReason(
    'Slowed, sped up, reverb, 8D or nightcore, when the track is not.',
  ),
} as const satisfies Record<string, Weight> & Record<RejectReasonCode, Weight>;

export type ReasonCode = keyof typeof REASONS;

/** Every reason code, in the table's order. */
export const REASON_CODES = Object.keys(REASONS) as ReasonCode[];

/** Below this score a candidate is not shown (see the table above). */
export const ACCEPT_SCORE = 60;

/**
 * The line for a live or studio clip on a channel that could have filmed it (rank.ts,
 * `isAcceptable`): the song's full title (25), the artist's own channel (25) and the kind (8),
 * less the 15 for being another version than the track, is 43 before anything YouTube adds. A
 * title with only most of the song's words stays under it.
 */
export const CLIP_ACCEPT_SCORE = 45;

/**
 * Confidence is a logistic curve of the score, centred on ACCEPT_SCORE, so a candidate at the
 * threshold is a coin toss (0.5). Every 12 points are a factor of e in the odds: 72 is 0.73,
 * 85 is 0.89, 100 is 0.97.
 */
export const CONFIDENCE_SCALE = 12;

/** With no facts nothing has been verified, so confidence never exceeds this. */
export const UNVERIFIED_CONFIDENCE_CAP = 0.4;

/**
 * Rejections in the order they are reported when several apply: what YouTube says about
 * playback first (nothing else matters if it cannot play), then what the video is.
 */
export const REJECT_ORDER = [
  'not-embeddable',
  'age-restricted',
  'region-blocked',
  'live-broadcast',
  'art-track',
  'audio-only',
  'wrong-song',
  'cover',
  'reaction',
  'karaoke',
  'fan-edit',
  'loop',
  'duration',
  'remix',
  'instrumental',
  'altered-audio',
] as const satisfies readonly RejectCode[];

/** Rejections that say the video cannot play here, rather than that it is the wrong video. */
export const PLAYBACK_REJECTS: ReadonlySet<RejectCode> = new Set<RejectCode>([
  'not-embeddable',
  'age-restricted',
  'region-blocked',
  'live-broadcast',
]);
