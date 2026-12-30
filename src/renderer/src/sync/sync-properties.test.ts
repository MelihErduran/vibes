/**
 * The safety rules of the sync lock, checked over random input: thousands of steps in which the
 * window comes and goes, the song changes, pauses and jumps, targets come, go and disagree with
 * the song, and the player reports anything at all, stale or not, sometimes from far in the
 * past. Whatever happens, these hold on every step.
 */
import { describe, expect, it } from 'vitest';
import type { NowPlayingSnapshot } from '@shared/now-playing';
import type { HostCommand, HostStatus, PlayerState } from '@shared/player-protocol';
import {
  initialSyncState,
  stepSync,
  type SyncInput,
  type SyncState,
  type SyncStep,
  type SyncTarget,
} from './sync-engine';
import { END_MARGIN_S, RESEND_MS } from './sync-tuning';
import { seeded } from './testing';

const T0 = Date.UTC(2026, 11, 15, 20);
const URIS = ['spotify:track:A', 'spotify:track:B'];
const VIDEOS = ['VIDEO000001', 'VIDEO000002'];
const STATES: PlayerState[] = ['unstarted', 'ended', 'playing', 'paused', 'buffering', 'cued'];
const EVENTS = ['track', 'play', 'pause', 'seek', 'lost', 'found'] as const;
/** The longest video here: the most any target or report says. */
const LONGEST = 240;

type Random = () => number;

function pick<T>(random: Random, items: readonly T[]): T {
  const item = items[Math.floor(random() * items.length)];
  if (item === undefined) throw new Error('nothing to pick from');
  return item;
}

function chance(random: Random, p: number): boolean {
  return random() < p;
}

function randomTarget(random: Random): SyncTarget | null {
  if (chance(random, 0.15)) return null;
  return {
    trackUri: pick(random, URIS),
    videoId: pick(random, VIDEOS),
    offsetSeconds: pick(random, [0, 0, 0.1, -3, 5]),
    durationSeconds: pick(random, [null, 120, LONGEST]),
    loose: chance(random, 0.2),
  };
}

function randomSong(random: Random, now: number): NowPlayingSnapshot {
  const roll = random();
  if (roll < 0.1) return { playback: { status: 'idle', reason: 'no-track' }, lastEvent: null };
  if (roll < 0.15)
    return { playback: { status: 'unavailable', reason: 'not-running' }, lastEvent: null };
  const at = now - random() * 2000;
  return {
    playback: {
      status: 'track',
      track: {
        uri: pick(random, URIS),
        kind: 'track',
        name: 'Song',
        artist: 'Artist',
        album: 'Album',
        albumArtist: 'Artist',
        durationSeconds: 200,
        artworkUrl: null,
      },
      anchor: { position: random() * 260 - 5, at, playing: chance(random, 0.7) },
    },
    lastEvent: chance(random, 0.5) ? { type: pick(random, EVENTS), at } : null,
  };
}

function randomStatus(random: Random, now: number, state: SyncState, input: SyncInput): HostStatus {
  const far = chance(random, 0.05);
  return {
    seq: Math.max(0, state.seq + pick(random, [-1, 0, 0, 0, 1])),
    state: pick(random, STATES),
    videoTime: random() * 260,
    duration: pick(random, [0, input.target?.durationSeconds ?? LONGEST]),
    muted: true,
    sampledAt: far ? now - 600_000 * random() : now - random() * 300,
  };
}

/** What the player says for as long as YouTube has not answered the last load (D-081). */
function silentStatus(random: Random, now: number, state: SyncState): HostStatus {
  const playerState = pick(random, ['unstarted', 'buffering'] as const);
  const { seq } = state;
  return { seq, state: playerState, videoTime: 0, duration: 0, muted: true, sampledAt: now };
}

function nextTime(random: Random, now: number): number {
  const roll = random();
  if (roll < 0.2) return now;
  if (roll < 0.8) return now + 1 + random() * 300;
  if (roll < 0.95) return now + 300 + random() * 3000;
  return now + 60_000 + random() * 600_000; // the Mac slept
}

/**
 * One random change to the input, sometimes several. A `silent` player only waits for YouTube, and
 * mostly nothing else happens meanwhile, or no wait would ever be long enough.
 */
function nextInput(random: Random, input: SyncInput, state: SyncState, silent: boolean): SyncInput {
  if (silent && chance(random, 0.97)) {
    const nowMs = input.nowMs + 250;
    return { ...input, nowMs, status: silentStatus(random, nowMs, state) };
  }
  const nowMs = nextTime(random, input.nowMs);
  const next: SyncInput = { ...input, nowMs };
  if (chance(random, 0.03)) next.ready = !input.ready;
  if (chance(random, 0.1)) next.onScreen = !input.onScreen;
  if (chance(random, 0.08)) next.target = randomTarget(random);
  if (chance(random, 0.04) && next.target) {
    next.target = { ...next.target, offsetSeconds: next.target.offsetSeconds + 0.1 };
  }
  if (chance(random, 0.12)) next.nowPlaying = randomSong(random, nowMs);
  if (chance(random, 0.03)) next.outputLatencySeconds = pick(random, [0, 0.15, 0.3]);
  if (chance(random, 0.6)) next.status = randomStatus(random, nowMs, state, next);
  if (chance(random, 0.04)) next.failed = !input.failed;
  return next;
}

function startsPlayback(command: HostCommand): boolean {
  return command.type !== 'pause' && command.type !== 'stop';
}

