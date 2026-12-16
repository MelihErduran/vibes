/**
 * The first-run setup (src/shared/app-settings.ts): where it stands, and that Spotify is not
 * asked anything before it has been explained. macOS puts its "control Spotify" question at the
 * first Apple event, so the now-playing helper starts with the step after the explanation.
 *
 * Only "done" is stored: leaving halfway starts over, which costs two clicks.
 */
import type { SetupStep } from '@shared/app-settings';
import type { Store } from './store/store';

/** The key in the store's `settings` table. */
export const SETUP_SETTINGS_KEY = 'setup';

export interface SetupOptions {
  store: Pick<Store, 'getSetting' | 'setSetting'>;
  /** `skip` for runs that test something else, `show` to see it again, or by what is stored. */
  mode: 'skip' | 'show' | 'stored';
  /** Called once: now if setup is done, or when the user has pressed Continue. */
  startSpotify: () => void;
  onChange: (step: SetupStep) => void;
}

export interface SetupOwner {
  current(): SetupStep;
  /** On to the next step. `from` is the step the user saw, so a double click moves one step. */
  next(from: SetupStep): void;
}

const NEXT: Readonly<Record<SetupStep, SetupStep>> = {
  welcome: 'spotify',
  spotify: 'key',
  key: 'done',
  done: 'done',
};

export function setupModeFrom(
  env: Record<string, string | undefined>,
  smoke: boolean,
): SetupOptions['mode'] {
  if (smoke) return 'skip';
  if (env.VIBES_SETUP === 'show') return 'show';
  // The live check, and work on the sync lock: they need the song, and nobody to press Continue.
  return env.VIBES_RESOLVER === undefined ? 'stored' : 'skip';
}

export function createSetup({ store, mode, startSpotify, onChange }: SetupOptions): SetupOwner {
  let step: SetupStep = isDone() ? 'done' : 'welcome';
  if (step === 'done') startSpotify();

  function isDone(): boolean {
    if (mode !== 'stored') return mode === 'skip';
    try {
      return store.getSetting(SETUP_SETTINGS_KEY) === 'done';
    } catch {
      return false;
    }
  }

  return {
    current: () => step,
    next(from) {
      if (from !== step || step === 'done') return;
      step = NEXT[step];
      if (step === 'spotify') startSpotify();
      if (step === 'done') {
        try {
          store.setSetting(SETUP_SETTINGS_KEY, 'done');
        } catch {
          // Asked again at the next start.
        }
      }
      onChange(step);
    },
  };
}
