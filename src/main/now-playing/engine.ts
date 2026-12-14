/**
 * The now-playing engine: runs a NowPlayingSource, hands its readings to the song clock, and
 * keeps the snapshot the UI is sent (src/shared/now-playing.ts).
 *
 * The clock decides what the readings mean; the engine only decides when it sees them, and
 * tells its owner about every change. A new snapshot is made, and `onSnapshot` called, only
 * when the clock's playback changed or it reported an event, so an unchanged reading costs
 * nothing and `current()` returns the same object until there is something new.
 *
 * The one thing the engine adds is time. The macOS source reports `source-failed` the moment
 * its helper is lost, and then restarts it (helper-runner.ts). Passed straight on, every such
 * restart would flash "reconnecting" in the UI and throw away the clock's estimate, even though
 * the next reading, about a second and a half later, shows nothing was lost. The clock cannot
 * tell those apart: it is pure, has no timers, and must take each reading as it comes. The
 * engine can wait, so it holds the failure back for SOURCE_FAILED_GRACE_MS. Any other reading
 * in that time replaces it, and the UI never knew; if none comes, the clock gets the failure
 * as it was reported, dated when it happened.
 *
 * Plain TypeScript, no Electron: tested with a fake source and fake timers.
 */
import { INITIAL_SNAPSHOT, type NowPlayingSnapshot, type Playback } from '@shared/now-playing';
import {
  initialClockState,
  playbackOf,
  step,
  type ClockEvent,
  type ClockState,
} from './song-clock';
import type { NowPlayingSample, NowPlayingSource } from './source';

/**
 * How long a `source-failed` reading is held back. The helper's first restart is reading again
 * after about 1.3 to 1.5 s (a 1 s backoff, then osascript starting up), so this is twice that.
 * A second restart in a row takes about 2.5 s more and is not covered on purpose: a helper that
 * fails twice running is a real problem, and the UI should say so.
 */
export const SOURCE_FAILED_GRACE_MS = 3_000;

export interface NowPlayingEngineOptions {
  source: NowPlayingSource;
  /** Called with every new snapshot, and only when there is a new one. */
  onSnapshot: (snapshot: NowPlayingSnapshot) => void;
  /** Every event the clock reports, before the snapshot it led to. For the trace. */
  onClockEvent?: (event: ClockEvent) => void;
  /** Every reading as it is handed to the clock (not those held back and dropped). For the trace. */
  onSample?: (sample: NowPlayingSample) => void;
}

export interface NowPlayingEngine {
  /**
   * Starts the source. A restart after `stop()` begins again from INITIAL_SNAPSHOT, and sends
   * it through `onSnapshot` if the previous run had sent anything else, so that no UI keeps a
   * track (and a running clock) that the new run knows nothing about. Throws if already started.
   */
  start(): void;
  /** Stops the source and every timer. Nothing is called after this. */
  stop(): void;
  /**
   * The snapshot the UI should have right now: the same object until something changes. After
   * `stop()`, the last one sent.
   */
  current(): NowPlayingSnapshot;
  /** Something is known to have changed: asks the source for a reading now. */
  pollNow(): void;
}

/**
 * May a `source-failed` reading be held back while the clock shows `playback`? Yes while there
 * is something to protect: a track or idle player the clock can keep showing, or the "starting"
 * screen, which would otherwise flash "reconnecting" when the very first helper has to be
 * restarted. Once Spotify is already unreadable for a known reason, the new reason is news and
 * goes straight through.
 */
function mayWaitOut(playback: Playback): boolean {
  return playback.status !== 'unavailable' || playback.reason === 'starting';
}

function isSourceFailure(sample: NowPlayingSample): boolean {
  return sample.kind === 'unavailable' && sample.reason === 'source-failed';
}

export function createNowPlayingEngine(options: NowPlayingEngineOptions): NowPlayingEngine {
  const { source } = options;
  let clock: ClockState = initialClockState;
  let snapshot: NowPlayingSnapshot = INITIAL_SNAPSHOT;
  /**
   * A token for the current run, null while stopped. Readings and timers carry the token of
   * the run they belong to and are ignored once it is over, including when a callback calls
   * `stop()` halfway through a reading.
   */
  let run: symbol | null = null;
  let held: { sample: NowPlayingSample; timer: ReturnType<typeof setTimeout> } | null = null;

  const dropHeld = (): void => {
    if (held !== null) clearTimeout(held.timer);
    held = null;
  };

  /** Hands one reading to the clock and tells the owner what changed. */
  const deliver = (sample: NowPlayingSample, token: symbol): void => {
    options.onSample?.(sample);
    if (run !== token) return;
    const result = step(clock, sample);
    clock = result.state;
    if (!result.changed && result.events.length === 0) return;

    const last = result.events.at(-1);
    snapshot = {
      playback: playbackOf(clock),
      lastEvent: last === undefined ? snapshot.lastEvent : { type: last.type, at: last.at },
    };
    for (const event of result.events) {
      options.onClockEvent?.(event);
      if (run !== token) return;
    }
    options.onSnapshot(snapshot);
  };

  const receive = (sample: NowPlayingSample, token: symbol): void => {
    if (run !== token) return;
    if (isSourceFailure(sample) && mayWaitOut(playbackOf(clock))) {
      // The first failure starts the wait; another one during it neither restarts nor
      // replaces it, so a helper that keeps failing is reported on time.
      if (held === null) {
        const timer = setTimeout(() => {
          const expired = held;
          held = null;
          if (expired !== null && run === token) deliver(expired.sample, token);
        }, SOURCE_FAILED_GRACE_MS);
        held = { sample, timer };
      }
      return;
    }
    // Any other reading means the source is back (or never left): the failure is forgotten.
    dropHeld();
    deliver(sample, token);
  };

  return {
    start() {
      if (run !== null) throw new Error('The now-playing engine is already started');
      const token = Symbol('now-playing run');
      run = token;
      clock = initialClockState;
      if (snapshot !== INITIAL_SNAPSHOT) {
        snapshot = INITIAL_SNAPSHOT;
        options.onSnapshot(snapshot);
        if (run !== token) return;
      }
      source.start((sample) => {
        receive(sample, token);
      });
    },
    stop() {
      if (run === null) return;
      run = null;
      dropHeld();
      source.stop();
    },
    current: () => snapshot,
    pollNow() {
      if (run !== null) source.pollNow();
    },
  };
}
