/**
 * Which page this is: the settings window's, the library's or the About window's, by its address, or the main
 * window's, which shows the first-run setup until that is done. The app, and with it the player's frame, is only there
 * afterwards, or while the demo plays (D-070), and then stays, except that it starts again when YouTube's own controls
 * are switched on or off: the player has them, or not, from its creation.
 */
import { ABOUT_HASH } from '@shared/about';
import { SETTINGS_HASH, type AppSettings, type SetupStep } from '@shared/app-settings';
import type { DemoState } from '@shared/demo';
import { LIBRARY_HASH } from '@shared/library';
import { About } from './about/About';
import { App } from './App';
import { Library } from './library/Library';
import { Settings } from './settings/Settings';
import { Setup } from './setup/Setup';
import { useBridgeState } from './useBridgeState';

const get = (): Promise<SetupStep | null> => window.vibes.getSetup();
const onChange = (listener: (step: SetupStep) => void): (() => void) =>
  window.vibes.onSetup(listener);

const getDemo = (): Promise<DemoState> => window.vibes.getDemo();
const onDemo = (listener: (state: DemoState) => void): (() => void) =>
  window.vibes.onDemo(listener);

const getSettings = (): Promise<AppSettings> => window.vibes.getAppSettings();
const onSettings = (listener: (settings: AppSettings) => void): (() => void) =>
  window.vibes.onAppSettings(listener);

export function Root() {
  if (location.hash === `#${SETTINGS_HASH}`) return <Settings />;
  if (location.hash === `#${LIBRARY_HASH}`) return <Library />;
  if (location.hash === `#${ABOUT_HASH}`) return <About />;
  return <MainWindow />;
}

function MainWindow() {
  const step = useBridgeState<SetupStep | null>(null, get, onChange);
  const settings = useBridgeState<AppSettings | null>(null, getSettings, onSettings);
  const demo = useBridgeState<DemoState | null>(null, getDemo, onDemo);
  if (step === null || settings === null || demo === null) return null;
  if (step !== 'done' && !demo.running) return <Setup step={step} />;
  const { youtubeControls, debugPanel, theme } = settings;
  // Only what the player is made with is in the key: a theme changes with the player in place.
  return (
    <App
      key={String(youtubeControls)}
      youtubeControls={youtubeControls}
      debugPanel={debugPanel}
      theme={theme}
      demo={demo.running ? (step === 'done' ? 'app' : 'setup') : null}
    />
  );
}
