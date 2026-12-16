import { isLyricsShiftSeconds, MAX_LYRICS_SHIFT_SECONDS } from '@shared/showing';
import { roundToMs } from '@shared/sync';
import { SecondsField } from '../sync/SecondsField';
import { nudgeLabel } from '../sync/sync-text';

/** The nudges, in seconds. Plus shows the lyrics later. */
const NUDGES = [-0.5, 0.5] as const;

const TITLE = 'How much later the lyrics show than LRCLIB’s times say, for this song';
const INVALID = `Enter a number of seconds, up to ${String(MAX_LYRICS_SHIFT_SECONDS)} either way`;

interface LyricsTimesProps {
  seconds: number;
  onSet: (seconds: number) => void;
}

/** Moves the times of this song's lyrics: LRCLIB's versions disagree by a second or so (D-048). */
export function LyricsTimes({ seconds, onSet }: LyricsTimesProps) {
  return (
    <>
      <SecondsField
        label="Lyrics"
        title={TITLE}
        invalidTitle={INVALID}
        seconds={seconds}
        isAllowed={isLyricsShiftSeconds}
        onSet={onSet}
      />
      <span className="controls-group" role="group" aria-label="Move the lyrics">
        {NUDGES.map((delta) => {
          const next = roundToMs(seconds + delta);
          const title =
            delta < 0 ? 'Lyrics are late: show them sooner' : 'Lyrics are early: show them later';
          return (
            <button
              key={delta}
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
        })}
      </span>
    </>
  );
}
