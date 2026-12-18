/**
 * The first-run setup (src/shared/app-settings.ts): where it stands, that Spotify is not asked
 * anything before it has been explained, and that nothing at all happens before the privacy
 * policy and terms of use are accepted (D-068). macOS puts its "control Spotify" question at the
 * first Apple event, so the now-playing helper starts with the step after the explanation.
 *
 * Stored: "done", and the version of the terms accepted. Leaving halfway starts over, which costs
 * two clicks. Someone who is done but accepted older terms, or none, gets the `terms` step alone.
 */
import { TERMS_VERSION } from '@shared/about';
import type { SetupStep } from '@shared/app-settings';
import type { JsonValue, Store } from './store/store';

/** The key in the store's `settings` table. */
export const SETUP_SETTINGS_KEY = 'setup';
/** The version of the terms the user accepted: a number, `TERMS_VERSION` of its day. */
export const TERMS_SETTINGS_KEY = 'terms';

export interface SetupOptions {
  store: Pick<Store, 'getSetting' | 'setSetting'>;
  /** `skip` for runs that test something else, `show` to see it again, or by what is stored. */
  mode: 'skip' | 'show' | 'stored';
  /** Called once: now if setup is done, or when the user has accepted the terms. */
  startSpotify: () => void;
  onChange: (step: SetupStep) => void;
}

export interface SetupOwner {
  current(): SetupStep;
  /** The terms are accepted: the app may do what they describe. */
  accepted(): boolean;
  /** On to the next step. `from` is the step the user saw, so a double click moves one step. */
  next(from: SetupStep): void;
  /**
   * "Agree and watch a demo" on `from`, the welcome or terms step that shows: the terms are
   * accepted as its Continue would accept them, but the step stays, so that Spotify is asked
   * nothing while the demo runs (D-070). False, and nothing done, if `from` is not that step.
   */
  agreeForDemo(from: SetupStep): boolean;
  /** The demo is over: a step whose terms were accepted for it goes on, as after its Continue. */
  demoEnded(): void;
}

const NEXT: Readonly<Record<SetupStep, SetupStep>> = {
  welcome: 'spotify',
  spotify: 'key',
  key: 'done',
  terms: 'done',
  done: 'done',
};

/** The steps that accept the terms when the user goes on from them. */
const ACCEPTING: ReadonlySet<SetupStep> = new Set(['welcome', 'terms']);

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
  let step = firstStep();
  /** On an accepting step, true once the terms were accepted there for the demo. */
  let agreed = !ACCEPTING.has(step);
  let started = false;
  const start = (): void => {
    if (started) return;
    started = true;
    startSpotify();
  };
  if (step === 'done') start();

  function firstStep(): SetupStep {
    if (mode === 'skip') return 'done';
    if (mode === 'show') return 'welcome';
    if (read(SETUP_SETTINGS_KEY) !== 'done') return 'welcome';
    return read(TERMS_SETTINGS_KEY) === TERMS_VERSION ? 'done' : 'terms';
  }

  function read(key: string): JsonValue | undefined {
    try {
      return store.getSetting(key);
    } catch {
      return undefined;
    }
  }

  function write(key: string, value: JsonValue): void {
    try {
      store.setSetting(key, value);
    } catch {
      // Asked again at the next start.
    }
  }

  function next(from: SetupStep): void {
    if (from !== step || step === 'done') return;
    if (ACCEPTING.has(step)) write(TERMS_SETTINGS_KEY, TERMS_VERSION);
    step = NEXT[step];
    agreed = true;
    if (step === 'spotify' || step === 'done') start();
    if (step === 'done') write(SETUP_SETTINGS_KEY, 'done');
    onChange(step);
  }

  return {
    current: () => step,
    accepted: () => agreed,
    next,
    agreeForDemo(from) {
      if (from !== step || !ACCEPTING.has(step)) return false;
      write(TERMS_SETTINGS_KEY, TERMS_VERSION);
      agreed = true;
      return true;
    },
    demoEnded() {
      if (agreed && ACCEPTING.has(step)) next(step);
    },
  };
}
