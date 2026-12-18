/**
 * The demo's buttons at the end of the strip, while it plays (D-070). Like the view's buttons
 * they never touch Spotify: the songs are the demo's own.
 */
import { DEMO_TEXT } from './demo-text';

export interface DemoButtonsProps {
  /** The demo began before the setup was done: ending it goes on with the setup. */
  inSetup: boolean;
}

export function DemoButtons({ inSetup }: DemoButtonsProps) {
  return (
    <div className="view-buttons demo-buttons" role="group" aria-label="Demo">
      <button
        type="button"
        title={DEMO_TEXT.nextTitle}
        onClick={() => {
          window.vibes.nextDemoSong();
        }}
      >
        {DEMO_TEXT.next}
      </button>
      <button
        type="button"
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
