/**
 * The buttons at the end of the strip: the drawer with the video's and the sync's controls, what
 * shows with this song, and how the window is shown. They are about vibes's own window only; nothing here touches playback (D-020).
 */
import type { ViewState } from '@shared/view';
import { IconButton } from '../icons/IconButton';
import { SYNC_TEXT } from '../sync/sync-text';

/** A button that stays down while what it stands for shows. */
export interface Toggle {
  on: boolean;
  press: () => void;
}

/** The button of the drawer over the strip. */
export interface DrawerToggle extends Toggle {
  /** There is something in it to open. */
  enabled: boolean;
  /** The sync is still vibes's guess. A dot says so, and the button's name. */
  unconfirmed: boolean;
}

export interface ViewButtonsProps {
  view: ViewState;
  /** Null where there is no drawer: away from the normal window. */
  drawer: DrawerToggle | null;
  /** The cover in place of the video; null without a song. */
  cover: Toggle | null;
  /** Null where pressing it would change nothing (layout.ts). */
  lyrics: Toggle | null;
}

export function ViewButtons({ view, drawer, cover, lyrics }: ViewButtonsProps) {
  const { mode, miniOnTop, manyDisplays } = view;
  return (
    <div className="view-buttons" role="group" aria-label="View">
      {drawer !== null && (
        <>
          <IconButton
            icon="adjust"
            word={
              drawer.unconfirmed
                ? `${SYNC_TEXT.drawer.label}: ${SYNC_TEXT.unconfirmed.label}`
                : SYNC_TEXT.drawer.label
            }
            sentence={SYNC_TEXT.drawer.title}
            expanded={drawer.on}
            disabled={!drawer.enabled}
            onClick={drawer.press}
          >
            {drawer.unconfirmed && <span className="icon-dot" />}
          </IconButton>
          {cover !== null && <span className="icon-gap" />}
        </>
      )}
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
