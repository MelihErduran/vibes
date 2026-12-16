/** The lyrics of the song that is playing, as the main process last said (src/shared/lyrics.ts). */
import { INITIAL_LYRICS, NO_LYRICS, type Lyrics, type LyricsSnapshot } from '@shared/lyrics';
import { useBridgeState } from '../useBridgeState';

const get = (): Promise<LyricsSnapshot> => window.vibes.getLyrics();
const onChange = (listener: (lyrics: LyricsSnapshot) => void): (() => void) =>
  window.vibes.onLyrics(listener);

/** For `trackUri` only: the song and its lyrics arrive separately. */
export function useLyrics(trackUri: string | null): Lyrics {
  const snapshot = useBridgeState(INITIAL_LYRICS, get, onChange);
  return trackUri !== null && snapshot.trackUri === trackUri ? snapshot.lyrics : NO_LYRICS;
}
