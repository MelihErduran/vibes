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
import { ABOUT_TEXT } from './about/about-text';
import { App } from './App';
import { Library } from './library/Library';
import { LIBRARY_TEXT } from './library/library-text';
import { Settings } from './settings/Settings';
import { SETTINGS_TEXT } from './settings/settings-text';
import { useAppSettings } from './settings/useAppSettings';
import { Setup } from './setup/Setup';
import { useBridgeState } from './useBridgeState';
import { WindowFrame } from './window/WindowFrame';

const get = (): Promise<SetupStep | null> => window.vibes.getSetup();
const onChange = (listener: (step: SetupStep) => void): (() => void) =>
  window.vibes.onSetup(listener);

const getDemo = (): Promise<DemoState> => window.vibes.getDemo();
const onDemo = (listener: (state: DemoState) => void): (() => void) =>
  window.vibes.onDemo(listener);

export function Root() {
  const settings = useAppSettings();
  if (settings === null) return null;
  const { theme } = settings;
  switch (location.hash) {
    case `#${SETTINGS_HASH}`:
      return (
        <WindowFrame theme={theme} title={SETTINGS_TEXT.title}>
          <Settings settings={settings} />
        </WindowFrame>
      );
    case `#${LIBRARY_HASH}`:
      return (
        <WindowFrame theme={theme} title={LIBRARY_TEXT.title}>
          <Library />
        </WindowFrame>
      );
    case `#${ABOUT_HASH}`:
      return (
        <WindowFrame theme={theme} title={ABOUT_TEXT.title}>
          <About />
        </WindowFrame>
      );
    default:
      return <MainWindow settings={settings} />;
  }
}

function MainWindow({ settings }: { settings: AppSettings }) {
  const step = useBridgeState<SetupStep | null>(null, get, onChange);
  const demo = useBridgeState<DemoState | null>(null, getDemo, onDemo);
  if (step === null || demo === null) return null;
  const { youtubeControls, debugPanel, theme } = settings;
  if (step !== 'done' && !demo.running) {
    return (
      <WindowFrame theme={theme}>
        <Setup step={step} />
      </WindowFrame>
    );
  }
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
