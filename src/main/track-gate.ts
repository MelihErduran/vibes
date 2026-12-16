/**
 * Keeps songs from being looked up while nobody can be watching. vibes stays in the menu bar with
 * its window hidden, maybe all day and from login on, and a search for every new song would use
 * up the day's 100 YouTube searches for videos nobody sees (docs/DECISIONS.md, D-056).
 *
 * A song that comes while the window is away is held, and looked up when the window is back. The
 * song that was playing when it went away keeps its video: only a new song is held.
 */
export interface TrackGate<T> {
  /** The song changed; null when there is none. */
  onTrack(track: T | null): void;
  /** The window can be seen again. */
  onBack(): void;
  /** A song is waiting for the window. */
  holding(): boolean;
}

export function createTrackGate<T>(
  away: () => boolean,
  pass: (track: T | null) => void,
): TrackGate<T> {
  let held: T | null = null;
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
    holding: () => held !== null,
  };
}
