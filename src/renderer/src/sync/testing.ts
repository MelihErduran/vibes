/**
 * A simulated YouTube player and a simulated Spotify, for running the sync lock in a closed
 * loop (sync-closed-loop.test.ts): commands go to the player, its reports and the song's
 * snapshots come back, and time passes in 5 ms ticks. Test code only.
 *
 * The player behaves as the real one was measured to (SIM_PLAYER; M3 measurements, D-012
 * where M3 did not measure), with seeded variation: what each command does to the state and
 * the time it reports, and when; the `buffering` with a frozen time after every seek, play and
 * load; reports that still show the old state for up to 20 ms; a spurious `paused` after every
 * load; a load followed by a pause before it plays leaving the player black; `ended` up to
 * 0.08 s early; whole-second durations until the video plays; a load that is never answered, or
 * whose video is slow to come (D-081). Spotify behaves as D-027 says
 * (SIM_SPOTIFY): the anchor runs ahead after a play, seek or track change, a pause is noticed
 * 285 ms late, and so on.
 *
 * Everything the closed-loop tests assert is measured against the truth here (where the
 * picture really is, where the song really is), not against what the engine believes.
 */
import type { ClockAnchor, ClockEventType, NowPlayingSnapshot } from '@shared/now-playing';
import type {
  HostCommand,
  HostStatus,
  NumberedCommand,
  PlayerState,
} from '@shared/player-protocol';

/** The player's numbers, as [min, max] or [min, median, max] in ms unless named otherwise. */
export const SIM_PLAYER = {
  statusIntervalMs: 250,
  /** After a command, reports still show the old state and time (M3: up to about 20 ms). */
  staleMs: [0, 20],
  /** After a load or stop the getters return undefined, so the host's report is dropped (M3). */
  blindMs: [5, 15],
  /** A spurious `paused` fires this long after every load (M3). */
  spuriousPausedMs: [8, 16],
  /** After a seek while playing, a play and a load: `buffering` until `playing` (M3). */
  bufferingMs: [262, 372],
  /** How far behind an ideal clock the video ends up (M3). A seek within 5 s is near. */
  seekNearLagMs: [55, 67, 95],
  seekFarLagMs: [59, 75, 124],
  /** A seek from `ended` (M3). */
  seekFromEndedLagMs: [70, 92, 165],
  /** A play after a plain pause, and after a seek while paused (M3). */
  playLagMs: [-23, -14, -1],
  playAfterPausedSeekLagMs: [48, 50, 53],
  /** A seek while paused: the report shows the new time this much later (M3). */
  pausedSeekReadMs: [11, 16, 40],
  /** A load: `playing` after this long, and the lag (M3). */
  loadPlayingMs: [279, 299, 371],
  loadLagMs: [251, 280, 367],
  /** The first load also builds the player: ready about 0.4 s after the page starts (D-012). */
  coldBuildMs: [400, 450, 550],
  /** A black player (a load paused before it played) plays this soon after `play` (M3). */
  blackPlayMs: 115,
  blackLagMs: [63, 81, 102],
  /** Another speed for a moment leaves it this far behind, whichever way it went (D-064)... */
  speedLagMs: [14, 21, 26],
  /** ...and its time is steady again this long after. It says `playing` throughout. */
  speedSettleMs: [0, 280],
  /** A pause takes effect this soon (D-012). */
  pauseMs: 10,
  /** `ended` comes this long before the true end (M3: 0 to 0.08 s). */
  endedEarlyS: [0, 0.08],
  /** A seek or load this close to the end brings a passing `ended` (M3: within about 0.3 s). */
  transientEndedWithinS: 1.5,
  transientEndedMs: [100, 300],
} as const;

/** Spotify, as the song clock passes it on (D-027). Milliseconds. */
export const SIM_SPOTIFY = {
  /** The real song plays at this rate against the wall clock (D-021: at worst 60 ppm). */
  rate: 1.00006,
  /** After a seek, a track change or a play after a seek, the position stands still this long. */
  stuckMs: [75, 350],
  /** After a plain pause it goes on at once, from this far past where it paused (D-053). */
  resumeAheadS: 0.255,
  /** From the action to the clock event. */
  playNoticeMs: [40, 150],
  pauseNoticeMs: 285,
  seekNoticeMs: [30, 230],
  pausedSeekNoticeMs: [270, 590],
  trackNoticeMs: [70, 80],
  /** The clock re-anchors at the next readings: half the error at the second, none at the third. */
  readingMs: 250,
  /** The anchor is re-sent when it is further than this from the truth (D-021). */
  anchorToleranceMs: 3,
} as const;

