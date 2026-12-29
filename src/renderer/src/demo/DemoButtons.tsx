/**
 * The demo's buttons, before the view's at the end of the strip, while it plays (D-070). Like
 * those they never touch Spotify: the songs are the demo's own.
 */
import { DEMO_TEXT } from './demo-text';

export interface DemoButtonsProps {
  /** The demo began before the setup was done: ending it goes on with the setup. */
  inSetup: boolean;
}

export function DemoButtons({ inSetup }: DemoButtonsProps) {
  return (
    <div className="demo-buttons" role="group" aria-label="Demo">
      <button
        type="button"
        className="text-button"
        title={DEMO_TEXT.nextTitle}
        onClick={() => {
          window.vibes.nextDemoSong();
        }}
      >
        {DEMO_TEXT.next}
      </button>
      <button
        type="button"
        className="text-button"
        title={inSetup ? DEMO_TEXT.endInSetupTitle : DEMO_TEXT.endTitle}
        onClick={() => {
          window.vibes.endDemo();
        }}
      >
        {inSetup ? DEMO_TEXT.endInSetup : DEMO_TEXT.end}
      </button>
    </div>
  );
}
