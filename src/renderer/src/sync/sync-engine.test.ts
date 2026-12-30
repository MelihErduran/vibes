import { describe, expect, it } from 'vitest';
import type { ClockEventInfo, NowPlayingSnapshot } from '@shared/now-playing';
import type { HostCommand, HostStatus } from '@shared/player-protocol';
import {
  initialSyncState,
  stepSync,
  type SyncInput,
  type SyncReason,
  type SyncState,
  type SyncStep,
  type SyncTarget,
} from './sync-engine';
import {
  ANSWER_WAIT_MS,
  COLD_LOAD_LAG_MS,
  DRIFT_PATIENCE_MS,
  EFFECT_FALLBACK_MS,
  END_MARGIN_S,
  ENDED_IGNORE_MS,
  FOLLOW_UP_MS,
  INITIAL_LOAD_LAG_MS,
  INITIAL_SEEK_LAG_MS,
  MAX_LOAD_RETRIES,
  MAX_SEEK_LAG_MS,
  MAX_SPEED_SHIFT_MS,
  MIN_CORRECTION_GAP_MS,
  MISMATCH_GRACE_MS,
  NUDGE_DEBOUNCE_MS,
  NUDGE_MAX_WAIT_MS,
  PLAY_AFTER_SEEK_LAG_MS,
  REENTRY_MARGIN_S,
  RESEND_MS,
  SLEEP_GAP_MS,
  SONG_SETTLE_MS,
  SPEED_LAG_MS,
  SPEED_SETTLE_MS,
  SPEED_STEP,
  WAKE_GRACE_MS,
} from './sync-tuning';

// ---- A rig that plays the host's part by hand ----------------------------------------------

/** Any fixed wall-clock time will do. */
const T0 = Date.UTC(2026, 11, 15, 20);
const URI = 'spotify:track:0TestTrack000000000000a';
const VIDEO = 'VIDEO000001';
const OTHER = 'VIDEO000002';

function song(position: number, playing = true, atMs = 0, event?: ClockEventInfo['type']) {
  const snapshot: NowPlayingSnapshot = {
    playback: {
      status: 'track',
      track: {
        uri: URI,
        kind: 'track',
        name: 'Song',
        artist: 'Artist',
        album: 'Album',
        albumArtist: 'Artist',
        durationSeconds: 200,
        artworkUrl: null,
      },
      anchor: { position, at: T0 + atMs, playing },
    },
    lastEvent: event === undefined ? null : { type: event, at: T0 + atMs },
  };
  return snapshot;
}

const NO_SONG: NowPlayingSnapshot = {
  playback: { status: 'idle', reason: 'no-track' },
  lastEvent: null,
};

const TARGET: SyncTarget = {
  trackUri: URI,
  videoId: VIDEO,
  offsetSeconds: 0,
  durationSeconds: 240,
  loose: false,
};

type Sent = HostCommand & { seq: number; reason: SyncReason; atMs: number };

class Rig {
  state: SyncState;
  input: SyncInput;
  last: SyncStep | null = null;
  readonly sent: Sent[] = [];

  constructor(patch: Partial<SyncInput> = {}, state: SyncState = initialSyncState) {
    this.state = state;
    this.input = {
      nowMs: T0,
      ready: true,
      onScreen: true,
      target: TARGET,
      nowPlaying: song(60),
      outputLatencySeconds: 0,
      status: null,
      failed: false,
      ...patch,
    };
  }

  get nowMs(): number {
    return this.input.nowMs - T0;
  }

  step(patch: Partial<SyncInput> = {}): SyncStep {
    this.input = { ...this.input, ...patch };
    const result = stepSync(this.state, this.input);
    this.state = result.state;
    this.last = result;
    if (result.command) {
      this.sent.push({
        ...result.command.command,
        seq: result.command.seq,
        reason: result.command.reason,
        atMs: this.nowMs,
      });
    }
    return result;
  }

  at(ms: number, patch: Partial<SyncInput> = {}): SyncStep {
    return this.step({ ...patch, nowMs: T0 + ms });
  }

  /** The host reports, at `ms`, after the engine's latest command unless told otherwise. */
  report(ms: number, patch: Partial<HostStatus> = {}): SyncStep {
    const status: HostStatus = {
      seq: this.state.seq,
      state: 'playing',
      videoTime: this.should(ms),
      duration: 240,
      muted: true,
      sampledAt: T0 + ms,
      ...patch,
    };
    return this.at(ms, { status });
  }

  /** Where the video should be at `ms`, by the song and target the engine has now. */
  should(ms: number): number {
    const { playback } = this.input.nowPlaying;
    const target = this.input.target;
    if (playback.status !== 'track' || target === null) return 0;
    const { anchor } = playback;
    const song = anchor.position + (anchor.playing ? (T0 + ms - anchor.at) / 1000 : 0);
    return song + target.offsetSeconds - this.input.outputLatencySeconds;
  }

  /** The player plays from `fromMs` to `toMs`, `driftMs` off, reporting every 250 ms. */
  plays(fromMs: number, toMs: number, driftMs = 0): SyncStep | null {
    let result: SyncStep | null = null;
    for (let ms = fromMs; ms <= toMs; ms += 250) {
      result = this.report(ms, { videoTime: this.should(ms) + driftMs / 1000 });
    }
    return result;
  }

  /** Loads, goes through `buffering`, and plays in step until `untilMs`: locked. */
  locked(untilMs = 3000, driftMs = 0): this {
    this.at(0);
    this.report(60, { state: 'buffering' });
    this.plays(400, untilMs, driftMs);
    return this;
  }

