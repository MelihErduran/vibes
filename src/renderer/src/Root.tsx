/**
 * Which page this is: the settings window's, by its address, or the main window's, which shows
 * the first-run setup until that is done. The app, and with it the player's frame, is only there
 * afterwards, and then stays.
 */
import { SETTINGS_HASH, type SetupStep } from '@shared/app-settings';
import { App } from './App';
import { Settings } from './settings/Settings';
import { Setup } from './setup/Setup';
import { useBridgeState } from './useBridgeState';

const get = (): Promise<SetupStep | null> => window.vibes.getSetup();
const onChange = (listener: (step: SetupStep) => void): (() => void) =>
  window.vibes.onSetup(listener);

export function Root() {
  return location.hash === `#${SETTINGS_HASH}` ? <Settings /> : <MainWindow />;
}

function MainWindow() {
  const step = useBridgeState<SetupStep | null>(null, get, onChange);
  if (step === null) return null;
  return step === 'done' ? <App /> : <Setup step={step} />;
}
