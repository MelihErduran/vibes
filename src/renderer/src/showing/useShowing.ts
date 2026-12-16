/** What shows with the song, as the main process last said (src/shared/showing.ts). */
import { useState } from 'react';
import { coverShows, INITIAL_SHOWING, NO_SONG_OPTIONS, type Showing } from '@shared/showing';
import { useBridgeState } from '../useBridgeState';

const get = (): Promise<Showing> => window.vibes.getShowing();
const onChange = (listener: (showing: Showing) => void): (() => void) =>
  window.vibes.onShowing(listener);

export interface SongShowing {
  /** The choices for the song; none for a song the main process has not spoken of yet. */
  song: Showing['song'];
  coverAlways: boolean;
  /**
   * Whether the cover takes the place of the video that the match names. The news of the next
   * song comes first, then its match, then the song itself: until its match is there, the one
   * before keeps what was decided for it, and a match nothing is known about shows no video.
   */
  coverForMatch: boolean;
}

export function useShowing(trackUri: string | null, matchUri: string | null): SongShowing {
  const showing = useBridgeState(INITIAL_SHOWING, get, onChange);
  const [decided, setDecided] = useState({ uri: matchUri, cover: true });

  const cover = coverShows(showing);
  const speaksOfMatch = matchUri !== null && showing.trackUri === matchUri;
  if (speaksOfMatch && (decided.uri !== matchUri || decided.cover !== cover)) {
    setDecided({ uri: matchUri, cover });
  }

  return {
    song: trackUri !== null && showing.trackUri === trackUri ? showing.song : NO_SONG_OPTIONS,
    coverAlways: showing.coverAlways,
    coverForMatch: speaksOfMatch ? cover : decided.uri !== matchUri || decided.cover,
  };
}