/** Mulberry32: a small seeded generator, so every run is the same. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type Range = readonly [number, number] | readonly [number, number, number];

/** A draw from a range: uniform, or half below and half above the median when one is given. */
export function draw(random: () => number, range: Range): number {
  if (range.length === 2) return range[0] + random() * (range[1] - range[0]);
  const [min, middle, max] = range;
  return random() < 0.5 ? min + random() * (middle - min) : middle + random() * (max - middle);
}

// ---- Time ----------------------------------------------------------------------------------

export class Scheduler {
  private queue: { at: number; order: number; run: () => void }[] = [];
  private counter = 0;

  at(at: number, run: () => void): void {
    this.queue.push({ at, order: this.counter++, run });
  }

  /** Runs everything due by `now`, in order, including what those schedule. */
  runUntil(now: number): void {
    for (;;) {
      this.queue.sort((a, b) => a.at - b.at || a.order - b.order);
      const next = this.queue[0];
      if (next === undefined || next.at > now) return;
      this.queue.shift();
      next.run();
    }
  }

  /** Moves everything pending later by `ms`: the whole world slept. */
  shift(ms: number): void {
    for (const item of this.queue) item.at += ms;
  }
}

/** A position that moves at `rate` from `at`. */
export interface Clock {
  time: number;
  at: number;
  rate: number;
}

export function read(clock: Clock, now: number): number {
  return clock.time + (clock.rate * (now - clock.at)) / 1000;
}

// ---- The player ----------------------------------------------------------------------------

export interface PlayerQuirks {
  /** YouTube pauses by itself when the page goes hidden (D-015). Off: the engine must. */
  pausesWhenHidden: boolean;
  /** A seek while playing then stalls for this long (a stalling connection), in ms. */
  stallAfterSeekMs: Range | null;
  /** An ad plays before the first video this long, reporting a frozen time or the ad's own. */
  preRollAd: { ms: number; reports: 'frozen' | 'ad-clock' } | null;
  /** The duration the player reports, if it is wrong (a video that ends before it says). */
  wrongDurationS: number | null;
  /** The video has one speed only, as live ones do: it takes no notice of another. */
  oneSpeed: boolean;
}

/**
 * What the connection does to a load (D-081). `lost`: YouTube's answer to what the video is never
 * comes, and the player says `buffering` without a length until it is loaded again. A number: the
 * answer comes at once, and the video itself only after that many ms more.
 */
export type LoadFate = 'lost' | number;

export const DEFAULT_QUIRKS: PlayerQuirks = {
  pausesWhenHidden: true,
  stallAfterSeekMs: null,
  preRollAd: null,
  wrongDurationS: null,
  oneSpeed: false,
};

/** The host page and the YouTube player in it, as far as the engine can tell them apart. */
export class SimPlayer {
  readonly posts: HostStatus[] = [];
  /** Where the picture really is. */
  picture: Clock = { time: 0, at: 0, rate: 0 };
  state: PlayerState = 'unstarted';
  videoId: string | null = null;
  endScreens = 0;
  seeksPastEnd = 0;
  /** What becomes of the next loads, in order; those after them go well. */
  fates: LoadFate[] = [];

  private exists = false;
  private building = false;
  private pending: { videoId: string; start: number; play: boolean } | null = null;
  private lastSeq = 0;
  private frozenReport: number | null = null;
  private stale: { until: number; state: PlayerState; time: number } | null = null;
  private blindUntil = 0;
  private generation = 0;
  private loading: { start: number; play: boolean } | null = null;
  /** The last load was never answered: nothing but another load does anything. */
  private lost = false;
  private black: { start: number } | null = null;
  private pausedSeek = false;
  /** Told to play from paused, and not playing yet: a seek now is a seek while playing (M3). */
  private resuming = false;
  private playedOnce = false;
  private firstVideo: string | null = null;
  private endEarlyS = 0;
  private ad: { until: number; startedAt: number } | null = null;
  private adDone = false;
  private nextTimerAt: number;
  private stillUntil = 0;
  /** The time the scheduler is running at, for work it starts itself. */
  private scheduledNow = 0;

