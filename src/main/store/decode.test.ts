import { describe, expect, it } from 'vitest';
import type { VideoFacts } from '../resolver/types';
import {
  ARTIST_RECORD,
  STORED_CANDIDATE,
  TRACK_QUERY,
  VIDEO_FACTS,
  conforms,
  firstProblem,
  flagOf,
  isCount,
  isDay,
  isId,
  oneOf,
  parseJson,
  requireShape,
  requireValue,
} from './decode';
import { LOCAL_TRACK, testArtist, testCandidate, testFacts, testTrack, videoId } from './test-data';

describe('shapes', () => {
  it('accept the contract types', () => {
    expect(conforms(testTrack(1), TRACK_QUERY)).toBe(true);
    expect(conforms(LOCAL_TRACK, TRACK_QUERY)).toBe(true);
    expect(conforms(testCandidate(videoId(1)), STORED_CANDIDATE)).toBe(true);
    expect(conforms(testFacts(videoId(1), 0), VIDEO_FACTS)).toBe(true);
    expect(conforms(testArtist(), ARTIST_RECORD)).toBe(true);
  });

  it('name the first field that does not fit', () => {
    expect(firstProblem(testTrack(1, { kind: 'episode' as never }), TRACK_QUERY)).toBe('kind');
    expect(
      firstProblem(testFacts(videoId(1), 0, { madeForKids: 'no' as never }), VIDEO_FACTS),
    ).toBe('madeForKids');
    const withoutField: Partial<VideoFacts> = testFacts(videoId(1), 0);
    delete withoutField.licensedContent;
    expect(firstProblem(withoutField, VIDEO_FACTS)).toBe('licensedContent');
    expect(
      firstProblem(
        testCandidate(videoId(1), { reasons: [{ code: 'x', points: Number.NaN, detail: null }] }),
        STORED_CANDIDATE,
      ),
    ).toBe('reasons');
  });

  it('say "value" for something that is not an object', () => {
    for (const value of [null, undefined, 'text', 3, [testTrack(1)]]) {
      expect(firstProblem(value, TRACK_QUERY)).toBe('value');
    }
  });
});

describe('checks', () => {
  it('take counts and times as whole numbers from 0 that a double holds exactly', () => {
    for (const good of [0, 1, Number.MAX_SAFE_INTEGER]) expect(isCount(good)).toBe(true);
    for (const bad of [-1, 0.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53, '1', null]) {
      expect(isCount(bad)).toBe(false);
    }
  });

  it('take ids only when they have something in them', () => {
    expect(isId('a')).toBe(true);
    expect(isId('')).toBe(false);
    expect(isId(1)).toBe(false);
  });

  it('take a Pacific day as YYYY-MM-DD', () => {
    expect(isDay('2026-12-13')).toBe(true);
    for (const bad of ['2026-12-1', '2026/12/13', '2026-12-13 ', 20261213]) {
      expect(isDay(bad)).toBe(false);
    }
  });

  it('do not mistake inherited properties for enum members', () => {
    const check = oneOf({ a: true });
    expect(check('a')).toBe(true);
    for (const bad of ['toString', '__proto__', 'constructor', 'b']) expect(check(bad)).toBe(false);
  });

  it('read 0/1 columns as flags, and nothing else', () => {
    expect(flagOf(1)).toBe(true);
    expect(flagOf(0)).toBe(false);
    expect(flagOf(2)).toBeUndefined();
    expect(flagOf('1')).toBeUndefined();
    expect(flagOf(null)).toBeUndefined();
  });

  it('parse JSON, and give undefined for anything that is not', () => {
    expect(parseJson('[1,{"a":null}]')).toEqual([1, { a: null }]);
    expect(parseJson('null')).toBeNull();
    expect(parseJson('{')).toBeUndefined();
    expect(parseJson(Buffer.from('[]'))).toBeUndefined();
    expect(parseJson(null)).toBeUndefined();
  });
});

describe('errors', () => {
  it('name the field and never the value', () => {
    const track = testTrack(1, { durationSeconds: Number.NaN });
    expect(() => {
      requireShape(track, TRACK_QUERY, 'track');
    }).toThrow(new TypeError('store: track: durationSeconds does not fit its type'));
    expect(() => {
      requireValue('a secret value', isCount, 'limit');
    }).toThrow(new TypeError('store: limit does not fit its type'));
  });
});
