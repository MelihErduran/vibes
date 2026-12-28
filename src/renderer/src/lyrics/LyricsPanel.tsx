/**
 * The lyrics, in a panel of their own beside the player or the cover, never over the player. The
 * panel is as high as the window allows, and the text in it fades out at both ends.
 * With times, the line being sung is bright and kept in the middle; without, it is a text to
 * scroll. It can be scrolled by hand either way: the next line brings a timed text back.
 */
import { useEffect, useRef } from 'react';
import type { Lyrics, TimedLine } from '@shared/lyrics';
import type { ClockAnchor } from '@shared/now-playing';
import { useCurrentLine } from './useCurrentLine';

export interface LyricsPanelProps {
  lyrics: Lyrics;
  anchor: ClockAnchor;
  /** How much later than its time a line shows: the output latency and the user's shift. */
  delaySeconds: number;
}

export function LyricsPanel({ lyrics, anchor, delaySeconds }: LyricsPanelProps) {
  switch (lyrics.status) {
    case 'synced':
      return <SyncedLyrics lines={lyrics.lines} anchor={anchor} delaySeconds={delaySeconds} />;
    case 'plain':
      return (
        <section className="lyrics" data-synced="false" aria-label="Lyrics">
          <div className="lyrics-text">
            {lyrics.lines.map((line, index) => (
              <p key={index} className="lyrics-line">
                {line}
              </p>
            ))}
          </div>
        </section>
      );
    case 'none':
      return null;
  }
}

interface SyncedLyricsProps {
  lines: readonly TimedLine[];
  anchor: ClockAnchor;
  delaySeconds: number;
}

function SyncedLyrics({ lines, anchor, delaySeconds }: SyncedLyricsProps) {
  const current = useCurrentLine(lines, anchor, delaySeconds);
  const text = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const box = text.current;
    const line = box?.children[Math.max(0, current)];
    if (!box || !(line instanceof HTMLElement)) return;
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    box.scrollTo({
      top: line.offsetTop + line.offsetHeight / 2 - box.clientHeight / 2,
      behavior: still ? 'instant' : 'smooth',
    });
  }, [current, lines]);

  return (
    <section className="lyrics" data-synced="true" aria-label="Lyrics">
      <div ref={text} className="lyrics-text">
        {lines.map((line, index) => (
          <p
            key={index}
            className="lyrics-line"
            data-past={index < current}
            aria-current={index === current}
          >
            {line.text === '' ? '♪' : line.text}
          </p>
        ))}
      </div>
    </section>
  );
}
