import { describe, expect, it } from 'vitest';
import {
  INITIAL_SNAPSHOT,
  parseNowPlayingSnapshot,
  positionAt,
  type ClockAnchor,
  type NowPlayingSnapshot,
  type TrackInfo,
} from './now-playing';

const track: TrackInfo = {
  uri: 'spotify:track:4uLU6hMCjMI75M1A2tKUQC',
  kind: 'track',
  name: 'Şarkı',
  artist: 'Sanatçı',
  album: 'Albüm',
  albumArtist: 'Sanatçı',
  durationSeconds: 213.6,
  artworkUrl: 'https://i.scdn.co/image/ab67616d0000b273abcdef',
};

const anchor: ClockAnchor = { position: 42.5, at: 1_797_190_000_000, playing: true };

const playing: NowPlayingSnapshot = {
  playback: { status: 'track', track, anchor },
  lastEvent: { type: 'track', at: 1_797_189_990_000 },
};

describe('positionAt', () => {
  it('advances with the wall clock while playing', () => {
    expect(positionAt(anchor, anchor.at)).toBe(42.5);
    expect(positionAt(anchor, anchor.at + 1500)).toBeCloseTo(44);
  });

  it('stays put while paused, whatever the time', () => {
    const paused = { ...anchor, playing: false };
    expect(positionAt(paused, anchor.at + 60_000)).toBe(42.5);
    expect(positionAt(paused, anchor.at - 60_000)).toBe(42.5);
  });

  it('never goes below 0', () => {
    expect(positionAt({ position: 0.2, at: 1000, playing: true }, 0)).toBe(0);
    expect(positionAt({ position: -0.03, at: 1000, playing: false }, 1000)).toBe(0);
  });

  it('stops at the duration when one is given, and only then', () => {
    expect(positionAt(anchor, anchor.at + 600_000, 213.6)).toBe(213.6);
    expect(positionAt(anchor, anchor.at + 600_000)).toBeCloseTo(642.5);
    expect(positionAt(anchor, anchor.at + 1000, 213.6)).toBeCloseTo(43.5);
  });
});