function songUri(input: SyncInput): string | null {
  const { playback } = input.nowPlaying;
  return playback.status === 'track' ? playback.track.uri : null;
}

function isSongPlaying({ nowPlaying: { playback } }: SyncInput): boolean {
  return playback.status === 'track' && playback.anchor.playing;
}

function isMoving(status: HostStatus | null): boolean {
  return status?.state === 'playing' || status?.state === 'buffering';
}

/** Where a command puts the video, if it does. */
function secondsOf(command: HostCommand): number | null {
  if (command.type === 'load') return command.startSeconds;
  if (command.type === 'seek') return command.seconds;
  return null;
}

interface Run {
  steps: number;
  commands: number;
  /** Loads sent again because nothing answered the last. */
  retries: number;
}

/** Runs one random sequence, checking every rule on every step. */
function runSequence(seed: number, length: number, silent = false): Run {
  const random = seeded(seed);
  let input: SyncInput = {
    nowMs: T0,
    ready: true,
    onScreen: true,
    target: randomTarget(random),
    nowPlaying: randomSong(random, T0),
    outputLatencySeconds: 0,
    status: null,
    failed: false,
  };
  let state = initialSyncState;
  let lastCommandAt = Number.NEGATIVE_INFINITY;
  let loadedVideo: string | null = null;
  let commands = 0;
  let retries = 0;

  for (let i = 0; i < length; i++) {
    input = nextInput(random, input, state, silent);
    const step = stepSync(state, input);
    const where = `seed ${seed}, step ${i}`;
    checkStep(input, state, step, { lastCommandAt, loadedVideo }, where);
    checkIdempotent(step, input, where);
    state = step.state;
    const sent = step.command?.command;
    if (sent) {
      commands += 1;
      if (step.command?.reason === 'stalled') retries += 1;
      lastCommandAt = input.nowMs;
      if (sent.type === 'load') loadedVideo = sent.videoId;
      if (sent.type === 'stop') loadedVideo = null;
    }
  }
  return { steps: length, commands, retries };
}

function checkStep(
  input: SyncInput,
  before: SyncState,
  step: SyncStep,
  memory: { lastCommandAt: number; loadedVideo: string | null },
  where: string,
): void {
  const numbered = step.command;
  if (step.wakeAtMs !== null) expect(step.wakeAtMs, where).toBeGreaterThan(input.nowMs);

  // A player seen moving where it must not, and left alone for a second, is told again.
  const mayPlay = input.onScreen && songUri(input) !== null && input.target !== null;
  if (input.ready && !mayPlay && isMoving(input.status)) {
    if (input.nowMs - memory.lastCommandAt >= RESEND_MS) {
      expect(numbered?.command.type, `${where}: left moving`).toMatch(/^(pause|stop)$/);
    }
  }

  if (numbered === null) return;
  const { command } = numbered;
  expect(numbered.seq, `${where}: numbering`).toBe(before.seq + 1);
  expect(input.ready, `${where}: a command to a host that is not ready`).toBe(true);
  if (!startsPlayback(command)) return;

  expect(input.onScreen, `${where}: ${command.type} off screen`).toBe(true);
  if (numbered.reason === 'stalled') {
    expect(isSongPlaying(input), `${where}: loaded again with the song paused`).toBe(true);
  }
  expect(input.target?.trackUri, `${where}: ${command.type} for another song`).toBe(songUri(input));
  if (input.failed && input.target?.videoId === memory.loadedVideo) {
    throw new Error(`${where}: ${command.type} for a video that failed`);
  }
  const seconds = secondsOf(command);
  if (seconds === null) return;
  expect(seconds, `${where}: before the start`).toBeGreaterThanOrEqual(0);
  // Past the end as far as it can be known: the resolver's duration, or failing that the
  // player's. With neither, the video has to be loaded to find out (M3: a load past the end
  // plays from 0, and then its duration is known).
  const end = input.target?.durationSeconds ?? step.state.subject?.playerDuration ?? null;
  if (end !== null) {
    expect(seconds, `${where}: past the end`).toBeLessThanOrEqual(end - END_MARGIN_S);
  }
}

/**
 * The same input again sends nothing that was just sent, and a few more times, nothing at all:
 * a command that has to follow another (a seek after a play) comes once, and then all is quiet.
 */
function checkIdempotent(step: SyncStep, input: SyncInput, where: string): void {
  let state = step.state;
  let previous = step.command?.command ?? null;
  for (let again = 0; again < 3; again++) {
    const repeat = stepSync(state, input);
    const command = repeat.command?.command ?? null;
    if (command !== null) expect(command, `${where}: sent twice`).not.toEqual(previous);
    if (again === 2) expect(command, `${where}: never quiet`).toBeNull();
    state = repeat.state;
    previous = command ?? previous;
  }
}

describe('on random input', () => {
  it('keeps every safety rule, on every step', () => {
    let commands = 0;
    for (let seed = 1; seed <= 300; seed++) commands += runSequence(seed, 200).commands;
    // The sequences must exercise the engine, not just leave it idle.
    expect(commands).toBeGreaterThan(5_000);
  });

  it('keeps them through long runs too', () => {
    for (let seed = 1000; seed < 1010; seed++) runSequence(seed, 5_000);
  });

  it('keeps them with a player that YouTube never answers', () => {
    let retries = 0;
    for (let seed = 2000; seed < 2050; seed++) retries += runSequence(seed, 5_000, true).retries;
    expect(retries).toBeGreaterThan(50);
  });
});
