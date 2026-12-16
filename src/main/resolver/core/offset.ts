/**
 * The first guess at a video's sync offset (docs/BRIEF.md, "Sync engine"; src/shared/sync.ts):
 * how many seconds into the video the song's 0:00 lands, before anyone has said.
 *
 * Every guess is 0 s for now. Of the nine fixture picks (D-039), six are 1 to 5 s longer than
 * the song, one is 12 s longer, one 35 s longer and one 53 s shorter, and most of the "4 s
 * longer" is probably the 4 s crossfade of the Mac they were captured on rather than an intro.
 * Nobody has measured yet where the song starts in any of them, so a cleverer guess (an intro as
 * long as the extra length, say) would be made up. Offsets the user sets are stored, and are
 * what a better guess should be tested against.
 *
 * What a guess does say is how far to trust it:
 *
 * - `expected`: a lyric video or a visualizer as long as the song. Those are the record's audio
 *   under pictures, and start with it (the brief: "Lyric videos and visualizers start near
 *   offset 0"). The UI has nothing to ask.
 * - `guess`: everything else. A music video's intro is anyone's guess, and so is any video
 *   whose length is not known (a pasted link with no API key). The UI marks the sync as
 *   unconfirmed until the user says.
 *
 * - `loose`: a live or studio clip, or behind the scenes. It is another performance, at its own
 *   tempo, so no offset would fit (the brief: these "play loosely"). Except when the track is
 *   that version too and as long as the video: then it may well be the same recording.
 *
 * "As long as the song" is what the scorer calls the same length (duration.ts, `fitDuration`):
 * from 5 s shorter to 17 s longer. Twelve of those 17 s are for Spotify's crossfade: with it on,
 * the duration Spotify reports can be short by the crossfade time, up to 12 s in its settings
 * (D-011, D-027), so the same audio can look up to 12 s longer than the song, and nothing here
 * can tell that from a 12 s title card. The other 5 s, either way, are YouTube's rounding and
 * the silence lyric uploads often add. A narrower window would ask about every lyric video for
 * listeners with a long crossfade; a lyric video outside this one has something the song does
 * not (an intro, an outro, a skit), and nobody knows where. Using the scorer's window also means
 * that a lyric video or visualizer the scorer credited with `duration-match` is never asked
 * about.
 *
 * Pure: no I/O and no clock.
 */
import type { VideoKind } from '@shared/match';
import type { VideoOffset } from '@shared/sync';
import { fitDuration } from './duration';
import { LOOSE_KINDS, SONG_LENGTH_KINDS } from './score';

export interface OffsetGuessInput {
  kind: VideoKind;
  /** YouTube's length of the video; null when it is not known. */
  videoDurationSeconds: number | null;
  /** Spotify's length of the track, which crossfade can shorten (D-011). */
  trackDurationSeconds: number;
  /** The scorer found the video to be the track's own special version (`same-version`). */
  sameVersion: boolean;
}

/** Where the song starts in a video nobody has said anything about. */
export const FIRST_GUESS_SECONDS = 0;

export function guessOffset(input: OffsetGuessInput): VideoOffset {
  const { kind, videoDurationSeconds: video, trackDurationSeconds: song } = input;
  const sameLength =
    video !== null &&
    Number.isFinite(video) &&
    video > 0 &&
    Number.isFinite(song) &&
    song > 0 &&
    fitDuration(video, song) === 'same';
  if (LOOSE_KINDS.has(kind) && !(input.sameVersion && sameLength)) {
    return { seconds: FIRST_GUESS_SECONDS, origin: 'loose' };
  }
  return {
    seconds: FIRST_GUESS_SECONDS,
    origin: SONG_LENGTH_KINDS.has(kind) && sameLength ? 'expected' : 'guess',
  };
}
