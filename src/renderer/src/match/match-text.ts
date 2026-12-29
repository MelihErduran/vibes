/**
 * What the window says about the video for the song: the message on the stage when there is
 * no video, the API key's status, why YouTube refused it, today's searches, and the answers to
 * "pin this video", "use this key" and "check it again".
 *
 * One message per state the main process can report (src/shared/match.ts), kept in tables keyed
 * by every value, so a new state does not compile until it has words. Pure, so every state is
 * covered by a test (match-text.test.ts). Like the now-playing strip's empty states, the
 * messages say what is going on and, where the user can do something about it, what.
 */
import type {
  ApiKeyCheck,
  ApiKeyRefusal,
  ApiKeyStatus,
  MatchSnapshot,
  NoMatchReason,
  PinResult,
  QuotaStatus,
  ResolveStage,
  SetApiKeyResult,
} from '@shared/match';
import { formatHourMinute } from '../now-playing/time-format';
import { SYNC_TEXT } from '../sync/sync-text';

export interface MatchMessage {
  title: string;
  detail: string;
  /** vibes cannot find a video until the user does something (gives it a working key). */
  needsAction: boolean;
}

const LOOKING = 'Looking for a video…';

const RESOLVING: Readonly<Record<ResolveStage, string>> = {
  waiting: 'Waiting a moment, in case the song is skipped.',
  'free-sources': 'Asking MusicBrainz, Wikidata and TheAudioDB.',
  search: 'Searching YouTube.',
  details: 'Checking what YouTube says about the videos found.',
};

/** The field is in the drawer, which may be closed: so it names the drawer's button. */
const PASTE_HINT = `To choose one yourself, paste a YouTube link in ${SYNC_TEXT.drawer.label}.`;

/** Every reason but the ones whose words depend on more than the reason. */
const NO_MATCH: Readonly<
  Record<Exclude<NoMatchReason, 'quota' | 'no-api-key' | 'failed'>, MatchMessage>
> = {
  'nothing-found': {
    title: 'No video found for this song',
    detail: `Nothing found looks like its official video. ${PASTE_HINT}`,
    needsAction: false,
  },
  'none-left': {
    title: 'No videos left to try',
    detail: `Every video found for this song was turned down or cannot be played here. ${PASTE_HINT}`,
    needsAction: false,
  },
  offline: {
    title: 'Offline',
    detail: 'vibes could not reach the internet to look for a video.',
    needsAction: false,
  },
};

/**
 * The message to show in place of the player, or null when there is nothing to say: a video
 * is matched (and showing), or there is no song (the now-playing strip says why).
 */
export function describeMatch({ match, quota, apiKey }: MatchSnapshot): MatchMessage | null {
  switch (match.status) {
    case 'none':
    case 'matched':
      return null;
    case 'resolving':
      return { title: LOOKING, detail: RESOLVING[match.stage], needsAction: false };
    case 'no-match':
      switch (match.reason) {
        case 'quota': {
          const when = quota === null ? 'midnight Pacific time' : formatHourMinute(quota.resetsAt);
          return {
            title: 'Today’s YouTube searches are used up',
            detail: `They start again at ${when}. This song is queued until then.`,
            needsAction: false,
          };
        }
        case 'no-api-key':
          return apiKey === 'rejected'
            ? {
                title: 'YouTube refused the API key',
                detail:
                  'The free sources found nothing, and YouTube cannot be searched without a ' +
                  'working key. Check the key, or enter another in Settings.',
                needsAction: true,
              }
            : {
                title: 'No video found without a YouTube API key',
                detail:
                  'The free sources found nothing for this song. With an API key, vibes can ' +
                  'search YouTube too: enter one in Settings.',
                needsAction: true,
              };
        case 'failed':
          return {
            title: 'Could not look for a video',
            detail: match.detail ?? 'Something unexpected went wrong.',
            needsAction: false,
          };
        default:
          return NO_MATCH[match.reason];
      }
  }
}

/** Under the player in the normal window: YouTube named as the video's source (D-068). */
export const VIDEO_SOURCE = 'Video from YouTube';

const API_KEY_STATUS: Readonly<Record<ApiKeyStatus, string>> = {
  missing: 'none',
  present: 'set',
  works: 'works',
  rejected: 'refused by YouTube',
};

