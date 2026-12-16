/**
 * Which page this is: the settings window's, by its address, or the main window's, which shows
 * the first-run setup until that is done. The app, and with it the player's frame, is only there
 * afterwards, and then stays, except that it starts again when YouTube's own controls are switched
 * on or off: the player has them, or not, from its creation.
 */
import { SETTINGS_HASH, type AppSettings, type SetupStep } from '@shared/app-settings';
import { App } from './App';
import { Settings } from './settings/Settings';
import { Setup } from './setup/Setup';
import { useBridgeState } from './useBridgeState';

const get = (): Promise<SetupStep | null> => window.vibes.getSetup();
const onChange = (listener: (step: SetupStep) => void): (() => void) =>
  window.vibes.onSetup(listener);

const getSettings = (): Promise<AppSettings> => window.vibes.getAppSettings();
const onSettings = (listener: (settings: AppSettings) => void): (() => void) =>
  window.vibes.onAppSettings(listener);

export function Root() {
  return location.hash === `#${SETTINGS_HASH}` ? <Settings /> : <MainWindow />;
}

function MainWindow() {
  const step = useBridgeState<SetupStep | null>(null, get, onChange);
  const settings = useBridgeState<AppSettings | null>(null, getSettings, onSettings);
  if (step === null || settings === null) return null;
  if (step !== 'done') return <Setup step={step} />;
  const { youtubeControls } = settings;
  return <App key={String(youtubeControls)} youtubeControls={youtubeControls} />;
}