  commands(type?: HostCommand['type']): Sent[] {
    return type === undefined ? this.sent : this.sent.filter((sent) => sent.type === type);
  }

  lastCommand(): Sent | undefined {
    return this.sent.at(-1);
  }
}

// ---- The tests -----------------------------------------------------------------------------

describe('without a song or a video for it', () => {
  it('sends nothing until the host is ready', () => {
    const rig = new Rig({ ready: false });
    expect(rig.step()).toMatchObject({ command: null, phase: 'idle' });
  });

  it('sends nothing with nothing loaded', () => {
    expect(new Rig({ target: null }).step()).toMatchObject({ command: null, phase: 'idle' });
    expect(new Rig({ nowPlaying: NO_SONG }).step()).toMatchObject({ command: null });
  });

  it('stops a loaded video when its target goes, once', () => {
    const rig = new Rig().locked();
    expect(rig.at(3100, { target: null }).command?.command).toEqual({ type: 'stop' });
    expect(rig.at(3100).command).toBeNull();
    expect(rig.report(3200, { state: 'unstarted' }).command).toBeNull();
  });

  it('stops a player found playing with no song, and again once a second while it plays on', () => {
    const rig = new Rig({ nowPlaying: NO_SONG });
    expect(rig.report(0, { videoTime: 30 }).command?.command).toEqual({ type: 'stop' });
    expect(rig.report(500, { videoTime: 30.5 }).command).toBeNull();
    expect(rig.report(RESEND_MS, { videoTime: 31 }).command?.command).toEqual({ type: 'stop' });
  });

  it('waits a moment for a target of another track, then stops the video', () => {
    const rig = new Rig().locked();
    const elsewhere = { ...TARGET, trackUri: 'spotify:track:other' };
    expect(rig.at(3100, { target: elsewhere })).toMatchObject({
      command: null,
      phase: 'idle',
      wakeAtMs: T0 + 3100 + MISMATCH_GRACE_MS,
    });
    expect(rig.at(3100 + MISMATCH_GRACE_MS).command?.command).toEqual({ type: 'stop' });
  });

  it('sends nothing for a video that failed, and loads the next one', () => {
    const rig = new Rig().locked();
    expect(rig.at(3100, { failed: true })).toMatchObject({ command: null, phase: 'failed' });
    const next = rig.at(3200, { target: { ...TARGET, videoId: OTHER } });
    expect(next.command?.command).toMatchObject({ type: 'load', videoId: OTHER });
  });
});

describe('loading', () => {
  it('loads at once, aimed ahead by the cold lag first and the warm lag after', () => {
    const rig = new Rig();
    const first = rig.at(0).command?.command;
    expect(first).toEqual({
      type: 'load',
      videoId: VIDEO,
      startSeconds: 60 + COLD_LOAD_LAG_MS / 1000,
    });
    rig.at(100, { target: null });
    const second = rig.at(200, { target: TARGET }).command?.command;
    expect(second).toMatchObject({ startSeconds: 60.2 + INITIAL_LOAD_LAG_MS / 1000 });
  });

  it('never loads off screen', () => {
    expect(new Rig({ onScreen: false }).step()).toMatchObject({
      command: null,
      phase: 'off-screen',
    });
  });

  it('believes no report until the player has shown a loading state', () => {
    const rig = new Rig().locked(3000);
    rig.at(3000, { target: { ...TARGET, videoId: OTHER } });
    // The old video, still reported as playing, then the spurious pause after every load.
    rig.report(3010, { videoTime: 12 });
    rig.report(3020, { state: 'paused', videoTime: 12 });
    rig.report(3270, { videoTime: 12.25 });
    expect(rig.last).toMatchObject({ phase: 'loading', driftMs: null });
    rig.report(3300, { state: 'buffering' });
    rig.plays(3500, 4500);
    expect(rig.last).toMatchObject({ phase: 'locked', driftMs: 0 });
  });

  it('believes a playing report a second after the load, if no state in between was seen', () => {
    const rig = new Rig();
    rig.at(0);
    rig.plays(500, 750);
    expect(rig.last?.phase).toBe('loading');
    rig.plays(EFFECT_FALLBACK_MS, EFFECT_FALLBACK_MS + 500);
    expect(rig.last?.phase).toBe('locked');
  });
});

