/**
 * Every number the sync lock (sync-engine.ts) works by, with the measurement behind it. They
 * live here, and only here, so that a new measurement changes one line. The player's numbers
 * come from the M3 measurements of the real player (ten repetitions each, given as median
 * [min, max]; "M3" below) and from D-012 (M0) where M3 did not measure; Spotify's from D-027
 * (the live check). Where a number is a judgement rather than a measurement, it says so.
 * M3 measured on one fast connection: the clamps on what is learnt are wide enough for the
 * slower ones D-012 saw.
 *
 * The simulated player the tests run against keeps its own numbers, in testing.ts.
 */

// ---- The drift loop --------------------------------------------------------------------------

/**
 * Drift up to this is left alone. The number is from when every correction was a seek (since
 * D-064 only those over MAX_SPEED_SHIFT_MS are): the picture jumps, and it lands
 * within about 30 ms either side of where it was aimed (M3: 55 to 95 ms behind for a median of
 * 67), so correcting less than this gains little for a visible jump. D-012 put the cost of a
 * seek at about 80 ms of frozen picture; M3 saw at most a frame. The target is a steady drift
 * under 150 ms (docs/BRIEF.md, acceptance).
 */
export const DRIFT_TOLERANCE_MS = 100;

/** Drift beyond this is corrected at once, as soon as two reports agree on it. */
export const LARGE_DRIFT_MS = 1_000;

/**
 * How long a drift just over the tolerance must last before it is corrected, once the video has
 * been in step since the last song event (until then it is not waited for, D-053: the video
 * started off by that much, and nothing but a seek will change it). The wait shrinks
 * in proportion as the drift grows, to nothing at LARGE_DRIFT_MS. A judgement: long enough that
 * a drift that comes and goes (a stall that the player makes up, a song anchor that is being
 * corrected) is never chased, short enough that 150 ms does not last more than a few seconds.
 */
export const DRIFT_PATIENCE_MS = 2_000;

/**
 * The drift is the median of the last this many reports. The host reports every 250 ms, so
 * five are 1.25 s. getCurrentTime() follows the wall clock within 1.5 ms (D-012), so a median
 * is there for reports that are wrong outright (stale, or read mid-seek), not for noise.
 */
export const DRIFT_WINDOW = 5;

/** Fewer reports than this, since the last command took effect, and the drift is not judged. */
export const MIN_DRIFT_SAMPLES = 3;

/** Reports older than this are dropped: they say nothing about the player now. */
export const SAMPLE_MAX_AGE_MS = 4_000;

/**
 * A playing report whose video time advanced by less than this fraction of the wall-clock time
 * since the one before is frozen: the player is stalled, or an ad plays in front of the video.
 * Its drift is no drift at all, so the reports so far are thrown away.
 */
export const FROZEN_RATE = 0.5;

/**
 * Corrections are at least this far apart. A correction is judged on the reports after it,
 * which takes the 262 to 372 ms the player spends buffering after a seek (M3) and three
 * reports (about 1.1 s in all): a second correction any sooner would be made blind.
 */
export const MIN_CORRECTION_GAP_MS = 2_000;

/**
 * A correction that does not help (it leaves more than half of the drift it corrected, and more
 * than the tolerance) doubles the gap before the next one, up to this. A stalling connection
 * or an ad in front of the video ignores seeks, and seeking it every two seconds would stutter.
 */
export const MAX_CORRECTION_GAP_MS = 16_000;

/** After this long within the tolerance, the gap is back to MIN_CORRECTION_GAP_MS. */
export const QUIET_SPELL_MS = 20_000;

// ---- Moving the video by its speed -----------------------------------------------------------

/**
 * After a seek YouTube shows the title and more over the video for 4 s, even after one of 0.3 s;
 * after a moment at another speed it shows nothing (D-062). So the video is moved by its speed
 * where it has no further to go than this. 400 ms take 1.7 s, the longest that was measured.
 */
export const MAX_SPEED_SHIFT_MS = 400;

/** How far from the normal speed the two speeds used are: 1.25 and 0.75. */
export const SPEED_STEP = 0.25;

/**
 * The video ends up this far behind where the speed alone would take it, whichever way it was
 * moved: 21 [14, 26] ms in 16 trials of 0.2 to 1.6 s on two videos, with no trend (D-064).
 */
