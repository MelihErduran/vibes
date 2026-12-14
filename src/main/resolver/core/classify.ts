/**
 * What a video is, read from what YouTube says about it: whether its title names the song and
 * the artist, what kind of clip it is, which version of the song it carries, and anything that
 * rules it out (docs/BRIEF.md, "Resolver", item 4: "Classify: music video, visualizer, lyric
 * video, live, session/studio, behind the scenes, art track, other").
 *
 * The title is read in comparison form (`text.ts`). The song's title and the artists' names are
 * found first and blanked out, and the cues (`vocabulary.ts`) are looked for only in what is
 * left, so "Live" in a song title, "BTS" the band and "Klip" in an artist's name are not cues.
 * The song's title is blanked once, because a title can repeat it as a cue ("Canlı (Canlı)");
 * every mention of an artist is blanked.
 *
 * "Official Audio" uploads are read as art tracks: on YouTube that wording almost always means
 * the song over its cover art, which is no better than the album art the app already shows
 * (the brief's reason for turning down "- Topic" art tracks). A looping animation is usually
 * called a visualizer, and "Official Audio Visualizer" is read as one.
 */
import type { VideoKind } from '@shared/match';
import type { VideoFacts } from '../types';
import { creditedNames } from './channel';
import { fitDuration, clockTime } from './duration';
import {
  compilePhrases,
  findPhrases,
  firstPhrase,
  longestMatches,
  mask,
  startsWithPhrase,
  type Phrase,
} from './phrases';
import { findAllPhrases, findPhrase, tokensOf, wordCoverage } from './text';
import { VERSION_FLAGS, remixerTokens, type ParsedTrack } from './track';
import {
  ART_TRACK_DESCRIPTION_CUES,
  ART_TRACK_DESCRIPTION_STARTS,
  KIND_CUES,
  KIND_PRECEDENCE,
  NEUTRAL_PHRASES,
  OFFICIAL_WORDS,
  REJECT_CUES,
  TEASER_CUES,
  VERSION_CUES,
  VIDEO_CREDIT_CUES,
  type ContentReject,
  type KindCue,
  type VersionFlag,
} from './vocabulary';

/**
 * How well the title names the song:
 * - `full`: the whole title, as consecutive words.
 * - `short`: the title without the parts the parser could not place (`Satisfaction` for
 *   `(I Can't Get No) Satisfaction`).
 * - `partial`: most of its words (PARTIAL_COVERAGE), or the title written as one word.
 * - `none`: not this song, as far as the title says.
 */
export type TitleLevel = 'full' | 'short' | 'partial' | 'none';

export interface VideoReading {
  readonly kind: VideoKind;
  /** What decided the kind, for the debug panel; null for `other`. */
  readonly kindEvidence: string | null;
  /** Set exactly when the kind is `art-track`: an auto-generated video or an audio upload. */
  readonly stillImage: {
    readonly code: 'art-track' | 'audio-only';
    readonly detail: string;
  } | null;
  readonly title: { readonly level: TitleLevel; readonly detail: string };
  /** The credited name the title mentions, preferring the main artist; null if none. */
  readonly artistInTitle: string | null;
  /** The versions the video says it is, in VERSION_FLAGS order, each with the cue that said so. */
  readonly versions: readonly { readonly flag: VersionFlag; readonly cue: string }[];
  /** The track is a remix that names its remixer, and the title names them too. */
  readonly remixerNamed: boolean;
  /** Content that rules the video out, each with its cue. */
  readonly rejects: readonly { readonly code: ContentReject; readonly cue: string }[];
  /** "Official", "Resmi" and the like, as matched; null if the title does not say so. */
  readonly official: string | null;
  /** "Teaser", "Fragman" and the like, as matched. */
  readonly teaser: string | null;
}

/**
 * A title with at least this share of the song's words names it, even if one word is
 * misspelt, censored differently or dropped. Two of three words, three of five: never one of
 * two, which is how "Sokak Çocukları" would pass for "Sokak Lambası".
 */
export const PARTIAL_COVERAGE = 0.6;