describe('a load that YouTube does not answer (D-081)', () => {
  /** The player as it then is: buffering at 0, with no length, and no error. */
  const SILENT = { state: 'buffering', videoTime: 0, duration: 0 } as const;

  /** Reports the player so, every 250 ms. */
  function silent(rig: Rig, fromMs: number, toMs: number, patch: Partial<HostStatus> = {}): void {
    for (let ms = fromMs; ms <= toMs; ms += 250) rig.report(ms, { ...SILENT, ...patch });
  }

  it('is sent again after ANSWER_WAIT_MS, from where the song is by then', () => {
    const rig = new Rig();
    rig.at(0);
    silent(rig, 100, 7850);
    expect(rig.sent).toHaveLength(1);
    // Asked for even if no report should come.
    expect(rig.last?.wakeAtMs).toBe(T0 + 100 + ANSWER_WAIT_MS);
    const again = rig.at(100 + ANSWER_WAIT_MS);
    expect(again).toMatchObject({ phase: 'loading', command: { reason: 'stalled' } });
    expect(again.command?.command).toEqual({
      type: 'load',
      videoId: VIDEO,
      startSeconds: 60 + (100 + ANSWER_WAIT_MS + INITIAL_LOAD_LAG_MS) / 1000,
    });
    rig.report(8200, { state: 'buffering' });
    rig.plays(8500, 9500);
    expect(rig.last?.phase).toBe('locked');
    expect(rig.commands('load')).toHaveLength(2);
  });

  it('is sent again MAX_LOAD_RETRIES times, each wait twice the last, and then never', () => {
    const rig = new Rig();
    rig.at(0);
    silent(rig, 0, 170_000);
    const at = rig.commands('load').map((sent) => sent.atMs);
    expect(at).toHaveLength(1 + MAX_LOAD_RETRIES);
    const waits = at.slice(1).map((ms, i) => ms - (at[i] ?? 0));
    expect(waits).toEqual(waits.map((_, i) => ANSWER_WAIT_MS * 2 ** i));
    expect(rig.sent).toHaveLength(at.length);
  });

  it('is told from one that is answered by the length of the video', () => {
    const rig = new Rig();
    rig.at(0);
    silent(rig, 100, 5100);
    // The answer came late, and the video itself is slow to come.
    silent(rig, 5350, 60_000, { duration: 240 });
    expect(rig.commands('load')).toHaveLength(1);
  });

  it('is waited for only while the video should play, and from the start each time', () => {
    const waits: ((rig: Rig, on: boolean, ms: number) => void)[] = [
      (rig, on, ms) => rig.at(ms, { onScreen: on }),
      (rig, on, ms) => rig.at(ms, { nowPlaying: song(60 + ms / 1000, on, ms) }),
    ];
    for (const setPlaying of waits) {
      const rig = new Rig();
      rig.at(0);
      silent(rig, 100, 7100);
      setPlaying(rig, false, 7200);
      silent(rig, 7300, 40_000, { state: 'unstarted' });
      setPlaying(rig, true, 40_100);
      silent(rig, 40_200, 48_000, { state: 'unstarted' });
      expect(rig.commands('load')).toHaveLength(1);
      silent(rig, 48_250, 48_500, { state: 'unstarted' });
      expect(rig.commands('load')).toHaveLength(2);
    }
  });

  it('is not sent again for a video the player gave an error for', () => {
    const rig = new Rig();
    rig.at(0);
    silent(rig, 100, 2100);
    rig.at(2200, { failed: true });
    silent(rig, 2350, 30_000);
    expect(rig.commands('load')).toHaveLength(1);
  });

  it('is not sent again the moment the Mac wakes', () => {
    const rig = new Rig();
    rig.at(0);
    silent(rig, 100, 3100);
    const wake = 3100 + 600_000;
    rig.at(wake, { nowPlaying: song(63, true, wake) });
    silent(rig, wake + 100, wake + ANSWER_WAIT_MS - 250);
    expect(rig.commands('load')).toHaveLength(1);
    silent(rig, wake + ANSWER_WAIT_MS, wake + ANSWER_WAIT_MS + 250);
    expect(rig.commands('load')).toHaveLength(2);
  });
});

describe('off screen', () => {
  it('pauses at once, and again once a second while the player plays on', () => {
    const rig = new Rig().locked();
    expect(rig.at(3100, { onScreen: false }).command).toMatchObject({
      command: { type: 'pause' },
      reason: 'off-screen',
    });
    expect(rig.report(3300).command).toBeNull();
    expect(rig.report(3100 + RESEND_MS).command?.command).toEqual({ type: 'pause' });
    expect(rig.report(3100 + RESEND_MS + 250, { state: 'paused' }).command).toBeNull();
  });

  it('comes back with a play and, the song having moved on, a seek at once', () => {
    const rig = new Rig().locked();
    rig.at(3100, { onScreen: false });
    rig.report(3300, { state: 'paused', videoTime: rig.should(3110) });
    const play = rig.at(8000, { onScreen: true });
    expect(play.command).toMatchObject({ command: { type: 'play' }, reason: 'on-screen' });
    expect(play.wakeAtMs).toBe(T0 + 8000 + FOLLOW_UP_MS);
    const seek = rig.at(8000 + FOLLOW_UP_MS).command;
    expect(seek?.reason).toBe('on-screen');
    expect(seek?.command).toEqual({
      type: 'seek',
      seconds: rig.should(8000 + FOLLOW_UP_MS) + INITIAL_SEEK_LAG_MS / 1000,
    });
  });

  it('comes back at once after a long spell off screen, when reports were throttled', () => {
    const rig = new Rig().locked();
    rig.at(3100, { onScreen: false });
    rig.report(3300, { state: 'paused', videoTime: rig.should(3110) });
    rig.report(33_300, { state: 'paused', videoTime: rig.should(3110) });
    expect(rig.at(40_000, { onScreen: true }).command?.command).toEqual({ type: 'play' });
  });

  it('comes back with a play alone when the video is where it should be', () => {
    const rig = new Rig().locked();
    rig.at(3100, { onScreen: false });
    rig.report(3160, { state: 'paused', videoTime: rig.should(3110) });
    expect(rig.at(3170, { onScreen: true }).command?.command).toEqual({ type: 'play' });
    expect(rig.last?.wakeAtMs).not.toBe(T0 + 3170 + FOLLOW_UP_MS);
    expect(rig.at(3170 + FOLLOW_UP_MS).command).toBeNull();
  });
});