export const SPEED_LAG_MS = 21;

/**
 * The player goes on saying `playing` throughout. This long after the speed is back to normal
 * its time is steady again (0 to 280 ms in 15 of the 16 trials), and says where the video is.
 */
export const SPEED_SETTLE_MS = 300;

/**
 * A video that is further off than this afterwards, and by more than half of what it was before,
 * did not follow: some videos (live ones) have one speed only. It is sought from then on.
 */
export const SPEED_MISS_MS = 50;

// ---- What the player's commands take ---------------------------------------------------------
//
// A lag is how far behind an ideal clock the video ends up after a command, which is how far
// ahead the command aims.

/**
 * A seek while playing ends up 67 [55, 95] ms behind for a short jump and 75 [59, 124] ms for
 * a long one (M3; D-012 saw up to 246 ms on another connection). Until the engine has learnt
 * better from its own seeks, it aims this far ahead.
 */
export const INITIAL_SEEK_LAG_MS = 70;

/** A learnt seek lag is kept within these: everything M3 and D-012 saw, and some room. */
export const MIN_SEEK_LAG_MS = 20;
export const MAX_SEEK_LAG_MS = 300;

/**
 * `loadVideoById` is playing 299 [279, 371] ms after it is sent and ends up 280 [251, 367] ms
 * behind (M3; D-012: 271 to 411 ms). Learnt like the seek lag.
 */
export const INITIAL_LOAD_LAG_MS = 280;
export const MIN_LOAD_LAG_MS = 150;
export const MAX_LOAD_LAG_MS = 800;

/**
 * The first load of a run is slower: the player's script has to be fetched and the player
 * built first. In 11 packaged smoke runs it ended up 664 to 795 ms behind, with a median of
 * 694 (D-046). Not learnt: it happens once a run.
 */
export const COLD_LOAD_LAG_MS = 690;

/**
 * A play after a pause ends up -14 [-23, -1] ms behind (M3): on time, so it is not aimed. One
 * after a seek while paused ends up 50 [48, 53] ms behind. A video held at its first frame is
 * started early by the one that fits how it came to be held.
 */
export const PLAY_LAG_MS = 0;
export const PLAY_AFTER_SEEK_LAG_MS = 50;

/** How many of the latest outcomes a learnt lag is the median of. */
export const LAG_WINDOW = 5;

/**
 * An outcome further off than this taught nothing about the lag: the player stalled, or the
 * song's anchor moved under it. It is not learnt from.
 */
export const MAX_LEARNABLE_RESIDUAL_MS = 300;

// ---- Which reports to believe ----------------------------------------------------------------

/**
 * After a seek while playing, a play or a load, the player says `buffering` and comes back to
 * `playing` 262 to 372 ms after the command, every time (M3). While it buffers, the time it
 * reports stands still although the picture moves, and it jumps forward by about 216 ms on the
 * way back. So only a `playing` report that comes after a report of another state, both with
 * the command's number, says where the video is. For up to about 20 ms after a command the
 * reports still show the player as it was, so a `playing` report sooner than this after a
 * command is never one of them.
 */
export const STALE_REPORT_MS = 50;

/** If the state in between was never reported, a `playing` report this long after is believed. */
export const EFFECT_FALLBACK_MS = 1_000;

// ---- A load that YouTube never answers --------------------------------------------------------

/**
 * A load starts with one request for what the video is, and the player has no length for it
 * until the answer is in. If that request is lost, the player says `buffering` (after a seek or
 * a pause, `unstarted`) for good: it gives no error and does not ask again, and no play or seek
 * makes it (D-081). Only another load does, and it is sent after this long without a length.
 * The answer is about 10 KB. It took 0.15 s on a good connection and 3.9 s on one of 50 kbps with
 * 800 ms of delay, too slow for any video. Once it is in, the player asks for what it lacks by
 * itself, again and again, and is left to it however long it buffers.
 */
export const ANSWER_WAIT_MS = 8_000;

/**
 * Each wait after the first is twice as long as the one before (8, 16 and 32 s), and after this
 * many the load is not sent again. A judgement: a connection that drops out is usually back
 * within the minute that makes.
 */
export const MAX_LOAD_RETRIES = 3;

