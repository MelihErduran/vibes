/**
 * The buttons at the end of the strip: how the window is shown, and lyrics beside the video.
 * They are about vibes's own window only; nothing here touches playback (D-020).
 */
import type { ViewState } from '@shared/view';

export interface ViewButtonsProps {
  view: ViewState;
  /** Pressing "Lyrics" would change something (layout.ts). */
  lyricsButton: boolean;
}

export function ViewButtons({ view, lyricsButton }: ViewButtonsProps) {
  const { mode, miniOnTop, lyricsBeside, manyDisplays } = view;
  return (
    <div className="view-buttons" role="group" aria-label="View">
      {lyricsButton && (
        <button
          type="button"
          aria-pressed={lyricsBeside}
          title="Show the lyrics beside the video, which gets smaller"
          onClick={() => {
            window.vibes.setLyricsBeside(!lyricsBeside);
          }}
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
