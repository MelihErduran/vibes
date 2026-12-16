/**
 * Keeps songs from being looked up when nothing would come of it. A search for every new song
 * would use up the day's 100 YouTube searches for videos nobody sees:
 *
 * - while the window is away: vibes stays in the menu bar with its window hidden, maybe all day
 *   and from login on (docs/DECISIONS.md, D-056). A song that comes then is held, and looked up
 *   when the window is back;
 * - while the cover is what shows (src/main/showing.ts): then only the lyrics are looked up, and
 *   the video once it is wanted.
 *
 * What was looked up stays: the song that was playing when the window went away keeps its video,
 * and so does one whose cover was chosen after its video was found.
 */
export interface TrackGate<T> {
  /** The song changed; null when there is none. */
  onTrack(track: T | null): void;
  /** The window can be seen again. */
  onBack(): void;
  /** What shows with the song may have changed. */
  onShowing(): void;
  /** A song is waiting for the window. */
  holding(): boolean;
}

export interface TrackGateOptions<T> {
  away: () => boolean;
  /** The cover shows with the song that is playing. */
  cover: () => boolean;
  /** Null: there is no song to find one for. */
  findVideo: (track: T | null) => void;
  findLyrics: (track: T | null) => void;
}

export function createTrackGate<T>(options: TrackGateOptions<T>): TrackGate<T> {
  const { away, cover, findVideo, findLyrics } = options;
  let held: T | null = null;
  /** Passed on, but without looking for its video: its cover shows. */
  let coverOnly: T | null = null;

  function pass(track: T | null): void {
    coverOnly = track !== null && cover() ? track : null;
    findVideo(coverOnly === null ? track : null);
    findLyrics(track);
  }

  return {
    onTrack(track) {
      held = track !== null && away() ? track : null;
      pass(held === null ? track : null);
    },
    onBack() {
      const track = held;
      held = null;
      if (track !== null) pass(track);
    },
    onShowing() {
      if (coverOnly === null || cover()) return;
      const track = coverOnly;
      coverOnly = null;
      findVideo(track);
    },
    holding: () => held !== null,
  };
}
