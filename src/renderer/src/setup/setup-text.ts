/**
 * The words of the first-run setup. The three paragraphs are Melih's (D-054). Pure, so that what
 * is said for each state of Spotify is covered by a test.
 */
import type { Playback } from '@shared/now-playing';
import { describeEmptyState } from '../now-playing/empty-state';

export const SETUP_TEXT = {
  welcome:
    'vibes shows the music video for the song Spotify is playing. The sound stays in Spotify.',
  spotify:
    'macOS will ask if vibes may control Spotify. vibes only reads the song and its position. ' +
    'It never plays, pauses or skips.',
  key: 'Paste your YouTube API key. It is stored encrypted on this Mac. You can also add it later.',
} as const;

export interface SpotifyStepText {
  status: string;
  detail: string;
  /** Vibes reads Spotify: the step is done. */
  connected: boolean;
  /** macOS said no: System Settings is the only way. */
  refused: boolean;
}

export function describeSpotifyStep(playback: Playback, devBuild: boolean): SpotifyStepText {
  const base = { connected: false, refused: false };
  if (playback.status !== 'unavailable') {
    return {
      ...base,
      connected: true,
      status: 'Connected to Spotify',
      detail: 'vibes can read what it is playing.',
    };
  }
  switch (playback.reason) {
    case 'starting':
    case 'source-failed':
      return { ...base, status: 'Waiting for macOS…', detail: 'Choose Allow when it asks.' };
    case 'not-running':
      return {
        ...base,
        status: 'Spotify is not open',
        detail: 'macOS asks once Spotify is open. You can open it now, or go on and do it later.',
      };
    case 'not-authorized': {
      const { title, detail } = describeEmptyState(playback, { devBuild });
      return { ...base, refused: true, status: title, detail };
    }
  }
}