  constructor(
    private readonly scheduler: Scheduler,
    private readonly random: () => number,
    private readonly durations: ReadonlyMap<string, number>,
    private readonly quirks: PlayerQuirks,
    now: number,
  ) {
    this.nextTimerAt = now + random() * SIM_PLAYER.statusIntervalMs;
  }

  /** The video's true duration. */
  duration(): number {
    return this.videoId === null ? 0 : (this.durations.get(this.videoId) ?? 0);
  }

  /**
   * Whether the picture is moving (an ad counts: something plays). After a seek it moves at
   * once, the lag behind (M3: never frozen for more than about a frame); after a load, a stall
   * or a black start it stands still until `stillUntil`.
   */
  moving(now: number): boolean {
    if (this.ad !== null) return this.state === 'playing';
    return this.picture.rate > 0 && now >= this.stillUntil;
  }

  /** A load has not got as far as playing yet. */
  isLoading(): boolean {
    return this.loading !== null || this.lost;
  }

  /** An ad is playing in front of the video. */
  inAd(): boolean {
    return this.ad !== null;
  }

  receive({ seq, command }: NumberedCommand, now: number): void {
    if (command.type === 'hello') return;
    this.lastSeq = seq;
    this.endSpeed(now);
    this.stale = { until: now + draw(this.random, SIM_PLAYER.staleMs), ...this.reported(now) };
    if (!this.exists) {
      this.whileBuilding(command, now);
      return;
    }
    this.carryOut(command, now);
  }

  /** The host's own handling of commands before the player exists (host.ts). */
  private whileBuilding(command: HostCommand, now: number): void {
    switch (command.type) {
      case 'load':
        this.pending = { videoId: command.videoId, start: command.startSeconds, play: true };
        if (!this.building) {
          this.building = true;
          const readyAt = now + draw(this.random, SIM_PLAYER.coldBuildMs);
          this.scheduler.at(readyAt, () => {
            this.exists = true;
            this.scheduledNow = readyAt;
            const pending = this.pending;
            this.pending = null;
            if (pending) this.load(pending.videoId, pending.start, readyAt, pending.play);
          });
        }
        break;
      case 'play':
      case 'pause':
        if (this.pending) this.pending.play = command.type === 'play';
        break;
      case 'seek':
        if (this.pending) this.pending.start = command.seconds;
        break;
      case 'stop':
        this.pending = null;
        break;
      case 'speed':
      case 'hello':
        break;
    }
  }

  private carryOut(command: HostCommand, now: number): void {
    switch (command.type) {
      case 'load':
        this.load(command.videoId, command.startSeconds, now, true);
        break;
      case 'play':
        this.play(now);
        break;
      case 'pause':
        this.pause(now);
        break;
      case 'seek':
        this.seek(command.seconds, now);
        break;
      case 'stop':
        this.stop(now);
        break;
      case 'speed':
        this.speed(command.rate, command.durationMs, now);
        break;
      case 'hello':
        break;
    }
  }

  private later(at: number, run: () => void): void {
    const generation = this.generation;
    this.scheduler.at(at, () => {
      if (generation !== this.generation) return;
      this.scheduledNow = at;
      run();
    });
  }