describe('the song paused', () => {
  it('lets a video loaded for a paused song play once, then pauses it and puts it right', () => {
    const rig = new Rig({ nowPlaying: song(60, false) });
    expect(rig.at(0).command?.command).toEqual({ type: 'load', videoId: VIDEO, startSeconds: 60 });
    rig.report(50, { state: 'buffering', videoTime: 60 });
    expect(rig.last?.command).toBeNull(); // a pause now would leave the player black (M3)
    expect(rig.report(320, { videoTime: 60.02 }).command?.command).toEqual({ type: 'pause' });
    rig.report(340, { state: 'paused', videoTime: 60.04 });
    expect(rig.last?.command).toBeNull(); // within 50 ms of the pause: may be stale
    expect(rig.report(570, { state: 'paused', videoTime: 60.32 }).command).toMatchObject({
      command: { type: 'seek', seconds: 60 },
      reason: 'song-paused',
    });
    expect(rig.report(820, { state: 'paused', videoTime: 60.01 })).toMatchObject({
      command: null,
      phase: 'paused',
      driftMs: 10,
    });
  });

  it('pauses with the song, then seeks once to the paused frame however it lands', () => {
    const rig = new Rig().locked();
    expect(rig.at(3300, { nowPlaying: song(63, false, 3300, 'pause') }).command).toMatchObject({
      command: { type: 'pause' },
      reason: 'song-paused',
    });
    expect(rig.report(3550, { state: 'paused', videoTime: 63.3 }).command?.command).toEqual({
      type: 'seek',
      seconds: 63,
    });
    // A seek while paused reads right only 11 to 40 ms later (M3): until then, no drift.
    expect(rig.report(3570, { state: 'paused', videoTime: 63.3 })).toMatchObject({
      command: null,
      driftMs: null,
    });
    expect(rig.report(3800, { state: 'paused', videoTime: 63.15 }).command).toBeNull();
    // A scrub while paused is a new position: one more seek, at once.
    expect(rig.at(4000, { nowPlaying: song(70, false, 4000) }).command?.command).toEqual({
      type: 'seek',
      seconds: 70,
    });
    expect(rig.report(4250, { state: 'paused', videoTime: 70.2 }).command).toBeNull();
  });

  it('resumes with the song at once, with no seek when the paused frame is right', () => {
    const rig = new Rig().locked();
    rig.at(3300, { nowPlaying: song(63, false, 3300, 'pause') });
    for (let ms = 3550; ms < 6000; ms += 250) rig.report(ms, { state: 'paused', videoTime: 63.02 });
    const play = rig.at(6000, { nowPlaying: song(63, true, 6000, 'play') });
    expect(play.command).toMatchObject({ command: { type: 'play' }, reason: 'song-resumed' });
    expect(rig.at(6000 + FOLLOW_UP_MS).command).toBeNull();
  });

  it('takes the video along at once when Spotify resumes past its paused position', () => {
    const rig = new Rig().locked();
    rig.at(3300, { nowPlaying: song(63, false, 3300, 'pause') });
    for (let ms = 3550; ms < 6000; ms += 250) rig.report(ms, { state: 'paused', videoTime: 63 });
    // The first reading after the play: 400 ms on, and 15 ms old (D-053).
    const nowPlaying = song(63.4, true, 6000, 'play');
    expect(rig.at(6015, { nowPlaying }).command?.command).toEqual({ type: 'play' });
    expect(rig.at(6015 + FOLLOW_UP_MS).command?.command).toEqual({
      type: 'seek',
      seconds: 63.4 + (15 + FOLLOW_UP_MS + INITIAL_SEEK_LAG_MS) / 1000,
    });
  });

  it('blames the anchor for as much as it can have run ahead since the play, and no more', () => {
    // The video is let play `lateMs` after the event (the window was off screen until then).
    const seeks = (lateMs: number, gapS: number): number => {
      const rig = new Rig().locked();
      rig.at(3300, { nowPlaying: song(63, false, 3300, 'pause') });
      for (let ms = 3550; ms < 6000; ms += 250) rig.report(ms, { state: 'paused', videoTime: 63 });
      rig.at(5900, { onScreen: false });
      rig.at(6000, { nowPlaying: song(63, true, 6000, 'play') });
      rig.report(6000 + lateMs - 5, { state: 'paused', videoTime: 63 + lateMs / 1000 - gapS });
      const before = rig.commands('seek').length;
      rig.at(6000 + lateMs, { onScreen: true });
      rig.at(6000 + lateMs + FOLLOW_UP_MS);
      return rig.commands('seek').length - before;
    };
    expect(seeks(300, 0.38)).toBe(0);
    expect(seeks(300, 0.42)).toBe(1);
    expect(seeks(600, 0.44)).toBe(0);
    expect(seeks(600, 0.46)).toBe(1);
    expect(seeks(SONG_SETTLE_MS + 50, 0.12)).toBe(1);
  });
});

