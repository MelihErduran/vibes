/**
 * The closed loop: the sync lock (sync-engine.ts) driving the simulated player and following
 * the simulated Spotify of testing.ts, in 5 ms ticks. The engine is called as the app calls it:
 * on every report from the player, on every snapshot, on every change of target, offset,
 * latency or visibility, and when it asked to be woken.
 *
 * The world checks the safety rules on every step and every tick, and measures the drift
 * against the truth (where the picture is, where the song is) once things have settled.
 * Test code only.
 */
import type { HostCommand, HostStatus } from '@shared/player-protocol';
import { roundToMs } from '@shared/sync';
import {
  initialSyncState,
  stepSync,
  type SyncInput,
  type SyncPhase,
  type SyncReason,
  type SyncState,
  type SyncTarget,
} from './sync-engine';
import {
  DEFAULT_QUIRKS,
  Scheduler,
  SimPlayer,
  SimSpotify,
  read,
  seeded,
  type LoadFate,
  type PlayerQuirks,
} from './testing';

/** Any fixed wall-clock time will do. */
export const T0 = Date.UTC(2026, 11, 15, 20);

const TICK_MS = 5;

/** The drift counts as steady this long after the last thing that happened to the song. */
export const STEADY_AFTER_MS = 5_000;

/** How long the player may go on moving after it should have stopped, in ms (see `watch`). */
const LIMITS = { offScreen: 100, songPaused: 600, noVideo: 1_200 } as const;

export interface VideoSpec {
  videoId: string;
  /** The video's true length. */
  durationSeconds: number;
  offsetSeconds?: number;
  /** A clip that is not time-locked to the song. */
  loose?: boolean;
  /** What the resolver says; by default the true length to the nearest second. */
  resolverDurationSeconds?: number | null;
}

export interface WorldSetup {
  seed?: number;
  song?: { uri?: string; position?: number; playing?: boolean };
  video: VideoSpec | null;
  latencySeconds?: number;
  onScreen?: boolean;
  quirks?: Partial<PlayerQuirks>;
  /** Engine state to start from, to carry over what an earlier run learnt. */
  state?: SyncState;
}

export interface Sent {
  at: number;
  command: HostCommand;
  reason: SyncReason;
}

export class World {
  now = T0;
  state: SyncState;
  phase: SyncPhase = 'idle';
  driftMs: number | null = null;
  readonly sent: Sent[] = [];
  readonly violations: string[] = [];
  readonly player: SimPlayer;
  readonly spotify: SimSpotify;

  private readonly scheduler = new Scheduler();
  private readonly random: () => number;
  private readonly durations = new Map<string, number>();
  private target: SyncTarget | null;
  private latency: number;
  private onScreen: boolean;
  private status: HostStatus | null = null;
  private wakeAt: number | null = null;
  private inputsChanged = true;
  private lastSeq = 0;
  private disturbedAt = T0;
  private moving = { offScreen: 0, songPaused: 0, noVideo: 0 };
  private steady = { worstMs: 0, ms: 0, stillMs: 0 };

  constructor(setup: WorldSetup) {
    this.random = seeded(setup.seed ?? 1);
    this.state = setup.state ?? initialSyncState;
    this.target = setup.video && this.targetFor(setup.song?.uri ?? 'spotify:track:A', setup.video);
    this.latency = setup.latencySeconds ?? 0;
    this.onScreen = setup.onScreen ?? true;
    const quirks = { ...DEFAULT_QUIRKS, ...setup.quirks };
    this.player = new SimPlayer(this.scheduler, this.random, this.durations, quirks, this.now);
    this.spotify = new SimSpotify(
      this.scheduler,
      this.random,
      setup.song?.uri ?? 'spotify:track:A',
      setup.song?.position ?? 0,
      setup.song?.playing ?? true,
      this.now,
    );
  }

  private targetFor(trackUri: string, video: VideoSpec): SyncTarget {
    this.durations.set(video.videoId, video.durationSeconds);
    return {
      trackUri,
      videoId: video.videoId,
      offsetSeconds: video.offsetSeconds ?? 0,
      durationSeconds:
        video.resolverDurationSeconds === undefined
          ? Math.round(video.durationSeconds)
          : video.resolverDurationSeconds,
      loose: video.loose ?? false,
    };
  }

  // ---- What happens --------------------------------------------------------------------

