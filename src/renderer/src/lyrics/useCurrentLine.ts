/**
 * Which line is being sung, from the song clock. Nothing runs between lines: one timer waits for
 * the next one, and none while the song is paused.
 */
import { useEffect, useState } from 'react';
import { lineAt, type TimedLine } from '@shared/lyrics';
import { positionAt, type ClockAnchor } from '@shared/now-playing';

/** A timer may fire a little early; asking again sooner than this would be a busy loop. */
const MIN_WAIT_MS = 15;

/** Milliseconds until the line after `index` begins; null when there is none. */
export function msToNextLine(
  lines: readonly TimedLine[],
  index: number,
  position: number,
): number | null {
  const next = lines[index + 1];
  return next === undefined ? null : Math.max(MIN_WAIT_MS, (next.at - position) * 1000);
}

/**
 * The index of the current line, -1 before the first. The sound reaches the ear
 * `latencySeconds` after Spotify's clock, so the lines wait as long, like the video.
 */
export function useCurrentLine(
  lines: readonly TimedLine[],
  anchor: ClockAnchor,
  latencySeconds: number,
): number {
  const [index, setIndex] = useState(-1);

  useEffect(() => {
    const look = (): void => {
      const position = positionAt(anchor, Date.now()) - latencySeconds;
      const current = lineAt(lines, position);
      setIndex(current);
      const wait = anchor.playing ? msToNextLine(lines, current, position) : null;
      if (wait !== null) timer = setTimeout(look, wait);
    };
    let timer = setTimeout(look, 0);
    return () => {
      clearTimeout(timer);
    };
  }, [lines, anchor, latencySeconds]);

  return index;
}
