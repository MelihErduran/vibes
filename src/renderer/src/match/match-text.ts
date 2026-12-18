/**
 * What the window says about the video for the song: the message on the stage when there is
 * no video, the API key's status, and the answers to "pin this video" and "use this key".
 *
 * One message per state the main process can report (src/shared/match.ts), kept in tables keyed
 * by every value, so a new state does not compile until it has words. Pure, so every state is
 * covered by a test (match-text.test.ts). Like the now-playing strip's empty states, the
 * messages say what is going on and, where the user can do something about it, what.
 */
import type {
  ApiKeyStatus,
  MatchSnapshot,
  NoMatchReason,
  PinResult,
  ResolveStage,
  SetApiKeyResult,
} from '@shared/match';
import { formatHourMinute } from '../now-playing/time-format';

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

const PASTE_HINT = 'To choose one yourself, paste a YouTube link below.';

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

/** At the start of the row under the player while a video shows: YouTube named as its source (D-068). */
export const VIDEO_SOURCE = 'Video from YouTube';

const API_KEY_STATUS: Readonly<Record<ApiKeyStatus, string>> = {
  missing: 'none',
  present: 'set',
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

/** The answer to "use this API key", in words. `failed`: the request itself went wrong. */
export function describeApiKeyAnswer(
  answer: SetApiKeyResult | { ok: false; reason: ApiKeyInputProblem | 'failed' },
): string {
  return answer.ok ? 'Saved.' : KEY_ANSWERS[answer.reason];
}