// ---- Spotify's clock -------------------------------------------------------------------------

/**
 * After a play, a seek or a track change, Spotify's position does not move for 75 to 350 ms,
 * so the anchor the UI gets runs ahead by that much until the third reading, about half a
 * second on (D-027). The video follows the event at once, but its drift means nothing until
 * this long after it.
 */
export const SONG_SETTLE_MS = 750;

/**
 * When the video is resumed, it is put right at once if it is further off than this from where
 * it should be. Just after a song event that is more, by as much as the anchor can have run
 * ahead: the time since the event, and never more than the longest the position stood still
 * (D-027). It has to be that narrow: after a plain pause Spotify goes on about 255 ms past where
 * it said it had paused, and moves at once, so its first reading is 395 to 855 ms past the
 * paused frame, and right (D-053). A flat 500 ms here left most of those videos half a second
 * behind until the drift loop came round.
 */
export const RESYNC_TOLERANCE_MS = DRIFT_TOLERANCE_MS;
export const MAX_ANCHOR_LEAD_MS = 350;

/** A song event older than this when it is first seen is history, not news. */
export const EVENT_FRESH_MS = 2_000;

// ---- Nudges ----------------------------------------------------------------------------------

/**
 * A change of offset or latency is carried out once no other has come for this long, so a
 * burst of clicks (100 to 250 ms apart) ends in one seek, to where the last click put it.
 */
export const NUDGE_DEBOUNCE_MS = 300;

/** ...but never later than this after the first, so holding a key down still moves the video. */
export const NUDGE_MAX_WAIT_MS = 1_000;

// ---- The ends of the video -------------------------------------------------------------------

/**
 * The video is stopped this long before the end it reports, so that YouTube's end screen
 * never shows. `ended` comes between 0.08 s before the true end and the end, and the reported
 * duration is good to about a second: whole seconds until the video plays, and in M3 the first
 * video a player was made with said 214 s for a true 213.061 s all its life (M3). The resolver's
 * duration is used too, when it is the shorter.
 */
export const END_MARGIN_S = 1;

/**
 * Once stopped at the end, the video is loaded again only for a song this much further from
 * the end: less is not worth a load, and it keeps the boundary from flapping.
 */
export const REENTRY_MARGIN_S = 1;

/**
 * A seek or load close to the end can bring an `ended` within about 0.3 s, after which the
 * video plays on (M3). An `ended` this soon after a command means nothing.
 */
export const ENDED_IGNORE_MS = 500;

/**
 * A video whose time is less than this away from its first frame is started rather than held:
 * it begins at most this early. Holding it costs a pause, maybe a seek, and a play.
 */
export const HOLD_MIN_S = 0.25;

/** A held video further than this from its first frame is sought back to it. */
export const HOLD_FRAME_TOLERANCE_S = 0.1;

// ---- Keeping the player honest ---------------------------------------------------------------

/**
 * A pause or stop that the player has not obeyed after this long is sent again, at most this
 * often. A pause takes effect in about 10 ms (D-012).
 */
export const RESEND_MS = 1_000;

/** A play that the player has not obeyed after this long is sent again. */
export const PLAY_RESEND_MS = 1_000;

/**
 * The video's track and Spotify's may disagree for this long before the video is stopped. The
 * two snapshots come separately; the match follows a track change within a few milliseconds of
 * IPC, so a second is plenty, and short enough that an old video does not linger.
 */
export const MISMATCH_GRACE_MS = 1_000;

/**
 * A report sampled further than this from now is from before a sleep or a clock change. The
 * host reports every 250 ms.
 */
export const STATUS_SKEW_MS = 2_000;

/**
 * The host reports every 250 ms while it has a video, so a gap this long between two calls on
 * screen means the page was frozen: the Mac slept. The song's anchor is then stale until the main
 * process's first reading (63 to 68 ms after a thaw in D-027, plus the IPC), so for
 * WAKE_GRACE_MS nothing moves the video; pauses and stops still go out.
 */
export const SLEEP_GAP_MS = 5_000;
export const WAKE_GRACE_MS = 1_000;

/**
 * A command that has to follow another at once (a pause after a load, while the song is
 * paused) goes out this much later: time for the caller to post the first, far less than a
 * load takes.
 */
export const FOLLOW_UP_MS = 10;
