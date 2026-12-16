import { describe, expect, it } from 'vitest';
import {
  MAX_SPEED_MS,
  PLAYER_CHANNEL,
  commandEnvelope,
  describePlayerError,
  envelope,
  isVideoId,
  isVideoUnplayable,
  parseHostCommand,
  parseHostEvent,
  playerStateFromCode,
  type HostCommand,
  type HostEvent,
  type HostStatus,
} from './player-protocol';

describe('isVideoId', () => {
  it('accepts 11-character YouTube ids', () => {
    expect(isVideoId('M7lc1UVf-VE')).toBe(true);
    expect(isVideoId('dQw4w9WgXcQ')).toBe(true);
    expect(isVideoId('_-_-_-_-_-_')).toBe(true);
  });

  it('rejects everything else', () => {
    for (const bad of ['', 'short', 'M7lc1UVf-VE1', 'M7lc1UVf VE', 'M7lc1UVf/VE', 42, null, {}]) {
      expect(isVideoId(bad)).toBe(false);
    }
    // No smuggling a URL or extra parameters through the id.
    expect(isVideoId('x?autoplay=')).toBe(false);
    expect(isVideoId('../../embed')).toBe(false);
  });
});

describe('playerStateFromCode', () => {
  it('maps the documented IFrame API codes', () => {
    expect(playerStateFromCode(-1)).toBe('unstarted');
    expect(playerStateFromCode(0)).toBe('ended');
    expect(playerStateFromCode(1)).toBe('playing');
    expect(playerStateFromCode(2)).toBe('paused');
    expect(playerStateFromCode(3)).toBe('buffering');
    expect(playerStateFromCode(5)).toBe('cued');
  });

  it('treats an unknown code as not started', () => {
    expect(playerStateFromCode(4)).toBe('unstarted');
    expect(playerStateFromCode(Number.NaN)).toBe('unstarted');
  });
});

