/**
 * Which of the match controls apply to what is on screen, and exactly what each would send:
 * the decisions behind MatchControls, kept out of React so they can be tested
 * (match-actions.test.ts).
 *
 * Every action names the track, and where it matters the video, of the match the user is
 * looking at. The UI may be a moment behind the main process, which ignores an action for a
 * track that is no longer playing (src/main/resolver/controller.ts).
 */
import { MAX_UI_TEXT_LENGTH } from '@shared/ipc';
import type { Match } from '@shared/match';
import type { ApiKeyInputProblem } from './match-text';

export interface MatchActions {
  /** The track the controls act on. Null when there is no song: no controls, no pasting. */
  trackUri: string | null;
  /** "Wrong video": while a video is matched. */
  wrongVideo: { trackUri: string; videoId: string } | null;
  /** "Unpin": while the matched video is one the user pinned. */
  unpin: { trackUri: string } | null;
  /** "Try again": while the track has no video. */
  retry: { trackUri: string } | null;
}

export function matchActions(match: Match): MatchActions {
  switch (match.status) {
    case 'none':
      return { trackUri: null, wrongVideo: null, unpin: null, retry: null };
    case 'resolving':
      return { trackUri: match.trackUri, wrongVideo: null, unpin: null, retry: null };
    case 'no-match':
      return {
        trackUri: match.trackUri,
        wrongVideo: null,
        unpin: null,
        retry: { trackUri: match.trackUri },
      };
    case 'matched': {
      const { trackUri, video, pinned } = match;
      return {
        trackUri,
        wrongVideo: { trackUri, videoId: video.videoId },
        unpin: pinned ? { trackUri } : null,
        retry: null,
      };
    }
  }
}

/**
 * What is wrong with a key the user entered, before it is sent: nothing but whitespace, or
 * longer than the main process accepts (it refuses longer text rather than cut it). Null when
 * it can be sent. The key is sent exactly as typed; the main process decides about the rest.
 */
export function checkApiKeyInput(key: string): ApiKeyInputProblem | null {
  if (key.trim() === '') return 'empty';
  if (key.length > MAX_UI_TEXT_LENGTH) return 'too-long';
  return null;
}