/** A title written as one word (a hashtag) is only looked for if it is at least this long. */
const MIN_COMPACT_TITLE = 6;
/** The same for an artist's name. */
const MIN_COMPACT_NAME = 4;

const KIND_TABLE = (Object.keys(KIND_CUES) as KindCue[]).flatMap((value) =>
  compilePhrases(KIND_CUES[value]).map((phrase) => ({ phrase, value })),
);
const VERSION_TABLE = VERSION_FLAGS.flatMap((value) =>
  compilePhrases(VERSION_CUES[value]).map((phrase) => ({ phrase, value })),
);
const REJECT_TABLE = (Object.keys(REJECT_CUES) as ContentReject[]).flatMap((value) =>
  compilePhrases(REJECT_CUES[value]).map((phrase) => ({ phrase, value })),
);
const NEUTRAL_TABLE = compilePhrases(NEUTRAL_PHRASES).map((phrase) => ({ phrase, value: null }));
const OFFICIAL = compilePhrases(OFFICIAL_WORDS);
const TEASER = compilePhrases(TEASER_CUES);
const ART_STARTS = compilePhrases(ART_TRACK_DESCRIPTION_STARTS);
const ART_CUES = compilePhrases(ART_TRACK_DESCRIPTION_CUES);
const VIDEO_CREDITS = compilePhrases(VIDEO_CREDIT_CUES);
/** YouTube names the channels of its auto-generated art tracks `<Artist> - Topic`. */
const TOPIC_CHANNEL = /\s-\sTopic$/u;

export function classifyVideo(facts: VideoFacts, track: ParsedTrack): VideoReading {
  const tokens = tokensOf(facts.title);
  const spans: { start: number; end: number }[] = [];
  const title = matchTitle(tokens, track, spans);
  const artistInTitle = matchArtists(tokens, track, spans);

  const residual = mask(tokens, spans);
  const cueTokens = mask(residual, findPhrases(residual, NEUTRAL_TABLE));

  const kindMatches = longestMatches(findPhrases(cueTokens, KIND_TABLE));
  const kindCue = KIND_PRECEDENCE.find((kind) => kindMatches.some((match) => match.value === kind));
  const kindMatch = kindMatches.find((match) => match.value === kindCue);

  const versionMatches = longestMatches(findPhrases(cueTokens, VERSION_TABLE));
  const versions = VERSION_FLAGS.flatMap((flag) => {
    const match = versionMatches.find((found) => found.value === flag);
    if (match !== undefined) return [{ flag, cue: match.phrase.text }];
    return flag === 'live' && kindCue === 'live' && kindMatch !== undefined
      ? [{ flag, cue: kindMatch.phrase.text }]
      : [];
  });
  const rejectMatches = longestMatches(findPhrases(cueTokens, REJECT_TABLE));
  const rejects = (Object.keys(REJECT_CUES) as ContentReject[]).flatMap((code) => {
    const match = rejectMatches.find((found) => found.value === code);
    return match === undefined ? [] : [{ code, cue: match.phrase.text }];
  });

  const remixer = track.version.remixer;
  const remixerNamed = remixer !== null && findPhrase(tokens, remixerTokens(remixer)) >= 0;

  return {
    ...kindOf(facts, track, kindCue, kindMatch?.phrase ?? null),
    title,
    artistInTitle,
    versions,
    remixerNamed,
    rejects,
    official: firstPhrase(cueTokens, OFFICIAL)?.text ?? null,
    teaser: firstPhrase(cueTokens, TEASER)?.text ?? null,
  };
}

