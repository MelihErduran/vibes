/**
 * Scores one candidate video for one track, and says why (docs/BRIEF.md, "Resolver", item 4).
 *
 * Pure and deterministic: the same track, candidate and context always give the same result,
 * and the result depends on nothing else. The score is exactly the sum of the reasons' points
 * (`reasons.ts` has every code, its weight and why); a rejection is recorded as a reason too,
 * worth nothing, so the list explains the outcome completely.
 *
 * Two kinds of source change the rules. A pasted link is the user's choice: what the video is
 * (a cover, another song) is noted but rules nothing out, while what YouTube says about playback
 * still does. A curated link (MusicBrainz, TheAudioDB) is an editor's choice: a title that does
 * not name the song is doubted, not ruled out, because titles are stylised in ways the matcher
 * cannot always see.
 */
import type { CandidateSource, MatchReason, VideoKind } from '@shared/match';
import type { Candidate, RejectCode, ScoreContext, ScoredCandidate, VideoFacts } from '../types';
import { judgeChannel } from './channel';
import { classifyVideo, type VideoReading } from './classify';
import { clockTime, fitDuration, LOOP_MIN_S, LOOSE_MIN_S } from './duration';
import {
  ACCEPT_SCORE,
  CONFIDENCE_SCALE,
  PLAYBACK_REJECTS,
  REASONS,
  REJECT_ORDER,
  UNVERIFIED_CONFIDENCE_CAP,
  type ReasonCode,
} from './reasons';
import { parseTrack, type ParsedTrack } from './track';
import type { TrackQuery } from '../types';

/** Sources whose link is an editor's judgement that this video goes with this recording. */
export const CURATED_SOURCES: readonly CandidateSource[] = ['musicbrainz', 'theaudiodb'];

/** YouTube's category id for Music. */
const MUSIC_CATEGORY = '10';

/**
 * Kinds that play loosely (docs/BRIEF.md, "Sync engine"): another performance of the song, so
 * their length need not match, and there is nothing to keep in step with (offset.ts).
 */
export const LOOSE_KINDS: ReadonlySet<VideoKind> = new Set([
  'live',
  'session',
  'behind-the-scenes',
]);

/**
 * Kinds that should be the song itself, to within a few seconds. The first guess at a sync
 * offset (offset.ts) expects these to start with the song.
 */
export const SONG_LENGTH_KINDS: ReadonlySet<VideoKind> = new Set(['lyric-video', 'visualizer']);

const KIND_REASON: Readonly<Record<VideoKind, ReasonCode>> = {
  'music-video': 'kind-music-video',
  visualizer: 'kind-visualizer',
  'lyric-video': 'kind-lyric-video',
  live: 'kind-live',
  session: 'kind-session',
  'behind-the-scenes': 'kind-behind-the-scenes',
  'art-track': 'kind-art-track',
  other: 'kind-other',
};

/** Scores `candidate` for `track`. */
export function scoreCandidate(
  track: TrackQuery,
  candidate: Candidate,
  context: ScoreContext,
): ScoredCandidate {
  return scoreParsed(parseTrack(track), candidate, context);
}

/** The same, for a track already parsed: `rankCandidates` parses once for all candidates. */
export function scoreParsed(
  track: ParsedTrack,
  candidate: Candidate,
  context: ScoreContext,
): ScoredCandidate {
  const sheet = new ScoreSheet(candidate);
  sheet.noteSources();

  const facts = candidate.facts;
  let kind: VideoKind = 'other';
  if (facts === null) {
    sheet.add('no-facts', null);
  } else {
    kind = scoreFacts(sheet, track, facts, context);
  }
  return sheet.finish(candidate.videoId, kind, facts !== null);
}