  private load(videoId: string, startSeconds: number, now: number, play: boolean): void {
    this.generation += 1;
    this.firstVideo ??= videoId;
    this.videoId = videoId;
    const duration = this.duration();
    let start = startSeconds;
    if (start >= duration) {
      this.seeksPastEnd += 1;
      start = 0; // M3: a load past the end plays from 0
    }
    this.playedOnce = false;
    this.black = null;
    this.lost = false;
    this.pausedSeek = false;
    this.endEarlyS = draw(this.random, SIM_PLAYER.endedEarlyS);
    this.loading = { start, play };
    this.picture = { time: 0, at: now, rate: 0 };
    this.frozenReport = 0;
    this.blindUntil = now + draw(this.random, SIM_PLAYER.blindMs);
    if (!play) {
      this.setState('cued', now);
      this.black = { start };
      this.loading = null;
      return;
    }
    this.later(now + draw(this.random, SIM_PLAYER.spuriousPausedMs), () => {
      this.setState('paused', this.scheduledNow);
    });
    const fate = this.fates.shift() ?? 0;
    if (fate === 'lost') {
      this.loading = null;
      this.lost = true;
      this.later(now + 60, () => {
        this.setState('buffering', this.scheduledNow);
      });
      return;
    }
    for (const [after, state] of [
      [30, 'unstarted'],
      [60, 'buffering'],
      [100, 'unstarted'],
      [150, 'buffering'],
    ] as const) {
      this.later(now + after, () => {
        this.frozenReport = state === 'buffering' ? start : 0;
        this.setState(state, this.scheduledNow);
      });
    }
    this.transientEnd(start, now);
    const playingAt = now + draw(this.random, SIM_PLAYER.loadPlayingMs) + fate;
    const lag = draw(this.random, SIM_PLAYER.loadLagMs) + fate;
    this.later(playingAt, () => {
      const loading = this.loading;
      this.loading = null;
      if (loading === null) return;
      if (!loading.play) {
        // M3: a load paused before it plays ends in neither: unstarted, black, time 0.
        this.black = { start: loading.start };
        this.frozenReport = 0;
        this.setState('unstarted', playingAt);
        return;
      }
      this.picture = { time: loading.start, at: now + lag, rate: 1 };
      this.stillUntil = playingAt;
      this.frozenReport = null;
      this.playedOnce = true;
      this.setState('playing', playingAt);
      this.startAd(playingAt);
    });
  }

  private startAd(now: number): void {
    const ad = this.quirks.preRollAd;
    if (ad === null || this.adDone) return;
    this.adDone = true;
    this.ad = { until: now + ad.ms, startedAt: now };
    const start = read(this.picture, now);
    this.picture = { time: start, at: now, rate: 0 };
    this.later(now + ad.ms, () => {
      this.ad = null;
      this.setState('buffering', now + ad.ms);
      this.later(now + ad.ms + 100, () => {
        this.picture = { time: start, at: now + ad.ms + 100, rate: 1 };
        this.stillUntil = now + ad.ms + 100;
        this.setState('playing', now + ad.ms + 100);
      });
    });
  }

  private play(now: number): void {
    if (this.lost) return;
    if (this.loading) {
      this.loading.play = true;
      return;
    }
    if (this.black) {
      const { start } = this.black;
      this.black = null;
      this.generation += 1;
      this.picture = { time: start, at: now + draw(this.random, SIM_PLAYER.blackLagMs), rate: 1 };
      this.stillUntil = now + SIM_PLAYER.blackPlayMs;
      this.later(now + SIM_PLAYER.blackPlayMs, () => {
        this.playedOnce = true;
        this.setState('playing', this.scheduledNow);
      });
      return;
    }
    if (this.state === 'ended') {
      this.seek(0, now);
      return;
    }
    if (this.state !== 'paused') return;
    this.generation += 1;
    const lag = draw(
      this.random,
      this.pausedSeek ? SIM_PLAYER.playAfterPausedSeekLagMs : SIM_PLAYER.playLagMs,
    );
    this.pausedSeek = false;
    this.resuming = true;
    const from = read(this.picture, now);
    this.picture = { time: from, at: now + lag, rate: 1 };
    this.buffer(from, now, 0);
  }

  /** `buffering` with the time frozen at `frozen`, then `playing` (M3). */
  private buffer(frozen: number, now: number, extraMs: number): void {
    this.frozenReport = frozen;
    this.later(now + draw(this.random, SIM_PLAYER.staleMs), () => {
      this.setState('buffering', this.scheduledNow);
    });
    this.later(now + draw(this.random, SIM_PLAYER.bufferingMs) + extraMs, () => {
      this.frozenReport = null;
      this.resuming = false;
      this.setState('playing', this.scheduledNow);
    });
  }

