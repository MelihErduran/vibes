import { isLyricsShiftSeconds, MAX_LYRICS_SHIFT_SECONDS } from '@shared/showing';
import { roundToMs } from '@shared/sync';
import { SecondsField } from '../sync/SecondsField';
import { nudgeLabel } from '../sync/sync-text';

/** In seconds. Plus shows the lyrics later. */
const NUDGE = 0.5;

const TITLE = 'How much later the lyrics show than LRCLIB’s times say, for this song';
const INVALID = `Enter a number of seconds, up to ${String(MAX_LYRICS_SHIFT_SECONDS)} either way`;

interface LyricsTimesProps {
  seconds: number;
  onSet: (seconds: number) => void;
}

/** Moves the times of this song's lyrics: LRCLIB's versions disagree by a second or so (D-048). */
export function LyricsTimes({ seconds, onSet }: LyricsTimesProps) {
  const nudge = (delta: number, title: string) => {
    const next = roundToMs(seconds + delta);
    return (
      <button
        type="button"
        disabled={!isLyricsShiftSeconds(next)}
        title={title}
        aria-label={title}
        onClick={() => {
          onSet(next);
        }}
      >
        {nudgeLabel(delta)}
      </button>
    );
  };
  return (
    <div className="lyrics-times">
      <SecondsField
        label="Lyrics"
        title={TITLE}
        invalidTitle={INVALID}
        seconds={seconds}
        isAllowed={isLyricsShiftSeconds}
        stepper={{
          name: 'Move the lyrics',
          before: nudge(-NUDGE, 'Lyrics are late: show them sooner'),
          after: nudge(NUDGE, 'Lyrics are early: show them later'),
        }}
        onSet={onSet}
      />
    </div>
  );
}
