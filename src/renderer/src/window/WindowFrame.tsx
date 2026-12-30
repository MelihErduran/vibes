/**
 * What the windows beside the main one, and the first-run setup in its place, have in common
 * (D-078): the backdrop and the colours of the main window, and a row at the top that stands in
 * for the title bar (src/main/side-window.ts). The page itself is the child, under that row.
 *
 * Its colours follow the song that is playing, as the main window's do. Before the terms are
 * accepted no song is read, so the setup's first screens are plain.
 */
import type { CSSProperties, ReactNode } from 'react';
import type { Theme } from '@shared/theme';
import { Backdrop } from '../art/Backdrop';
import { useWindowColours } from '../art/useWindowColours';
import { useNowPlaying } from '../now-playing/useNowPlaying';

interface WindowFrameProps {
  theme: Theme;
  /** In the title row; none for the setup, whose page has a heading. */
  title?: string;
  children: ReactNode;
}

export function WindowFrame({ theme, title, children }: WindowFrameProps) {
  const { playback } = useNowPlaying();
  const artworkUrl = playback.status === 'track' ? playback.track.artworkUrl : null;
  const { accent, base, cover, glow } = useWindowColours(artworkUrl, theme);
  return (
    <div className="window" style={{ '--accent': accent, '--base': base } as CSSProperties}>
      <Backdrop cover={cover} glow={glow} />
      <header className="title-bar">{title}</header>
      {children}
    </div>
  );
}