  private pause(now: number): void {
    if (this.lost) {
      this.setState('unstarted', now);
      return;
    }
    if (this.loading) {
      this.loading.play = false;
      return;
    }
    if (this.state !== 'playing' && this.state !== 'buffering' && !this.resuming) return;
    this.generation += 1;
    this.resuming = false;
    this.later(now + SIM_PLAYER.pauseMs, () => {
      const at = this.scheduledNow;
      this.picture = { time: Math.max(0, read(this.picture, at)), at, rate: 0 };
      this.frozenReport = null;
      this.ad = null;
      this.setState('paused', at);
    });
  }

  private seek(seconds: number, now: number): void {
    if (this.videoId === null || this.ad !== null) return;
    if (this.lost) {
      this.setState('unstarted', now);
      return;
    }
    let target = seconds;
    if (target >= this.duration()) {
      this.seeksPastEnd += 1;
      target = 0; // M3: a seek past the end restarts the video from 0 and plays it
    }
    if (this.loading) {
      this.loading.start = target;
      return;
    }
    if (this.black || this.state === 'cued') {
      this.black = { start: target };
      this.play(now);
      return;
    }
    if (this.state === 'paused' && !this.resuming) {
      // The picture moves at once; the report shows the new time a little later (M3).
      this.frozenReport = this.reported(now).time;
      this.picture = { time: target, at: now, rate: 0 };
      this.later(now + draw(this.random, SIM_PLAYER.pausedSeekReadMs), () => {
        this.frozenReport = null;
      });
      this.pausedSeek = true;
      return;
    }
    const moving = this.state === 'playing' || this.state === 'buffering' || this.resuming;
    if (!moving && this.state !== 'ended') return;
    this.generation += 1;
    const near = Math.abs(target - read(this.picture, now)) <= 5;
    const lagRange =
      this.state === 'ended'
        ? SIM_PLAYER.seekFromEndedLagMs
        : near
          ? SIM_PLAYER.seekNearLagMs
          : SIM_PLAYER.seekFarLagMs;
    const stall = this.quirks.stallAfterSeekMs
      ? draw(this.random, this.quirks.stallAfterSeekMs)
      : 0;
    this.picture = { time: target, at: now + draw(this.random, lagRange) + stall, rate: 1 };
    this.stillUntil = now + stall;
    this.buffer(target, now, stall);
    this.transientEnd(target, now);
  }

  /** The host plays at another speed for a moment, and then at the normal one (D-064). */
  private speed(rate: number, durationMs: number, now: number): void {
    if (this.quirks.oneSpeed || this.state !== 'playing' || this.ad !== null) return;
    const lagS = draw(this.random, SIM_PLAYER.speedLagMs) / 1000;
    this.picture = { time: read(this.picture, now), at: now, rate };
    this.later(now + durationMs, () => {
      this.endSpeed(this.scheduledNow);
    });
    this.later(now + durationMs + draw(this.random, SIM_PLAYER.speedSettleMs), () => {
      this.picture = { ...this.picture, time: this.picture.time - lagS };
    });
  }

  private endSpeed(now: number): void {
    if (this.picture.rate === 0 || this.picture.rate === 1) return;
    this.picture = { time: read(this.picture, now), at: now, rate: 1 };
  }

  /** M3: a seek or load close to the end brings a passing `ended`. */
  private transientEnd(target: number, now: number): void {
    if (target < this.duration() - SIM_PLAYER.transientEndedWithinS) return;
    this.later(now + draw(this.random, SIM_PLAYER.transientEndedMs), () => {
      this.post(this.scheduledNow, 'ended');
    });
  }

  private stop(now: number): void {
    this.generation += 1;
    this.pending = null;
    this.loading = null;
    this.black = null;
    this.lost = false;
    this.ad = null;
    this.blindUntil = now + draw(this.random, SIM_PLAYER.blindMs);
    this.later(now + 10, () => {
      this.videoId = null;
      this.picture = { time: 0, at: this.scheduledNow, rate: 0 };
      this.frozenReport = null;
      this.setState('unstarted', this.scheduledNow);
    });
  }

  /** The page went hidden or came back. */
  hidden(now: number): void {
    if (this.quirks.pausesWhenHidden && this.exists) this.pause(now);
  }