/** Everything that needs `videos.list`. Returns the video's kind. */
function scoreFacts(
  sheet: ScoreSheet,
  track: ParsedTrack,
  facts: VideoFacts,
  context: ScoreContext,
): VideoKind {
  if (!facts.embeddable) sheet.reject('not-embeddable', null);
  if (facts.ageRestricted) sheet.reject('age-restricted', null);
  if (facts.regionBlocked) sheet.reject('region-blocked', null);
  if (facts.live) sheet.reject('live-broadcast', null);
  if (facts.categoryId === MUSIC_CATEGORY) sheet.add('music-category', null);
  if (facts.licensedContent) sheet.add('licensed-content', null);

  const reading = classifyVideo(facts, track);
  scoreIdentity(sheet, track, facts, reading, context);
  scoreKind(sheet, reading);
  scoreVersion(sheet, track, reading);
  scoreDuration(sheet, track, facts, reading.kind);
  if (reading.teaser !== null) sheet.add('teaser', `"${reading.teaser}"`);
  for (const { code, cue } of reading.rejects) sheet.reject(code, `"${cue}"`);
  return reading.kind;
}

/** Is it this song, by this artist, from someone official? */
function scoreIdentity(
  sheet: ScoreSheet,
  track: ParsedTrack,
  facts: VideoFacts,
  reading: VideoReading,
  context: ScoreContext,
): void {
  const { title } = reading;
  if (title.level === 'full') sheet.add('title-full', title.detail);
  else if (title.level === 'short') sheet.add('title-short', title.detail);
  else if (title.level === 'partial') sheet.add('title-partial', title.detail);
  else if (sheet.curated.length > 0) sheet.add('title-missing', title.detail);
  else sheet.reject('wrong-song', title.detail);

  const channel = judgeChannel(facts, track, context);
  if (channel.code !== null) sheet.add(channel.code, channel.detail);

  const vouched = sheet.pasted || sheet.curated.length > 0;
  if (reading.artistInTitle !== null) {
    sheet.add('artist-in-title', reading.artistInTitle);
  } else if (
    !vouched &&
    !channel.namesArtist &&
    channel.code !== 'official-channel' &&
    track.artists.length + track.featured.length > 0
  ) {
    sheet.add('artist-absent', `"${facts.channelTitle}": ${facts.title}`);
  }

  if (reading.official !== null) sheet.add('official-wording', `"${reading.official}"`);
  const officialChannel = channel.code !== null && channel.code !== 'fan-channel';
  if (!vouched && !officialChannel && reading.official === null) {
    sheet.add('no-official-evidence', null);
  }
}

function scoreKind(sheet: ScoreSheet, reading: VideoReading): void {
  sheet.add(KIND_REASON[reading.kind], reading.kindEvidence);
  if (reading.stillImage !== null) sheet.reject(reading.stillImage.code, reading.stillImage.detail);
}

/** Live, remix, acoustic, instrumental, altered: is it the version that is playing? */
function scoreVersion(sheet: ScoreSheet, track: ParsedTrack, reading: VideoReading): void {
  const wanted = new Set(track.version.flags);
  const shared: string[] = [];
  const extra: string[] = [];
  // Another remix of a remixed track is a wrong version, but not the studio one.
  let anotherRemix = false;
  for (const { flag, cue } of reading.versions) {
    if (wanted.has(flag)) {
      if (flag === 'remix' && track.version.remixer !== null && !reading.remixerNamed) {
        sheet.reject('remix', `another remix than ${track.version.remixer}'s`);
        anotherRemix = true;
      } else {
        shared.push(flag);
      }
      continue;
    }
    switch (flag) {
      case 'remix':
        sheet.reject('remix', `"${cue}"`);
        break;
      case 'instrumental':
        sheet.reject('instrumental', `"${cue}"`);
        break;
      case 'altered':
        sheet.reject('altered-audio', `"${cue}"`);
        break;
      case 'live':
      case 'acoustic':
        extra.push(`${flag} ("${cue}")`);
        break;
    }
  }

  if (shared.length > 0) {
    sheet.add('same-version', shared.join(', '));
  } else if (
    wanted.size > 0 &&
    !anotherRemix &&
    !LOOSE_KINDS.has(reading.kind) &&
    reading.kind !== 'art-track'
  ) {
    sheet.add('studio-for-version', `the track is ${track.version.flags.join(', ')}`);
  }
  if (extra.length > 0) sheet.add('version-for-studio', extra.join(', '));
}