/** The key's status, after the words "YouTube API key". The key itself is never shown. */
export function describeApiKeyStatus(status: ApiKeyStatus): string {
  return API_KEY_STATUS[status];
}

type PinRefusal = Extract<PinResult, { ok: false }>['reason'];

const PIN_REFUSALS: Readonly<Record<PinRefusal, string>> = {
  'not-a-video': 'That is not a link to a YouTube video.',
  'track-changed': 'The song changed before the video could be pinned.',
  'not-found': 'YouTube does not know that video, or it is private.',
  'not-playable': 'YouTube does not let that video play here.',
  failed: 'Could not pin the video.',
};

/**
 * Why a pasted link was not pinned. `failed` is the main process's answer when it could not
 * save the pin, and also what the UI says when the request itself went wrong.
 */
export function describePinRefusal(reason: PinRefusal): string {
  return PIN_REFUSALS[reason];
}

/** What can be wrong with a key before it is sent, as `checkApiKeyInput` finds it. */
export type ApiKeyInputProblem = 'empty' | 'too-long';

type SetApiKeyRefusal = Extract<SetApiKeyResult, { ok: false }>['reason'];

const KEY_ANSWERS: Readonly<Record<SetApiKeyRefusal | ApiKeyInputProblem | 'failed', string>> = {
  empty: 'Enter a key first.',
  'too-long': 'Not saved: that is too long to be an API key.',
  'encryption-unavailable': 'Not saved: this Mac offers no encryption to keep it in.',
  'write-failed': 'Not saved: the key could not be written.',
  failed: 'Not saved: something went wrong.',
};

const SAVED_AND: Readonly<Record<ApiKeyCheck, string>> = {
  works: 'Saved. YouTube accepted it.',
  refused: 'Saved, but YouTube refused it.',
  offline: 'Saved. YouTube could not be reached to check it, so it is tried with the next song.',
  'not-checked':
    'Saved. YouTube gave no answer to check it with, so it is tried with the next song.',
};

/** The answer to "use this API key", in words. `failed`: the request itself went wrong. */
export function describeApiKeyAnswer(
  answer: SetApiKeyResult | { ok: false; reason: ApiKeyInputProblem | 'failed' },
): string {
  return answer.ok ? SAVED_AND[answer.check] : KEY_ANSWERS[answer.reason];
}

const CHECKED: Readonly<Record<ApiKeyCheck | 'failed', string>> = {
  works: 'YouTube accepted the key.',
  refused: 'YouTube still refuses it.',
  offline: 'YouTube could not be reached.',
  'not-checked': 'YouTube gave no answer. The key is tried with the next song.',
  failed: 'The key could not be checked.',
};

/** The answer to "check again". `failed`: the request itself went wrong. */
export function describeKeyCheck(check: ApiKeyCheck | 'failed'): string {
  return CHECKED[check];
}

const REFUSALS: Readonly<Record<ApiKeyRefusal, string>> = {
  invalid:
    'YouTube does not know this key, or it has expired. Copy it again from the Credentials ' +
    'page, or make a new one.',
  'api-disabled':
    'The YouTube Data API is not enabled for the key’s project. Enable it, wait a minute, and ' +
    'check again.',
  restricted:
    'The key’s restrictions do not let it use the YouTube Data API. On the Credentials page, ' +
    'let it use YouTube Data API v3, and remove any website or IP address restriction.',
};

/** Why YouTube refused the key, and what fixes it (D-069). */
export function describeApiKeyRefusal(refusal: ApiKeyRefusal): string {
  return REFUSALS[refusal];
}

/**
 * Today's searches, under the key: how many are left of the day's, and when they start again.
 * Null until the store has been read.
 */
export function describeSearchesLeft(quota: QuotaStatus | null): string | null {
  if (quota === null) return null;
  const left = Math.max(0, quota.searchLimit - quota.searchesUsed);
  const when = formatHourMinute(quota.resetsAt);
  return left === 0
    ? `Today’s searches are used up. They start again at ${when}.`
    : `${String(left)} of today’s ${String(quota.searchLimit)} searches left. A new song takes one ` +
        `or two. They start again at ${when}.`;
}
