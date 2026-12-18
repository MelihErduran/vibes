/**
 * What the service accepts from its sources (sources/types.ts). The adapters promise well-formed
 * answers; these checks make sure that one that is not (a bug, a changed API) is skipped rather
 * than stored, shown or crashed on. Anything that does not fit is dropped item by item, and an
 * answer that is not even the right shape counts as an unexpected failure.
 *
 * Pure. Facts are checked with the store's own contract check, so nothing reaches the store
 * that it would refuse.
 */
import { isApiKeyRefusal } from '@shared/match';
import { isVideoId } from '@shared/player-protocol';
import { conforms, VIDEO_FACTS } from '../store/decode';
import type {
  FreeCandidate,
  FreeFindings,
  FreeSourceName,
  SearchHit,
  SourceFailure,
  YouTubeVideosAnswer,
} from './sources/types';
import type { OfficialChannel, VideoFacts } from './types';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function arrayOf(value: unknown): unknown[] {
  return Array.isArray(value) ? (value as unknown[]) : [];
}

const FAILURE_KINDS: ReadonlySet<string> = new Set([
  'offline',
  'busy',
  'quota',
  'key-rejected',
  'invalid-region',
  'unexpected',
  'aborted',
]);

/** A failure as a source reported it, or null if it is not one. */
export function cleanFailure(value: unknown): SourceFailure | null {
  if (!isRecord(value) || typeof value.kind !== 'string' || !FAILURE_KINDS.has(value.kind)) {
    return null;
  }
  switch (value.kind) {
    case 'busy': {
      const after = value.retryAfterMs;
      return {
        kind: 'busy',
        retryAfterMs:
          typeof after === 'number' && Number.isFinite(after) && after >= 0 ? after : null,
      };
    }
    case 'unexpected':
      return { kind: 'unexpected', detail: typeof value.detail === 'string' ? value.detail : '' };
    case 'key-rejected':
      // A refusal without a known reason is still a refusal; "invalid" asks for the key again.
      return { kind: 'key-rejected', why: isApiKeyRefusal(value.why) ? value.why : 'invalid' };
    default:
      return { kind: value.kind } as SourceFailure;
  }
}

/** A source's result: its value still to be checked, or its failure; null if it is neither. */
export function cleanResult(
  value: unknown,
): { ok: true; value: unknown } | { ok: false; failure: SourceFailure } | null {
  if (!isRecord(value)) return null;
  if (value.ok === true && 'value' in value) return { ok: true, value: value.value };
  if (value.ok === false) {
    const failure = cleanFailure(value.failure);
    return failure === null ? null : { ok: false, failure };
  }
  return null;
}

/** Search hits with a valid video id, each id once, ranked as given (or by position). */
export function cleanHits(value: unknown): SearchHit[] | null {
  if (!Array.isArray(value)) return null;
  const seen = new Set<string>();
  const hits: SearchHit[] = [];
  (value as unknown[]).forEach((hit, position) => {
    if (!isRecord(hit) || !isVideoId(hit.videoId) || seen.has(hit.videoId)) return;
    seen.add(hit.videoId);
    const rank = hit.rank;
    hits.push({
      videoId: hit.videoId,
      rank: typeof rank === 'number' && Number.isSafeInteger(rank) && rank >= 0 ? rank : position,
    });
  });
  return hits;
}

/**
 * A `videos.list` answer, kept to the ids that were asked about. Facts that do not fit the
 * contract are dropped; an id neither answered nor listed as missing stays unknown (it is not
 * taken for gone).
 */
export function cleanVideosAnswer(
  value: unknown,
  asked: readonly string[],
): YouTubeVideosAnswer | null {
  if (!isRecord(value) || !Array.isArray(value.facts) || !Array.isArray(value.missing)) return null;
  const wanted = new Set(asked);
  const facts = new Map<string, VideoFacts>();
  for (const item of value.facts as unknown[]) {
    if (conforms<VideoFacts>(item, VIDEO_FACTS) && wanted.has(item.videoId)) {
      facts.set(item.videoId, item);
    }
  }
  const missing = new Set<string>();
  for (const id of value.missing as unknown[]) {
    if (typeof id === 'string' && wanted.has(id) && !facts.has(id)) missing.add(id);
  }
  return { facts: [...facts.values()], missing: [...missing] };
}

const LINK_SOURCES: ReadonlySet<string> = new Set(['theaudiodb', 'musicbrainz']);
const CHANNEL_SOURCES: ReadonlySet<string> = new Set(['theaudiodb', 'musicbrainz', 'wikidata']);
const SOURCE_NAMES: ReadonlySet<string> = CHANNEL_SOURCES;

function cleanCandidate(value: unknown): FreeCandidate | null {
  return isRecord(value) &&
    isVideoId(value.videoId) &&
    typeof value.source === 'string' &&
    LINK_SOURCES.has(value.source)
    ? { videoId: value.videoId, source: value.source as FreeCandidate['source'] }
    : null;
}

function cleanChannel(value: unknown): OfficialChannel | null {
  return isRecord(value) &&
    typeof value.channelId === 'string' &&
    value.channelId !== '' &&
    typeof value.source === 'string' &&
    CHANNEL_SOURCES.has(value.source)
    ? { channelId: value.channelId, source: value.source as OfficialChannel['source'] }
    : null;
}

function cleanSourceFailure(
  value: unknown,
): { source: FreeSourceName; failure: SourceFailure } | null {
  if (!isRecord(value) || typeof value.source !== 'string' || !SOURCE_NAMES.has(value.source)) {
    return null;
  }
  const failure = cleanFailure(value.failure);
  return failure === null ? null : { source: value.source as FreeSourceName, failure };
}

function notNull<T>(value: T | null): value is T {
  return value !== null;
}

/**
 * The free sources' findings so far: what `previous` knew plus what `value` adds. The sources
 * promise that each report contains the one before; adding them up anyway means a report that
 * forgets something cannot make the service forget it too.
 */
export function mergeFindings(previous: FreeFindings, value: unknown): FreeFindings {
  if (!isRecord(value)) return previous;
  const candidates = new Map<string, FreeCandidate>();
  for (const c of [...previous.candidates, ...arrayOf(value.candidates).map(cleanCandidate)]) {
    if (c !== null) candidates.set(`${c.videoId} ${c.source}`, c);
  }
  const channels = new Map<string, OfficialChannel>();
  for (const c of [...previous.channels, ...arrayOf(value.channels).map(cleanChannel)]) {
    if (c !== null) channels.set(`${c.channelId} ${c.source}`, c);
  }
  const complete = previous.complete || value.complete === true;
  return {
    candidates: [...candidates.values()],
    channels: [...channels.values()],
    complete,
    quickAnswered: previous.quickAnswered || value.quickAnswered === true || complete,
    failures: Array.isArray(value.failures)
      ? (value.failures as unknown[]).map(cleanSourceFailure).filter(notNull)
      : previous.failures,
  };
}

/** What a ranking depends on in the findings: which links and channels are known. */
export function findingsSignature(findings: FreeFindings): string {
  return JSON.stringify([
    findings.candidates.map((c) => `${c.videoId} ${c.source}`).sort(),
    findings.channels.map((c) => `${c.channelId} ${c.source}`).sort(),
  ]);
}