  /** The connection stalls for `ms` while playing. */
  stall(ms: number, now: number): void {
    if (this.state !== 'playing' || this.ad !== null) return;
    this.generation += 1;
    const at = read(this.picture, now);
    this.picture = { time: at, at: now + ms, rate: 1 };
    this.stillUntil = now + ms;
    this.frozenReport = at;
    this.setState('buffering', now);
    this.later(now + ms, () => {
      this.frozenReport = null;
      this.setState('playing', this.scheduledNow);
    });
  }

  /** Lets time pass: the video's end, and the host's 250 ms reports. */
  advance(now: number): void {
    this.scheduledNow = now;
    if (this.state === 'playing' && this.ad === null && this.videoId !== null) {
      const end = this.duration() - this.endEarlyS;
      if (read(this.picture, now) >= end) {
        this.generation += 1;
        this.picture = { time: this.duration(), at: now, rate: 0 };
        this.frozenReport = this.duration();
        this.endScreens += 1;
        this.setState('ended', now);
      }
    }
    while (this.nextTimerAt <= now) {
      this.post(this.nextTimerAt);
      this.nextTimerAt += SIM_PLAYER.statusIntervalMs;
    }
  }

  /** Moves everything later by `ms`: the Mac slept. */
  slept(ms: number): void {
    this.picture = { ...this.picture, at: this.picture.at + ms };
    this.stillUntil += ms;
    this.nextTimerAt += ms;
    if (this.stale) this.stale.until += ms;
    this.blindUntil += ms;
  }

  private setState(state: PlayerState, now: number): void {
    if (state === this.state) return;
    this.state = state;
    this.post(now);
  }

  private reported(now: number): { state: PlayerState; time: number } {
    if (this.ad && this.quirks.preRollAd?.reports === 'ad-clock') {
      return { state: this.state, time: (now - this.ad.startedAt) / 1000 };
    }
    const time = this.frozenReport ?? read(this.picture, now);
    return { state: this.state, time: Math.max(0, time) };
  }

  private reportedDuration(): number {
    if (this.videoId === null || this.black || this.lost) return 0;
    if (this.quirks.wrongDurationS !== null) return this.quirks.wrongDurationS;
    const duration = this.duration();
    const whole = this.videoId === this.firstVideo || !this.playedOnce;
    return whole ? Math.ceil(duration) : duration;
  }

  private post(now: number, state?: PlayerState): void {
    if (!this.exists || now < this.blindUntil) return;
    const stale = this.stale !== null && now < this.stale.until ? this.stale : null;
    const reported = stale ?? this.reported(now);
    this.posts.push({
      seq: this.lastSeq,
      state: state ?? reported.state,
      videoTime: reported.time,
      duration: this.reportedDuration(),
      muted: true,
      sampledAt: now,
    });
  }
}

// ---- Spotify -------------------------------------------------------------------------------

/** Spotify and the song clock, as the UI sees them: the true song, and the anchor it is sent. */
export class SimSpotify {
  uri: string;
  /** Where the song really is. */
  truth: Clock;
  anchor: ClockAnchor;
  lastEvent: { type: ClockEventType; at: number } | null = null;
  /** The snapshot changed since the world last looked. */
  changed = true;
  private stuckUntil = 0;
  private generation = 0;
  private settling = false;
  /** Sought since it was paused, or not played yet: it then starts late (D-053). */
  private startsLate = true;

  constructor(
    private readonly scheduler: Scheduler,
    private readonly random: () => number,
    uri: string,
    position: number,
    playing: boolean,
    now: number,
  ) {
    this.uri = uri;
    this.truth = { time: position, at: now, rate: playing ? SIM_SPOTIFY.rate : 0 };
    this.anchor = { position, at: now, playing };
    this.lastEvent = { type: 'track', at: now };
  }

  playing(): boolean {
    return this.truth.rate > 0;
  }

  /** Where the song really is: standing still while Spotify's position is stuck (D-027). */
  position(now: number): number {
    if (now < this.stuckUntil) return this.truth.time;
    const from = Math.max(this.truth.at, this.stuckUntil);
    return this.truth.time + (this.truth.rate * (now - from)) / 1000;
  }

