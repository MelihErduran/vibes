/**
 * The buttons at the end of the strip: what shows with this song, and how the window is shown.
 * They are about vibes's own window only; nothing here touches playback (D-020).
 */
import type { ViewState } from '@shared/view';

/** A button that stays down while what it stands for shows. */
export interface Toggle {
  on: boolean;
  press: () => void;
}

export interface ViewButtonsProps {
  view: ViewState;
  /** The cover in place of the video; null without a song. */
  cover: Toggle | null;
  /** Null where pressing it would change nothing (layout.ts). */
  lyrics: Toggle | null;
}

export function ViewButtons({ view, cover, lyrics }: ViewButtonsProps) {
  const { mode, miniOnTop, manyDisplays } = view;
  return (
    <div className="view-buttons" role="group" aria-label="View">
      {mode !== 'mini' && cover !== null && (
        <button
          type="button"
          aria-pressed={cover.on}
          title="Show the cover instead of the video, for this song"
          onClick={cover.press}
        >
          Cover
        </button>
      )}
      {lyrics !== null && (
        <button
          type="button"
          aria-pressed={lyrics.on}
          title="Show the lyrics, for this song. The video makes room for them if it has to"
          onClick={lyrics.press}
        >
          Lyrics
        </button>
      )}
      {mode === 'normal' && (
        <>
          <button
            type="button"
            title="A small window that stays above the others"
            onClick={() => {
              window.vibes.setViewMode('mini');
            }}
          >
            Mini
          </button>
          <button
            type="button"
            onClick={() => {
              window.vibes.setViewMode('full');
            }}
          >
            Full screen
          </button>
          {manyDisplays && (
            <button
              type="button"
              aria-label="Choose the display for full screen"
              title="Choose the display for full screen"
              onClick={() => {
                window.vibes.chooseFullScreenDisplay();
              }}
            >
              ▾
            </button>
          )}
        </>
      )}
      {mode === 'mini' && (
        <button
          type="button"
          aria-pressed={miniOnTop}
          title="Keep the mini player above other windows"
          onClick={() => {
            window.vibes.setMiniOnTop(!miniOnTop);
          }}
        >
          On top
        </button>
      )}
      {mode !== 'normal' && (
        <button
          type="button"
          title={mode === 'full' ? 'Leave full screen (Esc)' : 'Back to the normal window'}
          onClick={() => {
            window.vibes.setViewMode('normal');
          }}
        >
          {mode === 'full' ? 'Exit' : 'Back'}
        </button>
      )}
    </div>
  );
}