describe('song events', () => {
  it('follows a seek in the song at once, aimed ahead by the seek lag', () => {
    const rig = new Rig().locked();
    const seek = rig.at(3100, { nowPlaying: song(150, true, 3100, 'seek') }).command;
    expect(seek).toMatchObject({
      command: { type: 'seek', seconds: 150 + INITIAL_SEEK_LAG_MS / 1000 },
      reason: 'song-seeked',
    });
    expect(rig.at(3100).command).toBeNull();
  });

  it('judges a seek only by reports from after the player has buffered and played again', () => {
    const rig = new Rig().locked(3000);
    rig.at(3100, { nowPlaying: song(150, true, 1100, 'seek') });
    // For up to 20 ms the player still reports itself as it was before the seek (M3).
    rig.report(3105, { videoTime: 63.105 });
    rig.report(3115, { videoTime: 63.115 });
    rig.report(3120, { state: 'buffering', videoTime: 152.07 });
    rig.plays(3400, 6000);
    expect(rig.commands('seek')).toHaveLength(1);
    expect(rig.last).toMatchObject({ phase: 'locked', driftMs: 0 });
  });

  it('corrects nothing in the half second after a play, seek or track event', () => {
    for (const event of ['play', 'seek', 'track'] as const) {
      const rig = new Rig({ nowPlaying: song(60, true, 0, event) }).locked(1000, 2000);
      rig.commands().length = 0;
      rig.plays(1000, SONG_SETTLE_MS - 50, 2000);
      expect(rig.commands('seek'), event).toEqual([]);
    }
  });
});

describe('the drift loop', () => {
  it('leaves a drift within the tolerance alone, and reports it', () => {
    const rig = new Rig().locked(20_000, 90);
    expect(rig.last).toMatchObject({ phase: 'locked', driftMs: 90 });
    expect(rig.commands('seek')).toEqual([]);
  });

  it('ignores one wild report: it judges the median', () => {
    const rig = new Rig().locked(3000);
    rig.report(3250, { videoTime: rig.should(3250) + 3 });
    rig.plays(3500, 6000);
    expect(rig.commands('seek')).toEqual([]);
  });

  it('corrects a drift just over the tolerance only once it has lasted', () => {
    const rig = new Rig().locked(1500);
    rig.plays(1750, 1750 + DRIFT_PATIENCE_MS - 500, 120);
    expect(rig.commands()).toHaveLength(1);
    rig.plays(1750 + DRIFT_PATIENCE_MS - 250, 1750 + DRIFT_PATIENCE_MS + 500, 120);
    expect(rig.lastCommand()).toMatchObject({ type: 'speed', reason: 'drift' });
  });

  it('corrects what a play left as soon as the anchor has settled, then is patient again', () => {
    const rig = new Rig({ nowPlaying: song(60, true, 0, 'play') });
    rig.locked(SONG_SETTLE_MS - 50, 190);
    expect(rig.commands()).toHaveLength(1);
    // The reports from before the anchor settled count, now that it has.
    rig.plays(SONG_SETTLE_MS, SONG_SETTLE_MS + 300, 190);
    expect(rig.lastCommand()).toMatchObject({ type: 'speed', rate: 0.75, reason: 'drift' });
    expect(rig.lastCommand()?.atMs).toBeLessThanOrEqual(SONG_SETTLE_MS + 250);
    // In step again: the next drift has to last before it is chased.
    rig.plays(2250, 6000);
    rig.plays(6250, 6250 + DRIFT_PATIENCE_MS - 500, 120);
    expect(rig.commands()).toHaveLength(2);
  });

  it('seeks where there is too far to go for another speed', () => {
    const rig = new Rig({ nowPlaying: song(60, true, 0, 'play') });
    rig.locked(SONG_SETTLE_MS + 300, MAX_SPEED_SHIFT_MS + 1);
    expect(rig.lastCommand()).toMatchObject({ type: 'seek', reason: 'drift' });
  });

  it('believes no report until a change of speed is over', () => {
    const rig = new Rig().locked(1500);
    let ms = 1750;
    for (; rig.commands('speed').length === 0; ms += 250) rig.plays(ms, ms, -300);
    const sent = rig.lastCommand();
    if (sent?.type !== 'speed') throw new Error('no change of speed');
    expect(sent).toMatchObject({ rate: 1.25, durationMs: (300 + SPEED_LAG_MS) / SPEED_STEP });
    const over = sent.atMs + sent.durationMs + SPEED_SETTLE_MS;
    // Still on its way: neither a drift, nor a reason for another correction.
    expect(rig.plays(sent.atMs + 100, over - 1, -200)).toMatchObject({
      phase: 'settling',
      driftMs: null,
    });
    expect(rig.plays(over, over + 600)).toMatchObject({ phase: 'locked', driftMs: 0 });
    expect(rig.commands()).toHaveLength(2);
  });

  it('seeks a video that takes no notice of the speed, and goes back to it for the next', () => {
    const rig = new Rig().locked(1500);
    rig.plays(1750, 7_500, 150);
    expect(rig.commands().map(({ type }) => type)).toEqual(['load', 'speed', 'seek']);
    expect(rig.state.oneSpeed).toBe(true);
    rig.at(7_600, { target: { ...TARGET, videoId: OTHER } });
    expect(rig.lastCommand()?.type).toBe('load');
    expect(rig.state.oneSpeed).toBe(false);
  });

  it('corrects a drift of more than a second as soon as two reports agree', () => {
    const rig = new Rig().locked(3000);
    rig.report(3250, { state: 'buffering' }); // a stall
    rig.report(5250, { videoTime: rig.should(3250) });
    expect(rig.commands('seek')).toEqual([]);
    const seek = rig.report(5500, { videoTime: rig.should(3500) }).command;
    expect(seek?.command).toEqual({
      type: 'seek',
      seconds: rig.should(5500) + INITIAL_SEEK_LAG_MS / 1000,
    });
  });

  it('waits longer between corrections that do not help, and never less than the minimum', () => {
    const rig = new Rig().locked(3000);
    // The player ignores every seek: it stays two seconds behind whatever it is told.
    let seeks = 0;
    for (let ms = 3250; ms < 60_000; ms += 250) {
      if (rig.commands('seek').length > seeks) {
        seeks = rig.commands('seek').length;
        rig.report(ms - 200, { state: 'buffering' });
      }
      rig.report(ms, { videoTime: rig.should(ms) - 2 });
    }
    const times = rig.commands('seek').map((seek) => seek.atMs);
    const gaps = times.slice(1).map((time, i) => time - (times[i] ?? 0));
    expect(gaps.length).toBeGreaterThan(2);
    expect(gaps.every((gap) => gap >= MIN_CORRECTION_GAP_MS)).toBe(true);
    expect(gaps.at(-1)).toBeGreaterThan(2 * (gaps[0] ?? 0));
  });

  it('learns the seek lag from where its seeks land, within limits, across videos', () => {
    const rig = new Rig().locked(3000);
    // Every seek lands 130 ms behind where it aimed: 60 ms more than the engine expects.
    const aims: number[] = [];
    for (let jump = 0, ms = 3250; jump < 4; jump++, ms += 4000) {
      rig.at(ms, { nowPlaying: song(100 + jump * 20, true, ms - 2000, 'seek') });
      const seek = rig.lastCommand();
      if (seek?.type !== 'seek') throw new Error('expected a seek');
      aims.push(seek.seconds - rig.should(ms));
      rig.report(ms + 50, { state: 'buffering' });
      for (let at = ms + 300; at <= ms + 3500; at += 250) {
        rig.report(at, { videoTime: seek.seconds + (at - ms) / 1000 - 0.13 });
      }
    }
    expect(aims[0]).toBeCloseTo(INITIAL_SEEK_LAG_MS / 1000, 3);
    expect(aims.at(-1)).toBeCloseTo(0.13, 3);
    expect(rig.state.lags.seekMs.every((lag) => lag <= MAX_SEEK_LAG_MS)).toBe(true);
    // What was learnt is the player's, not the video's: it carries over to the next one.
    rig.at(20_000, { target: { ...TARGET, videoId: OTHER } });
    expect(rig.state.lags.seekMs).toHaveLength(4);
  });
});

