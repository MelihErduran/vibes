import type { TrackInfo } from '@shared/now-playing';
import { Artwork } from '../art/Artwork';

/** The cover and the song, left of the video where there is room on both sides (an ultrawide). */
export function TrackPanel({ track }: { track: TrackInfo | null }) {
  return (
    <aside className="track-panel">
      {track !== null && (
        <>
          <Artwork url={track.artworkUrl} className="track-panel-art" />
          <p className="track-panel-name">{track.name}</p>
          <p className="track-panel-artist">{track.artist}</p>
        </>
      )}
    </aside>
  );
}