describe('commands', () => {
  const commands: HostCommand[] = [
    { type: 'hello', controls: true },
    { type: 'hello', controls: false },
    { type: 'play' },
    { type: 'pause' },
    { type: 'stop' },
    { type: 'load', videoId: 'M7lc1UVf-VE', startSeconds: 12.5 },
    { type: 'seek', seconds: 0 },
    { type: 'speed', rate: 1.25, durationMs: 400 },
    { type: 'speed', rate: 0.75, durationMs: MAX_SPEED_MS },
  ];

  it('survive a round trip through the envelope', () => {
    commands.forEach((command, seq) => {
      expect(parseHostCommand(commandEnvelope({ seq, command }))).toEqual({ seq, command });
    });
  });

  it('are rejected without the channel marker', () => {
    expect(parseHostCommand({ type: 'play', seq: 1 })).toBeNull();
    expect(parseHostCommand({ channel: 'something-else', type: 'play', seq: 1 })).toBeNull();
  });

  it('are rejected when malformed', () => {
    const bad: unknown[] = [
      null,
      'play',
      [],
      { channel: PLAYER_CHANNEL },
      { channel: PLAYER_CHANNEL, seq: 1, type: 'unmute' },
      { channel: PLAYER_CHANNEL, seq: 0, type: 'hello' },
      { channel: PLAYER_CHANNEL, seq: 0, type: 'hello', controls: 1 },
      { channel: PLAYER_CHANNEL, seq: 1, type: 'load', videoId: 'nope', startSeconds: 0 },
      { channel: PLAYER_CHANNEL, seq: 1, type: 'load', videoId: 'M7lc1UVf-VE' },
      { channel: PLAYER_CHANNEL, seq: 1, type: 'load', videoId: 'M7lc1UVf-VE', startSeconds: -1 },
      { channel: PLAYER_CHANNEL, seq: 1, type: 'load', videoId: 'M7lc1UVf-VE', startSeconds: '3' },
      { channel: PLAYER_CHANNEL, seq: 1, type: 'speed', rate: 2, durationMs: 400 },
      { channel: PLAYER_CHANNEL, seq: 1, type: 'speed', rate: 1.25, durationMs: 0 },
      { channel: PLAYER_CHANNEL, seq: 1, type: 'speed', rate: 1.25, durationMs: MAX_SPEED_MS + 1 },
      { channel: PLAYER_CHANNEL, seq: 1, type: 'speed', rate: 1.25 },
      { channel: PLAYER_CHANNEL, seq: 1, type: 'seek', seconds: Number.NaN },
      { channel: PLAYER_CHANNEL, seq: 1, type: 'seek', seconds: Number.POSITIVE_INFINITY },
    ];
    for (const data of bad) expect(parseHostCommand(data)).toBeNull();
  });

  it('are rejected without a usable number', () => {
    for (const seq of [undefined, null, '1', -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(parseHostCommand({ channel: PLAYER_CHANNEL, type: 'play', seq })).toBeNull();
    }
  });

  it('drop fields that are not part of the protocol', () => {
    const numbered = (command: HostCommand) => commandEnvelope({ seq: 7, command });
    const parsed = parseHostCommand({ ...numbered({ type: 'play' }), extra: 'ignored' });
    expect(parsed).toEqual({ seq: 7, command: { type: 'play' } });
    // A stop names no video: one smuggled along is not passed on.
    const stop = parseHostCommand({ ...numbered({ type: 'stop' }), videoId: 'M7lc1UVf-VE' });
    expect(stop).toEqual({ seq: 7, command: { type: 'stop' } });
  });

  it('are not events, and events are not commands', () => {
    expect(parseHostEvent(commandEnvelope({ seq: 1, command: { type: 'stop' } }))).toBeNull();
    expect(parseHostCommand(envelope({ type: 'ready' }))).toBeNull();
  });
});

describe('events', () => {
  const status: HostStatus = {
    seq: 3,
    state: 'playing',
    videoTime: 42.123,
    duration: 213,
    muted: true,
    sampledAt: 1_797_190_000_000,
  };

  it('survive a round trip through the envelope', () => {
    const events: HostEvent[] = [
      { type: 'ready' },
      { type: 'quality', quality: 'hd1080' },
      { type: 'error', code: 153 },
      { type: 'status', status },
    ];
    for (const event of events) expect(parseHostEvent(envelope(event))).toEqual(event);
  });

  it('are rejected when a status field is missing or of the wrong type', () => {
    const wire = (patch: Record<string, unknown>) =>
      parseHostEvent({ ...envelope({ type: 'status', status }), status: { ...status, ...patch } });
    expect(wire({})).not.toBeNull();
    expect(wire({ seq: undefined })).toBeNull();
    expect(wire({ seq: 0.5 })).toBeNull();
    expect(wire({ state: 'dancing' })).toBeNull();
    expect(wire({ videoTime: '42' })).toBeNull();
    expect(wire({ videoTime: -1 })).toBeNull();
    expect(wire({ duration: Number.NaN })).toBeNull();
    expect(wire({ muted: 'yes' })).toBeNull();
    expect(wire({ sampledAt: undefined })).toBeNull();
    expect(parseHostEvent({ channel: PLAYER_CHANNEL, type: 'status' })).toBeNull();
  });

  it('keep only the documented status fields', () => {
    const parsed = parseHostEvent({
      ...envelope({ type: 'status', status }),
      status: { ...status, videoData: { title: 'not part of the protocol' } },
    });
    expect(parsed).toEqual({ type: 'status', status });
  });

  it('are rejected when they are not ours', () => {
    // Shapes the YouTube widget API or dev tooling post around; none may be mistaken for ours.
    expect(parseHostEvent('{"event":"infoDelivery","info":{"currentTime":1}}')).toBeNull();
    expect(parseHostEvent({ event: 'onReady', id: 1 })).toBeNull();
    expect(parseHostEvent({ source: 'react-devtools-bridge' })).toBeNull();
    expect(parseHostEvent({ channel: PLAYER_CHANNEL, type: 'error', code: '153' })).toBeNull();
    expect(parseHostEvent({ channel: PLAYER_CHANNEL, type: 'error', code: 1.5 })).toBeNull();
  });
});

describe('player errors', () => {
  it('describes the documented codes', () => {
    expect(describePlayerError(153)).toMatch(/Referer/);
    expect(describePlayerError(101)).toBe(describePlayerError(150));
    expect(describePlayerError(999)).toMatch(/unknown/);
  });

  it('separates "this video cannot play" from "we are misconfigured"', () => {
    for (const code of [2, 5, 100, 101, 150]) expect(isVideoUnplayable(code)).toBe(true);
    // 153 is our bug (no Referer), not the video's: never skip to the next candidate for it.
    expect(isVideoUnplayable(153)).toBe(false);
  });
});
