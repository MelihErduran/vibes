/**
 * What the now-playing strip says when there is no song to show, one honest message per
 * reason the main process can give (src/shared/now-playing.ts).
 *
 * vibes only reflects what Spotify does and has no controls of its own, so the messages say
 * what is going on and, where the user can fix it, where; they never offer to do it.
 * Pure, so every reason is covered by a test (empty-state.test.ts).
 */
import type { IdleReason, Playback, UnavailableReason } from '@shared/now-playing';

export interface EmptyStateText {
  title: string;
  detail: string;
  /** vibes cannot work until the user does something (as opposed to waiting, or nothing on). */
  needsAction: boolean;
}

export interface EmptyStateOptions {
  /**
   * A development build (`npm run dev`). macOS then ties the Automation permission to the
   * terminal that started Electron, not to vibes (docs/DECISIONS.md, D-013).
   */
  devBuild: boolean;
}

const AUTOMATION_SETTINGS = 'System Settings > Privacy & Security > Automation';

/** Tables keyed by every reason, so a new reason does not compile until it has a message. */
const UNAVAILABLE: Readonly<Record<UnavailableReason, EmptyStateText>> = {
  starting: {
    title: 'Looking for Spotify…',
    detail: 'vibes has just started and has not heard from Spotify yet.',
    needsAction: false,
  },
  'not-running': {
    title: 'Spotify is not running',
    detail: 'vibes follows the Spotify app on this Mac. Open it and play something.',
    needsAction: false,
  },
  'not-authorized': {
    title: 'vibes is not allowed to read Spotify',
    detail: `In ${AUTOMATION_SETTINGS}, turn on Spotify under vibes.`,
    needsAction: true,
  },
  'source-failed': {
    title: 'Reconnecting to Spotify…',
    detail: 'vibes cannot read Spotify reliably at the moment. It keeps trying.',
    needsAction: false,
  },
};

const IDLE: Readonly<Record<IdleReason, EmptyStateText>> = {
  'no-track': {
    title: 'Nothing is playing',
    detail: 'Spotify is open. Play something and it shows up here.',
    needsAction: false,
  },
  ad: {
    title: 'An ad is playing',
    detail: 'vibes waits for the music to come back.',
    needsAction: false,
  },
  episode: {
    title: 'A podcast episode is playing',
    detail: 'vibes only follows music.',
    needsAction: false,
  },
  unsupported: {
    title: 'Spotify is playing something vibes does not follow',
    detail: 'vibes only follows music tracks.',
    needsAction: false,
  },
};

const NOT_AUTHORIZED_IN_DEV: EmptyStateText = {
  ...UNAVAILABLE['not-authorized'],
  detail:
    `In ${AUTOMATION_SETTINGS}, turn on Spotify under the terminal app that started vibes: ` +
    'in development the permission belongs to the terminal, not to vibes.',
};

export function describeEmptyState(
  playback: Exclude<Playback, { status: 'track' }>,
  { devBuild }: EmptyStateOptions,
): EmptyStateText {
  if (playback.status === 'idle') return IDLE[playback.reason];
  if (playback.reason === 'not-authorized' && devBuild) return NOT_AUTHORIZED_IN_DEV;
  return UNAVAILABLE[playback.reason];
}