  run(seconds: number): this {
    const end = this.now + seconds * 1000;
    while (this.now < end) this.tick();
    return this;
  }

  pauseSong(): this {
    this.spotify.pause(this.now);
    return this.disturb();
  }

  resumeSong(): this {
    this.spotify.resume(this.now);
    return this.disturb();
  }

  seekSong(to: number): this {
    this.spotify.seek(to, this.now);
    return this.disturb();
  }

  /** Spotify moves to another track; its video (or none) is found `resolveAfterMs` later. */
  nextTrack(uri: string, video: VideoSpec | null, resolveAfterMs: number): this {
    this.spotify.track(uri, 0, this.now);
    const target = video && this.targetFor(uri, video);
    this.scheduler.at(this.now + 1, () => {
      this.setTarget(null); // the match says "resolving" as soon as the track changes
    });
    this.scheduler.at(this.now + resolveAfterMs, () => {
      this.setTarget(target);
    });
    return this.disturb();
  }

  setTarget(target: SyncTarget | null): this {
    this.target = target;
    this.inputsChanged = true;
    return this.disturb();
  }

  show(onScreen: boolean): this {
    this.onScreen = onScreen;
    this.inputsChanged = true;
    if (!onScreen) this.player.hidden(this.now);
    return this.disturb();
  }

  /** The user moves the video by `deltaSeconds` against the song. */
  nudge(deltaSeconds: number): this {
    if (this.target === null) return this;
    const offsetSeconds = roundToMs(this.target.offsetSeconds + deltaSeconds);
    this.target = { ...this.target, offsetSeconds };
    this.inputsChanged = true;
    return this.disturb();
  }

  /** "Song starts now" on a loose clip (or "Reset", which lets it loose again). */
  setLoose(loose: boolean, offsetSeconds = 0): this {
    if (this.target === null) return this;
    this.target = { ...this.target, loose, offsetSeconds };
    this.inputsChanged = true;
    return this.disturb();
  }

  setLatency(seconds: number): this {
    this.latency = seconds;
    this.inputsChanged = true;
    return this.disturb();
  }

  /** The Mac sleeps: time jumps, nothing runs. The song may have played on (it was not this Mac). */
  sleep(seconds: number, songPlayedOn = false): this {
    const ms = seconds * 1000;
    this.now += ms;
    this.scheduler.shift(ms);
    this.player.slept(ms);
    this.spotify.slept(ms, songPlayedOn);
    // The song clock's first reading after the thaw: 63 to 68 ms in D-027, plus the IPC.
    const at = this.now + 70 + this.random() * 200;
    this.scheduler.at(at, () => {
      this.spotify.reanchor(at);
    });
    return this.disturb();
  }

  stall(ms: number): this {
    this.player.stall(ms, this.now);
    this.disturbedAt = this.now + ms;
    return this;
  }

  /** What the connection does to the next loads, in order (D-081). */
  loadsWill(...fates: LoadFate[]): this {
    this.player.fates.push(...fates);
    return this;
  }

  private disturb(): this {
    this.disturbedAt = Math.max(this.disturbedAt, this.now);
    return this;
  }

  // ---- The loop ------------------------------------------------------------------------

  private tick(): void {
    this.now += TICK_MS;
    this.scheduler.runUntil(this.now);
    this.spotify.advance(this.now);
    this.player.advance(this.now);
    for (const status of this.player.posts.splice(0)) {
      this.status = status;
      this.step();
    }
    if (this.spotify.changed || this.inputsChanged) {
      this.spotify.changed = false;
      this.inputsChanged = false;
      this.step();
    }
    if (this.wakeAt !== null && this.now >= this.wakeAt) this.step();
    this.watch();
  }

  private input(): SyncInput {
    return {
      nowMs: this.now,
      ready: true,
      onScreen: this.onScreen,
      target: this.target,
      nowPlaying: this.spotify.snapshot(),
      outputLatencySeconds: this.latency,
      status: this.status,
      failed: false,
    };
  }

  private step(): void {
    const input = this.input();
    const result = stepSync(this.state, input);
    this.state = result.state;
    this.phase = result.phase;
    this.driftMs = result.driftMs;
    this.wakeAt = result.wakeAtMs;
    if (result.wakeAtMs !== null && result.wakeAtMs <= this.now) this.violate('woke in the past');
    const numbered = result.command;
    if (numbered === null) return;
    this.check(input, numbered.command);
    if (numbered.seq !== this.lastSeq + 1) this.violate('commands out of order');
    this.lastSeq = numbered.seq;
    this.sent.push({ at: this.now, command: numbered.command, reason: numbered.reason });
    this.player.receive(numbered, this.now);
  }