function scoreDuration(
  sheet: ScoreSheet,
  track: ParsedTrack,
  facts: VideoFacts,
  kind: VideoKind,
): void {
  const song = track.durationSeconds;
  const video = facts.durationSeconds;
  // YouTube reports `P0D` for a live broadcast and nothing for an upcoming premiere.
  if (song === null || video === null || video <= 0) {
    sheet.add('duration-unknown', null);
    return;
  }
  const detail = `${clockTime(video)} for ${clockTime(song)}`;
  const fit = fitDuration(video, song);
  const loose = LOOSE_KINDS.has(kind);
  const songLength = SONG_LENGTH_KINDS.has(kind);
  switch (fit) {
    case 'loop':
      sheet.reject('loop', detail);
      return;
    case 'absurd':
      // A loose clip can run long (a documentary-style behind the scenes); short of a loop,
      // its length does not matter.
      if (loose && video < LOOP_MIN_S) sheet.add('duration-intro', `a long clip: ${detail}`);
      else sheet.reject('duration', detail);
      return;
    case 'too-short':
      if (loose && video >= LOOSE_MIN_S) sheet.add('duration-intro', `a short clip: ${detail}`);
      else sheet.reject('duration', detail);
      return;
    case 'same':
      sheet.add('duration-match', detail);
      return;
    case 'short':
      if (songLength) sheet.add('duration-mismatch', detail);
      else if (!loose) sheet.add('duration-short', detail);
      else sheet.add('duration-intro', detail);
      return;
    case 'intro':
    case 'long':
      if (songLength) sheet.add('duration-mismatch', detail);
      else if (fit === 'long' && !loose) sheet.add('duration-long', detail);
      else sheet.add('duration-intro', detail);
      return;
  }
}

/** Collects reasons and rejections for one candidate. */
class ScoreSheet {
  readonly pasted: boolean;
  readonly curated: readonly CandidateSource[];
  private readonly reasons: MatchReason[] = [];
  private readonly rejections = new Map<RejectCode, string | null>();

  constructor(private readonly candidate: Candidate) {
    this.pasted = candidate.sources.includes('pasted');
    this.curated = CURATED_SOURCES.filter((source) => candidate.sources.includes(source));
  }

  add(code: ReasonCode, detail: string | null, points: number = REASONS[code].points): void {
    this.reasons.push({ code, points, detail });
  }

  /**
   * Rules the candidate out, unless the user pasted it and the reason is about what the video
   * is rather than whether it can play. The first detail given for a code is kept.
   */
  reject(code: RejectCode, detail: string | null): void {
    if (this.pasted && !PLAYBACK_REJECTS.has(code)) {
      this.add('pasted-override', detail === null ? code : `${code}: ${detail}`);
      return;
    }
    if (!this.rejections.has(code)) this.rejections.set(code, detail);
  }

  noteSources(): void {
    if (this.pasted) this.add('pasted', null);
    if (this.curated.length > 0) this.add('curated-link', this.curated.join(', '));
    if (this.curated.length > 1) this.add('sources-agree', null);
    const rank = this.candidate.searchRank;
    if (rank !== null) {
      const points = Math.max(0, REASONS['search-rank'].points - rank);
      this.add('search-rank', `#${rank + 1}`, points);
    }
  }

  finish(videoId: string, kind: VideoKind, hasFacts: boolean): ScoredCandidate {
    const rejected = REJECT_ORDER.find((code) => this.rejections.has(code)) ?? null;
    // Rejections lead the list: they matter more than any weight.
    const reasons: MatchReason[] = [
      ...REJECT_ORDER.filter((code) => this.rejections.has(code)).map((code) => ({
        code: `reject-${code}`,
        points: 0,
        detail: this.rejections.get(code) ?? null,
      })),
      ...this.reasons,
    ];
    const score = reasons.reduce((sum, reason) => sum + reason.points, 0);
    return {
      videoId,
      kind,
      score,
      confidence: confidenceOf(score, rejected, hasFacts),
      rejected,
      reasons,
    };
  }
}

/** See CONFIDENCE_SCALE. Rounded to three places, so it reads cleanly and compares exactly. */
export function confidenceOf(
  score: number,
  rejected: RejectCode | null,
  hasFacts: boolean,
): number {
  if (rejected !== null) return 0;
  const logistic = 1 / (1 + Math.exp(-(score - ACCEPT_SCORE) / CONFIDENCE_SCALE));
  const capped = hasFacts ? logistic : Math.min(logistic, UNVERIFIED_CONFIDENCE_CAP);
  return Math.round(capped * 1000) / 1000;
}