describe('nudges', () => {
  it('move the video even below the drift tolerance, once the clicks stop', () => {
    const rig = new Rig().locked(3000);
    rig.at(3100, { target: { ...TARGET, offsetSeconds: 0.1 } });
    expect(rig.last?.wakeAtMs).toBe(T0 + 3100 + NUDGE_DEBOUNCE_MS);
    expect(rig.at(3100 + NUDGE_DEBOUNCE_MS - 1).command).toBeNull();
    // 0.1 s to go, and what the change of speed itself costs.
    expect(rig.at(3100 + NUDGE_DEBOUNCE_MS).command).toMatchObject({
      command: { type: 'speed', rate: 1.25, durationMs: (100 + SPEED_LAG_MS) / SPEED_STEP },
      reason: 'offset-changed',
    });
  });

  it('count from where the video is, not from where it should have been', () => {
    const rig = new Rig().locked(3000, 80);
    rig.at(3100, { target: { ...TARGET, offsetSeconds: -0.1 } });
    expect(rig.at(3100 + NUDGE_DEBOUNCE_MS).command?.command).toEqual({
      type: 'speed',
      rate: 0.75,
      durationMs: (180 - SPEED_LAG_MS) / SPEED_STEP,
    });
  });

  it('move the video with a seek where it is far, or where nobody can say how far', () => {
    const far = new Rig().locked(3000);
    far.at(3100, { target: { ...TARGET, offsetSeconds: 1 } });
    expect(far.at(3100 + NUDGE_DEBOUNCE_MS).command).toMatchObject({
      command: { type: 'seek', seconds: far.should(3400) + INITIAL_SEEK_LAG_MS / 1000 },
      reason: 'offset-changed',
    });
    // Right after that seek, before a report has shown where it went.
    far.at(3450, { target: { ...TARGET, offsetSeconds: 1.1 } });
    expect(far.at(3450 + NUDGE_DEBOUNCE_MS).command?.command.type).toBe('seek');
  });

  it('wait for the last change of speed, but not if they are large', () => {
    const start = () => {
      const rig = new Rig().locked(3000);
      rig.at(3100, { target: { ...TARGET, offsetSeconds: 0.1 } });
      rig.at(3400);
      return rig;
    };
    const small = start();
    small.at(3500, { target: { ...TARGET, offsetSeconds: 0.2 } });
    small.plays(3800, 4100, -100);
    expect(small.commands('speed')).toHaveLength(1);
    small.plays(4200, 4200, -100);
    expect(small.commands('speed')).toHaveLength(2);
    expect(small.commands('seek')).toEqual([]);

    const large = start();
    large.at(3500, { target: { ...TARGET, offsetSeconds: 5.1 } });
    expect(large.at(3800).command?.command.type).toBe('seek');
  });

  it('seek a video that took no notice of the speed, however small they are', () => {
    const rig = new Rig().locked(3000);
    rig.at(3100, { target: { ...TARGET, offsetSeconds: 0.1 } });
    rig.plays(3400, 5500, -100);
    expect(rig.commands().map(({ type }) => type)).toEqual(['load', 'speed', 'seek']);
    expect(rig.lastCommand()?.reason).toBe('offset-changed');
  });

  it('end a burst of clicks in one seek, to where the last click put it', () => {
    const rig = new Rig().locked(3000);
    for (let i = 1; i <= 5; i++) {
      rig.at(3000 + i * 150, { target: { ...TARGET, offsetSeconds: i / 10 } });
    }
    rig.plays(3800, 4500);
    expect(rig.commands('seek')).toHaveLength(1);
    expect(rig.commands('seek')[0]).toMatchObject({
      reason: 'offset-changed',
      atMs: 3750 + NUDGE_DEBOUNCE_MS,
    });
  });

  it('move the video at least once a second while the clicks go on', () => {
    const rig = new Rig().locked(3000);
    for (let ms = 3100; ms < 5000; ms += 100) {
      rig.at(ms, { target: { ...TARGET, offsetSeconds: (ms - 3000) / 1000 } });
    }
    expect(rig.commands('seek')[0]?.atMs).toBe(3100 + NUDGE_MAX_WAIT_MS);
  });

  it('leave the drift unsaid while one waits to be carried out', () => {
    const rig = new Rig().locked(3000);
    const nudged = { target: { ...TARGET, offsetSeconds: 1 } };
    expect(rig.at(3100, nudged)).toMatchObject({ phase: 'settling', driftMs: null });
    // Still where the old offset put it, so a second off the new one: not a drift.
    const waiting = rig.report(3250, { videoTime: rig.should(3250) - 1 });
    expect(waiting).toMatchObject({ phase: 'settling', driftMs: null, command: null });
    expect(waiting.wakeAtMs).toBe(T0 + 3100 + NUDGE_DEBOUNCE_MS);
  });

  it('teach nothing about the seek before them, whose outcome was for the old offset', () => {
    const rig = new Rig().locked(3000);
    rig.at(3100, { target: { ...TARGET, offsetSeconds: 1 } });
    const seekAt = 3100 + NUDGE_DEBOUNCE_MS;
    expect(rig.at(seekAt).command?.command.type).toBe('seek');
    rig.report(seekAt + 60, { state: 'buffering' });
    rig.plays(seekAt + 320, seekAt + 570); // two reports: one short of a reading
    // The next click comes just before the third, which is in step with the offset before it.
    rig.at(seekAt + 800, { target: { ...TARGET, offsetSeconds: 1.1 } });
    rig.report(seekAt + 820, { videoTime: rig.should(seekAt + 820) - 0.1 });
    expect(rig.state.lags.seekMs).toEqual([]);
  });

  it('include a change of output latency', () => {
    const rig = new Rig().locked(3000);
    rig.at(3100, { outputLatencySeconds: 0.2 });
    expect(rig.at(3100 + NUDGE_DEBOUNCE_MS).command?.reason).toBe('offset-changed');
  });
});