  /** The rules every command keeps, whatever else happens. */
  private check(input: SyncInput, command: HostCommand): void {
    if (command.type === 'pause' || command.type === 'stop') return;
    if (!input.onScreen) this.violate(`${command.type} while off screen`);
    if (input.target?.trackUri !== this.spotify.uri)
      this.violate(`${command.type} for another song`);
    const seconds =
      command.type === 'load'
        ? command.startSeconds
        : command.type === 'seek'
          ? command.seconds
          : null;
    const videoId = command.type === 'load' ? command.videoId : input.target?.videoId;
    const duration = videoId === undefined ? undefined : this.durations.get(videoId);
    if (seconds !== null && (seconds < 0 || (duration !== undefined && seconds >= duration))) {
      this.violate(`${command.type} outside the video`);
    }
  }

  /** The rules the player keeps, tick by tick, and the steady drift. */
  private watch(): void {
    const moving = this.player.moving(this.now);
    const songMatches = this.target?.trackUri === this.spotify.uri;
    this.limit('offScreen', moving && !this.onScreen);
    this.limit('songPaused', moving && !this.spotify.anchor.playing);
    this.limit('noVideo', moving && !songMatches);
    if (this.player.inAd() || this.player.isLoading()) this.disturbedAt = this.now;

    const target = this.target;
    if (
      target === null ||
      target.loose ||
      !songMatches ||
      !this.onScreen ||
      !this.spotify.playing() ||
      this.now - this.disturbedAt < STEADY_AFTER_MS
    ) {
      return;
    }
    const should = this.spotify.position(this.now) + target.offsetSeconds - this.latency;
    const duration = this.durations.get(target.videoId) ?? 0;
    if (should < 0.5 || should > duration - 2.5) return;
    this.steady.ms += TICK_MS;
    if (!moving) {
      this.steady.stillMs += TICK_MS;
      return;
    }
    const driftMs = Math.abs(read(this.player.picture, this.now) - should) * 1000;
    this.steady.worstMs = Math.max(this.steady.worstMs, driftMs);
  }

  private limit(rule: keyof typeof LIMITS, breaking: boolean): void {
    this.moving[rule] = breaking ? this.moving[rule] + TICK_MS : 0;
    if (this.moving[rule] === LIMITS[rule] + TICK_MS) this.violate(`moving: ${rule}`);
  }

  private violate(rule: string): void {
    this.violations.push(`${rule} at ${(this.now - T0) / 1000} s`);
  }

  // ---- What it measured ----------------------------------------------------------------

  /** Commands sent, of one type, and for one reason if given. */
  count(type: HostCommand['type'], reason?: SyncReason): number {
    return this.sent.filter(
      (sent) => sent.command.type === type && (reason === undefined || sent.reason === reason),
    ).length;
  }

  /** The worst steady drift seen, against the truth, in ms, and how long it was watched. */
  steadyDrift(): { worstMs: number; watchedMs: number; stillMs: number } {
    return {
      worstMs: this.steady.worstMs,
      watchedMs: this.steady.ms,
      stillMs: this.steady.stillMs,
    };
  }

  /** Where the picture is against where the song says it should be, now, in ms. */
  trueDriftMs(): number | null {
    const target = this.target;
    if (target === null) return null;
    const should = this.spotify.position(this.now) + target.offsetSeconds - this.latency;
    return (read(this.player.picture, this.now) - should) * 1000;
  }

  /** The commands, one per line, for a failing test's message. */
  log(): string {
    return this.sent
      .map(({ at, command, reason }) => {
        const where =
          command.type === 'seek'
            ? ` ${command.seconds.toFixed(3)}`
            : command.type === 'load'
              ? ` ${command.startSeconds.toFixed(3)}`
              : command.type === 'speed'
                ? ` ${String(command.rate)} for ${command.durationMs.toFixed(0)} ms`
                : '';
        return `${((at - T0) / 1000).toFixed(3)} ${command.type}${where} (${reason})`;
      })
      .join('\n');
  }
}
