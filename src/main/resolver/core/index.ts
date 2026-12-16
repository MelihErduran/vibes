/**
 * The resolver's pure core (docs/BRIEF.md, "Resolver: finding the right video"): no I/O, no
 * clock, no randomness. Its callers (the sources, the store and the service) bring the data
 * and the time; this decides what to search for, which video is right, and why.
 */
export { classifyVideo, type VideoReading } from './classify';
export { decodeHtmlEntities } from './html';
export { parseIsoDuration } from './iso-duration';
export { FIRST_GUESS_SECONDS, guessOffset, type OffsetGuessInput } from './offset';
export { searchQueries, type SearchQuery } from './queries';
export {
  canSearch,
  canSpendUnits,
  nextPacificMidnight,
  pacificDay,
  quotaStatus,
  recordSearch,
  recordUnits,
  usageOn,
  SEARCHES_PER_DAY,
  SEARCH_MARGIN,
  UNITS_PER_DAY,
  UNIT_MARGIN,
  type QuotaUsage,
} from './quota';
export {
  candidatesToKeep,
  canPlay,
  chooseVideo,
  isAcceptable,
  mergeCandidates,
  rankCandidates,
  KEPT_CANDIDATES,
  type Choice,
  type ChoiceOptions,
} from './rank';
export { ACCEPT_SCORE, REASONS, REASON_CODES, type ReasonCode } from './reasons';
export { LOOSE_KINDS, scoreCandidate } from './score';
export { comparisonForm } from './text';
export { parseTrack, type ParsedTrack } from './track';
export { channelRefFromUrl, videoIdFromUrl, type ChannelRef } from './youtube-url';