describe('before the video starts', () => {
  const late = { ...TARGET, offsetSeconds: -5 };

  it('always says when to start it, however the times round', () => {
    for (let ms = 0; ms < 2000; ms++) {
      const target = { ...TARGET, offsetSeconds: -(3 + ms / 1000) };
      const rig = new Rig({ target, nowPlaying: song(ms / 7000) });
      rig.at(0);
      rig.report(50, { state: 'buffering', videoTime: 0 });
      rig.report(900, { videoTime: 0.02 });
      const held = rig.report(1150, { state: 'paused', videoTime: 0.05 });
      expect(held).toMatchObject({ command: null, phase: 'before-start' });
      // Woken when it asked to be, and again if that was a hair too early.
      let step = held;
      for (let woken = 0; step.command === null && woken < 3; woken++) {
        expect(step.wakeAtMs, `offset ${target.offsetSeconds}`).not.toBeNull();
        step = rig.step({ nowMs: step.wakeAtMs ?? 0 });
      }
      expect(step.command?.command).toEqual({ type: 'play' });
    }
  });

  it('loads the first frame, lets it play once, holds it, and starts it on time', () => {
    const rig = new Rig({ target: late, nowPlaying: song(0) });
    expect(rig.at(0)).toMatchObject({
      command: {
        command: { type: 'load', videoId: VIDEO, startSeconds: 0 },
        reason: 'before-start',
      },
      phase: 'before-start',
    });
    rig.report(50, { state: 'buffering', videoTime: 0 });
    expect(rig.report(900, { videoTime: 0.02 }).command?.command).toEqual({ type: 'pause' });
    expect(rig.report(1150, { state: 'paused', videoTime: 0.3 }).command?.command).toEqual({
      type: 'seek',
      seconds: 0,
    });
    const held = rig.report(1400, { state: 'paused', videoTime: 0 });
    expect(held).toMatchObject({ command: null, phase: 'before-start' });
    const startMs = 5000 - PLAY_AFTER_SEEK_LAG_MS;
    expect(held.wakeAtMs).toBe(T0 + startMs);
    expect(rig.at(startMs - 1).command).toBeNull();
    expect(rig.at(startMs).command).toMatchObject({
      command: { type: 'play' },
      reason: 'before-start',
    });
  });

  it('starts a video less than a quarter of a second from its start at once', () => {
    const rig = new Rig({ target: { ...TARGET, offsetSeconds: -0.2 }, nowPlaying: song(0) });
    rig.locked(1000);
    rig.at(1100, { nowPlaying: song(0, true, 1100, 'seek') });
    expect(rig.lastCommand()).toMatchObject({ type: 'seek', seconds: 0 });
  });
});