function kindOf(
  facts: VideoFacts,
  track: ParsedTrack,
  cue: KindCue | undefined,
  phrase: Phrase | null,
): Pick<VideoReading, 'kind' | 'kindEvidence' | 'stillImage'> {
  const artTrack = artTrackEvidence(facts);
  if (artTrack !== null) {
    return {
      kind: 'art-track',
      kindEvidence: artTrack,
      stillImage: { code: 'art-track', detail: artTrack },
    };
  }
  if (cue !== undefined && phrase !== null) {
    const evidence = `"${phrase.text}"`;
    if (cue === 'audio-only') {
      return {
        kind: 'art-track',
        kindEvidence: evidence,
        stillImage: { code: 'audio-only', detail: evidence },
      };
    }
    return { kind: cue, kindEvidence: evidence, stillImage: null };
  }

  // No word in the title says. A description that credits a director, or a video that runs
  // well past the song, is a video with scenes of its own rather than the song over a picture.
  const credit = firstPhrase(tokensOf(facts.description), VIDEO_CREDITS);
  if (credit !== null) {
    return {
      kind: 'music-video',
      kindEvidence: `description credits "${credit.text}"`,
      stillImage: null,
    };
  }
  const video = facts.durationSeconds;
  const song = track.durationSeconds;
  if (video !== null && video > 0 && song !== null && fitDuration(video, song) === 'intro') {
    return {
      kind: 'music-video',
      kindEvidence: `runs ${clockTime(video - song)} past the song`,
      stillImage: null,
    };
  }
  return { kind: 'other', kindEvidence: null, stillImage: null };
}

function artTrackEvidence(facts: VideoFacts): string | null {
  if (TOPIC_CHANNEL.test(facts.channelTitle.trim())) return `channel "${facts.channelTitle}"`;
  const description = tokensOf(facts.description);
  const start = startsWithPhrase(description, ART_STARTS);
  if (start) return 'description: "Provided to YouTube by"';
  const cue = firstPhrase(description, ART_CUES);
  return cue === null ? null : `description: "${cue.text}"`;
}

/** Finds the song's title in `tokens`, adding where it was to `spans`. */
function matchTitle(
  tokens: readonly string[],
  track: ParsedTrack,
  spans: { start: number; end: number }[],
): VideoReading['title'] {
  const full = tokensOf(track.title);
  const short = tokensOf(track.shortTitle);
  const forms: [TitleLevel, readonly string[], string][] = [
    ['full', full, track.title],
    ['short', short, track.shortTitle],
  ];
  for (const [level, words, text] of forms) {
    const at = findPhrase(tokens, words);
    if (at >= 0) {
      spans.push({ start: at, end: at + words.length });
      return { level, detail: `"${text}"` };
    }
  }

  const coverage = Math.max(wordCoverage(full, tokens), wordCoverage(short, tokens));
  const longest = Math.max(full.length, short.length);
  if (longest >= 2 && coverage >= PARTIAL_COVERAGE) {
    return { level: 'partial', detail: `${Math.round(coverage * 100)}% of "${track.title}"` };
  }
  const compact = full.join('');
  if (compact.length >= MIN_COMPACT_TITLE && tokens.join('').includes(compact)) {
    return { level: 'partial', detail: `"${track.title}" written as one word` };
  }
  return { level: 'none', detail: `the title does not name "${track.title}"` };
}

/**
 * Finds the credited names in `tokens` outside the spans already taken, blanking every mention.
 * Longer names first, so `Simon & Garfunkel` is found before `Simon`.
 */
function matchArtists(
  tokens: readonly string[],
  track: ParsedTrack,
  spans: { start: number; end: number }[],
): string | null {
  const names = creditedNames(track);
  const remaining = mask(tokens, spans);
  const found = new Set<string>();
  const byLength = [...names].sort((a, b) => tokensOf(b).length - tokensOf(a).length);
  for (const name of byLength) {
    const words = tokensOf(name);
    for (const at of findAllPhrases(remaining, words)) {
      spans.push({ start: at, end: at + words.length });
      remaining.fill('', at, at + words.length);
      found.add(name);
    }
  }
  if (found.size === 0) {
    // `BLOK3` for `Blok 3`, `#gölge`: a name written as one word. Blanked words break it up.
    const joined = remaining.map((token) => (token === '' ? '|' : token)).join('');
    for (const name of names) {
      const compact = tokensOf(name).join('');
      if (compact.length >= MIN_COMPACT_NAME && joined.includes(compact)) found.add(name);
    }
  }
  return names.find((name) => found.has(name)) ?? null;
}
