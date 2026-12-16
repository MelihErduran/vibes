/**
 * What the window says about the sync lock: the message in place of the player once the video
 * has ended. Neutral and short, because the wording is Melih's to change (as the match's is, in
 * match-text.ts). Pure (sync-text.test.ts).
 */
import type { MatchMessage } from '../match/match-text';

/** In place of the player when the song has gone past the end of its video. */
export const VIDEO_OVER: MatchMessage = {
  title: 'The video has ended',
  detail: 'The song plays on in Spotify.',
  needsAction: false,
};