describe('the end of the video', () => {
  it('is never slept through, however the times round', () => {
    // From a traced run (D-046): at this moment the song is a rounding error short
    // of the end, and the time left rounds to nothing.
    const nowMs = 1_797_388_253_808;
    const playing = song(45.156);
    if (playing.playback.status === 'track') playing.playback.anchor.at = 1_797_388_237_807;
    const target = { ...TARGET, offsetSeconds: 1281.504, durationSeconds: 1343.661 };
    const rig = new Rig({ target, nowPlaying: playing });
    rig.step({ nowMs: nowMs - 5000 });
    const step = rig.step({ nowMs });
    expect(step.wakeAtMs).toBe(nowMs + 1);
    expect(rig.step({ nowMs: nowMs + 1 })).toMatchObject({ phase: 'over' });
  });

  const short: SyncTarget = { ...TARGET, durationSeconds: 70 };

  it('stops END_MARGIN_S before the end, woken for it, and reports over', () => {
    const rig = new Rig({ target: short }).locked(3000);
    const stopAtMs = (70 - END_MARGIN_S - 60) * 1000;
    expect(rig.last?.wakeAtMs).toBe(T0 + stopAtMs);
    rig.plays(3250, stopAtMs - 100);
    expect(rig.at(stopAtMs)).toMatchObject({
      command: { command: { type: 'stop' }, reason: 'over' },
      phase: 'over',
    });
  });

  it('stays over until the song is well back in range, then loads again', () => {
    const rig = new Rig({ target: short }).locked(9200);
    expect(rig.last?.phase).toBe('over');
    rig.at(9100, { nowPlaying: song(70 - END_MARGIN_S - REENTRY_MARGIN_S + 0.5, true, 9100) });
    expect(rig.last).toMatchObject({ command: null, phase: 'over' });
    rig.at(9200, { nowPlaying: song(50, true, 9200, 'seek') });
    expect(rig.last?.command?.command).toMatchObject({ type: 'load', videoId: VIDEO });
  });

  it('takes the duration from a believed playing report only', () => {
    const rig = new Rig({ target: { ...TARGET, durationSeconds: null } });
    rig.at(0);
    rig.report(50, { state: 'buffering', duration: 64 }); // whole seconds, not yet playing
    rig.plays(400, 1000);
    expect(rig.last?.wakeAtMs).toBeCloseTo(T0 + 1000 + (240 - END_MARGIN_S - 61) * 1000);
    rig.report(1250, { duration: 64.3 });
    expect(rig.last?.wakeAtMs).toBeCloseTo(T0 + 1250 + (64.3 - END_MARGIN_S - 61.25) * 1000);
  });

  it('is over when the video ended, and does not load it again', () => {
    const rig = new Rig().locked(3000);
    rig.report(3250, { state: 'ended', videoTime: 63 });
    expect(rig.last).toMatchObject({ phase: 'over', command: { command: { type: 'stop' } } });
    rig.plays(3500, 10_000);
    expect(rig.commands('load')).toHaveLength(1);
  });

  it('ignores an ended that comes just after a command, or before the video played', () => {
    const rig = new Rig().locked(3000);
    rig.at(3100, { nowPlaying: song(230, true, 3100, 'seek') });
    rig.report(3100 + ENDED_IGNORE_MS - 100, { state: 'ended' });
    expect(rig.last?.phase).not.toBe('over');
    const fresh = new Rig();
    fresh.at(0);
    fresh.report(50, { state: 'buffering' });
    fresh.report(800, { state: 'ended' });
    expect(fresh.last?.phase).toBe('loading');
  });

  it('never aims a seek or a load into the last END_MARGIN_S', () => {
    const rig = new Rig({ target: short, nowPlaying: song(68.6) });
    expect(rig.at(0).command?.command).toMatchObject({ startSeconds: 70 - END_MARGIN_S });
  });
});

describe('reports it does not judge', () => {
  it('ignores a report about an earlier command', () => {
    const rig = new Rig().locked(3000);
    rig.at(3100, { onScreen: false });
    rig.at(3200, { onScreen: true });
    rig.report(3500, { seq: 1, videoTime: 99 });
    rig.report(3750, { seq: 1, videoTime: 99.25 });
    rig.report(4000, { seq: 1, videoTime: 99.5 });
    expect(rig.commands('seek').filter((seek) => seek.reason === 'drift')).toEqual([]);
  });

  it('ignores a report sampled far from now', () => {
    const rig = new Rig().locked(3500);
    // An end, sampled 2.5 s before it arrives: from before a sleep, say.
    rig.report(3600, { state: 'ended', sampledAt: T0 + 1100 });
    expect(rig.last).toMatchObject({ phase: 'locked', command: null });
    rig.plays(3750, 4500);
    expect(rig.commands('stop')).toEqual([]);
  });

  it('moves nothing for a moment after the Mac slept', () => {
    const rig = new Rig().locked(3000);
    const wake = 3000 + SLEEP_GAP_MS + 60_000;
    rig.report(wake, { videoTime: 63 }); // the video stood still; the anchor is stale
    expect(rig.last).toMatchObject({
      command: null,
      phase: 'settling',
      wakeAtMs: T0 + wake + WAKE_GRACE_MS,
    });
    rig.at(wake + 100, { nowPlaying: song(63, true, wake + 100) });
    rig.plays(wake + 250, wake + 3000);
    expect(rig.commands('seek')).toEqual([]);
    expect(rig.commands('stop')).toEqual([]);
  });

  it('sends nothing the second time it is given the same input', () => {
    const rig = new Rig().locked(3000);
    rig.at(3100, { onScreen: false });
    expect(rig.step().command).toBeNull();
  });
});