describe('parseNowPlayingSnapshot', () => {
  it('accepts every well-formed shape unchanged', () => {
    const valid: NowPlayingSnapshot[] = [
      INITIAL_SNAPSHOT,
      playing,
      { playback: { status: 'unavailable', reason: 'not-running' }, lastEvent: null },
      { playback: { status: 'unavailable', reason: 'not-authorized' }, lastEvent: null },
      { playback: { status: 'unavailable', reason: 'source-failed' }, lastEvent: null },
      { playback: { status: 'idle', reason: 'no-track' }, lastEvent: { type: 'lost', at: 5 } },
      { playback: { status: 'idle', reason: 'ad' }, lastEvent: { type: 'found', at: 5 } },
      { playback: { status: 'idle', reason: 'episode' }, lastEvent: { type: 'seek', at: 5 } },
      { playback: { status: 'idle', reason: 'unsupported' }, lastEvent: { type: 'track', at: 5 } },
      {
        playback: {
          status: 'track',
          track: { ...track, kind: 'local', uri: 'spotify:local:A:B:C:200', artworkUrl: null },
          anchor: { ...anchor, playing: false },
        },
        lastEvent: { type: 'pause', at: 1 },
      },
    ];
    for (const snapshot of valid) expect(parseNowPlayingSnapshot(snapshot)).toEqual(snapshot);
  });

  it('accepts a slightly negative anchor position (positionAt clamps it)', () => {
    const snapshot = {
      ...playing,
      playback: { status: 'track', track, anchor: { ...anchor, position: -0.02 } },
    };
    expect(parseNowPlayingSnapshot(snapshot)).toEqual(snapshot);
  });

  it('drops fields that are not part of the contract, at every level', () => {
    const parsed = parseNowPlayingSnapshot({
      ...playing,
      debug: 'x',
      playback: {
        status: 'track',
        extra: 1,
        track: { ...track, popularity: 99 },
        anchor: { ...anchor, source: 'jxa' },
      },
      lastEvent: { type: 'track', at: 1_797_189_990_000, previous: 'spotify:track:x' },
    });
    expect(parsed).toEqual(playing);
  });

  const withTrack = (patch: Record<string, unknown>) => ({
    ...playing,
    playback: { status: 'track', track: { ...track, ...patch }, anchor },
  });
  const withAnchor = (patch: Record<string, unknown>) => ({
    ...playing,
    playback: { status: 'track', track, anchor: { ...anchor, ...patch } },
  });

  it.each<[string, unknown]>([
    ['null', null],
    ['a string', 'track'],
    ['an array', [playing]],
    ['no playback', { lastEvent: null }],
    ['no lastEvent', { playback: playing.playback }],
    ['an unknown status', { ...playing, playback: { status: 'buffering' } }],
    [
      'an unknown unavailable reason',
      { ...INITIAL_SNAPSHOT, playback: { status: 'unavailable', reason: 'asleep' } },
    ],
    [
      'an idle reason under unavailable',
      { ...INITIAL_SNAPSHOT, playback: { status: 'unavailable', reason: 'ad' } },
    ],
    [
      'an unknown idle reason',
      { ...INITIAL_SNAPSHOT, playback: { status: 'idle', reason: 'radio' } },
    ],
    [
      'the unsupported idle reason under unavailable',
      { ...INITIAL_SNAPSHOT, playback: { status: 'unavailable', reason: 'unsupported' } },
    ],
    [
      'an inherited property as a reason',
      { ...INITIAL_SNAPSHOT, playback: { status: 'idle', reason: 'toString' } },
    ],
    ['a track without an anchor', { ...playing, playback: { status: 'track', track } }],
    ['an anchor without a track', { ...playing, playback: { status: 'track', anchor } }],
    ['a numeric uri', withTrack({ uri: 42 })],
    ['an unknown track kind', withTrack({ kind: 'episode' })],
    ['a missing name', withTrack({ name: undefined })],
    ['a null artist', withTrack({ artist: null })],
    ['a numeric album', withTrack({ album: 1 })],
    ['a missing album artist', withTrack({ albumArtist: undefined })],
    ['a duration in a string', withTrack({ durationSeconds: '213' })],
    ['a NaN duration', withTrack({ durationSeconds: Number.NaN })],
    ['an infinite duration', withTrack({ durationSeconds: Number.POSITIVE_INFINITY })],
    ['a negative duration', withTrack({ durationSeconds: -1 })],
    ['a missing artwork field', withTrack({ artworkUrl: undefined })],
    ['http artwork', withTrack({ artworkUrl: 'http://i.scdn.co/image/x' })],
    ['data: artwork', withTrack({ artworkUrl: 'data:image/png;base64,AAAA' })],
    ['javascript: artwork', withTrack({ artworkUrl: 'javascript:alert(1)' })],
    ['file: artwork', withTrack({ artworkUrl: 'file:///etc/passwd' })],
    ['artwork that is not a URL', withTrack({ artworkUrl: 'i.scdn.co/image/x' })],
    ['an empty artwork string', withTrack({ artworkUrl: '' })],
    ['a NaN position', withAnchor({ position: Number.NaN })],
    ['a position in a string', withAnchor({ position: '42' })],
    ['an infinite anchor time', withAnchor({ at: Number.NEGATIVE_INFINITY })],
    ['a missing anchor time', withAnchor({ at: undefined })],
    ['a numeric playing flag', withAnchor({ playing: 1 })],
    ['an unknown event type', { ...playing, lastEvent: { type: 'skip', at: 1 } }],
    ['an event without a time', { ...playing, lastEvent: { type: 'seek' } }],
    ['an event with a NaN time', { ...playing, lastEvent: { type: 'seek', at: Number.NaN } }],
    ['an event that is not an object', { ...playing, lastEvent: 'seek' }],
  ])('rejects %s', (_name, value) => {
    expect(parseNowPlayingSnapshot(value)).toBeNull();
  });

  it('returns a copy, not the object it was given', () => {
    const parsed = parseNowPlayingSnapshot(playing);
    expect(parsed).not.toBe(playing);
    expect(parsed?.playback).not.toBe(playing.playback);
  });
});
