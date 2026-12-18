/**
 * The words of the first-run setup. The first three paragraphs are Melih's (D-054); the rest are
 * drafts for him to change (D-068, D-069). Pure, so that what is said for each state of Spotify
 * is covered by a test.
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
  /** Before Melih's line on the key: what a key adds, and that it can wait (D-069). */
  withoutKey:
    'vibes works without a key: it shows the cover and the lyrics, and a video where ' +
    'MusicBrainz or TheAudioDB link one. A key lets it search YouTube for the rest.',
  later: 'Later',
  /** Under the welcome: accepting the terms is what its button does (D-068). */
  terms:
    'The videos come from YouTube, in its own player. By going on you agree to YouTube’s ' +
    'Terms of Service and to the privacy policy and terms of use of vibes.',
  /** For someone who finished the setup before these terms, or older ones. */
  termsChanged:
    'vibes has a new privacy policy and terms of use. Read them, and agree to them to go on.',
  agree: 'Agree and continue',
  /** The welcome's other button: the terms too, then the demo before Spotify is asked (D-070). */
  agreeAndDemo: 'Agree and watch a demo',
  /** Under the buttons: what the demo is. */
  demo: 'The demo plays two songs with their videos and lyrics, without Spotify and without sound.',
  privacyLink: 'Privacy policy and terms of use',
  youtubeTermsLink: 'YouTube Terms of Service',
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
