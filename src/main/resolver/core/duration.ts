/**
 * How a video's length compares with the track's (docs/BRIEF.md, "Resolver", item 4: "music
 * videos may run long (intro/outro); visualizers and lyric videos should be within a few
 * seconds of the track").
 *
 * Two things blur the comparison. Spotify's reported duration is shorter than the catalogue's
 * by the crossfade time when crossfade is on, up to 12 s (docs/DECISIONS.md, D-011), so a
 * video of the same recording can look up to 12 s longer than the track, never shorter. And
 * YouTube says its durations "might differ slightly (for example, by 1 second)" from playback.
 */

/** Spotify's crossfade setting goes up to 12 s, and the reported duration loses all of it (D-011). */
export const CROSSFADE_MAX_S = 12;

/**
 * How far a video of the same audio may stray from the track beyond the crossfade: YouTube's
 * second of rounding, plus the silence at either end that lyric and visualizer uploads often
 * add. Five seconds is "a few" and is still far below any intro worth the name.
 */
export const SAME_AUDIO_SLACK_S = 5;

/**
 * A music video may run this much longer than the song for intros, outros and skits: two
 * minutes, or half the song for a long one. Turkish hip hop videos often open with a spoken
 * scene of 30 to 90 s.
 */
export const INTRO_ALLOWANCE_S = 120;
export const INTRO_ALLOWANCE_RATIO = 0.5;

/**
 * Longer than this many times the song plus a minute is not one song's video, however long its
 * intro: a medley, a full concert, a compilation. (A short film like "Thriller", about 2.3
 * times its song, is penalised as long but not ruled out.)
 */
export const ABSURD_RATIO = 2.5;
export const ABSURD_EXTRA_S = 60;

/** A video at least this long and this many times the song is a loop or a compilation. */
export const LOOP_MIN_S = 20 * 60;
export const LOOP_RATIO = 3;

/**
 * Shorter than half the song is a teaser, a Short or an excerpt. A radio edit of a long album
 * track can be a quarter shorter, so this is well below that.
 */
export const TOO_SHORT_RATIO = 0.5;

/**
 * Live, session and behind-the-scenes clips play loosely and loop if short (docs/BRIEF.md,
 * "Sync engine"), so they may be shorter than the song, but not a minute-long Short.
 */
export const LOOSE_MIN_S = 60;

/**
 * - `same`: the length of this recording, allowing for crossfade and rounding.
 * - `intro`: longer by up to the intro allowance.
 * - `long`: longer still, but not absurd.
 * - `short`: shorter than `same` allows, but at least half the song (an edit).
 * - `too-short`, `absurd`, `loop`: cannot be a video of this song as it plays.
 */
export type DurationFit = 'same' | 'intro' | 'long' | 'short' | 'too-short' | 'absurd' | 'loop';

/** How a video `videoS` long fits a track `trackS` long. Both in seconds, both positive. */
export function fitDuration(videoS: number, trackS: number): DurationFit {
  if (videoS >= LOOP_MIN_S && videoS >= LOOP_RATIO * trackS) return 'loop';
  if (videoS > ABSURD_RATIO * trackS + ABSURD_EXTRA_S) return 'absurd';
  if (videoS < TOO_SHORT_RATIO * trackS) return 'too-short';
  const over = videoS - trackS;
  if (over < -SAME_AUDIO_SLACK_S) return 'short';
  if (over <= CROSSFADE_MAX_S + SAME_AUDIO_SLACK_S) return 'same';
  if (over <= Math.max(INTRO_ALLOWANCE_S, INTRO_ALLOWANCE_RATIO * trackS)) return 'intro';
  return 'long';
}

/** `3:05`, or `1:02:03`: for reason details. */
export function clockTime(seconds: number): string {
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}