  snapshot(): NowPlayingSnapshot {
    return {
      playback: {
        status: 'track',
        track: {
          uri: this.uri,
          kind: 'track',
          name: 'Song',
          artist: 'Artist',
          album: 'Album',
          albumArtist: 'Artist',
          durationSeconds: 600,
          artworkUrl: null,
        },
        anchor: this.anchor,
      },
      lastEvent: this.lastEvent,
    };
  }

  pause(now: number): void {
    this.truth = { time: this.position(now), at: now, rate: 0 };
    this.stuckUntil = 0;
    this.startsLate = false;
    this.notice(now + SIM_SPOTIFY.pauseNoticeMs, 'pause', false);
  }

  resume(now: number): void {
    const time = this.position(now) + (this.startsLate ? 0 : SIM_SPOTIFY.resumeAheadS);
    this.truth = { time, at: now, rate: SIM_SPOTIFY.rate };
    if (this.startsLate) this.stick(now);
    this.notice(now + draw(this.random, SIM_SPOTIFY.playNoticeMs), 'play', true);
  }

  seek(to: number, now: number): void {
    const playing = this.playing();
    const jump = Math.abs(to - this.position(now));
    this.truth = { time: to, at: now, rate: this.truth.rate };
    if (playing) this.stick(now);
    else this.startsLate = true;
    const notice = playing ? SIM_SPOTIFY.seekNoticeMs : SIM_SPOTIFY.pausedSeekNoticeMs;
    const event = jump > (playing ? 1 : 0.25) ? 'seek' : null;
    this.notice(now + draw(this.random, notice), event, playing);
  }

  track(uri: string, position: number, now: number): void {
    this.truth = { time: position, at: now, rate: SIM_SPOTIFY.rate };
    this.stick(now);
    const at = now + draw(this.random, SIM_SPOTIFY.trackNoticeMs);
    this.notice(at, 'track', true, () => {
      this.uri = uri;
    });
  }

  private stick(now: number): void {
    this.stuckUntil = now + draw(this.random, SIM_SPOTIFY.stuckMs);
  }

  /**
   * The clock reports the change at `at` with Spotify's position then, which may not have
   * started moving yet; the next readings correct it, by half and then fully (D-027).
   */
  private notice(
    at: number,
    event: ClockEventType | null,
    playing: boolean,
    alsoDo?: () => void,
  ): void {
    this.generation += 1;
    const generation = this.generation;
    this.settling = true;
    this.scheduler.at(at, () => {
      if (generation !== this.generation) return;
      alsoDo?.();
      this.anchor = { position: this.position(at), at, playing };
      if (event !== null) this.lastEvent = { type: event, at };
      this.changed = true;
      if (!playing) {
        this.settling = false;
        return;
      }
      const second = at + SIM_SPOTIFY.readingMs;
      this.scheduler.at(second, () => {
        if (generation !== this.generation) return;
        const ahead = this.anchorPosition(second) - this.position(second);
        this.anchor = { position: this.position(second) + ahead / 2, at: second, playing };
        this.changed = true;
      });
      const third = second + SIM_SPOTIFY.readingMs;
      this.scheduler.at(third, () => {
        if (generation !== this.generation) return;
        this.anchor = { position: this.position(third), at: third, playing };
        this.changed = true;
        this.settling = false;
      });
    });
  }

  private anchorPosition(now: number): number {
    return this.anchor.playing
      ? this.anchor.position + (now - this.anchor.at) / 1000
      : this.anchor.position;
  }

  /** Re-anchors when the song has drifted from the anchor (the real rate is not exactly 1). */
  advance(now: number): void {
    if (this.settling || !this.anchor.playing || now < this.stuckUntil) return;
    const apartMs = Math.abs(this.anchorPosition(now) - this.position(now)) * 1000;
    if (apartMs > SIM_SPOTIFY.anchorToleranceMs) {
      this.anchor = { position: this.position(now), at: now, playing: true };
      this.changed = true;
    }
  }

  /** The Mac slept. Unless the song played on, nothing moved; either way the anchor is stale. */
  slept(ms: number, playedOn: boolean): void {
    if (!playedOn) this.truth = { ...this.truth, at: this.truth.at + ms };
    this.stuckUntil += ms;
  }

  /** The first reading after the sleep. */
  reanchor(now: number): void {
    this.anchor = { position: this.position(now), at: now, playing: this.playing() };
    this.changed = true;
  }
}
