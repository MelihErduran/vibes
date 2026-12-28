/**
 * The buttons at the end of the strip: what shows with this song, and how the window is shown.
 * They are about vibes's own window only; nothing here touches playback (D-020).
 */
import type { ViewState } from '@shared/view';
import { IconButton } from '../icons/IconButton';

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
        <IconButton
          icon="cover"
          word="Cover"
          sentence="Show the cover instead of the video, for this song"
          pressed={cover.on}
          onClick={cover.press}
        />
      )}
      {lyrics !== null && (
        <IconButton
          icon="lyrics"
          word="Lyrics"
          sentence="Show the lyrics, for this song. The video makes room for them if it has to"
          pressed={lyrics.on}
          onClick={lyrics.press}
        />
      )}
      {mode === 'normal' && (
        <>
          <span className="icon-gap" />
          <IconButton
            icon="mini"
            word="Mini"
            sentence="A small window that stays above the others"
            onClick={() => {
              window.vibes.setViewMode('mini');
            }}
          />
          <IconButton
            icon="full"
            word="Full screen"
            onClick={() => {
              window.vibes.setViewMode('full');
            }}
          />
          {manyDisplays && (
            <IconButton
              icon="down"
              word="Choose the display for full screen"
              className="icon-more"
              onClick={() => {
                window.vibes.chooseFullScreenDisplay();
              }}
            />
          )}
        </>
      )}
      {mode === 'mini' && (
        <IconButton
          icon="on-top"
          word="On top"
          sentence="Keep the mini player above other windows"
          pressed={miniOnTop}
          onClick={() => {
            window.vibes.setMiniOnTop(!miniOnTop);
          }}
        />
      )}
      {mode !== 'normal' && (
        <IconButton
          icon={mode === 'full' ? 'exit' : 'back'}
          word={mode === 'full' ? 'Exit' : 'Back'}
          sentence={mode === 'full' ? 'Leave full screen (Esc)' : 'Back to the normal window'}
          onClick={() => {
            window.vibes.setViewMode('normal');
          }}
        />
      )}
    </div>
  );
}
