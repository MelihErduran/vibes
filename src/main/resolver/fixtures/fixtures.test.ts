/**
 * The fixture file's parser, writer, ids and merge (fixtures.ts), and a check that the committed
 * tracks.json parses. The writer is compared with Prettier itself, which the repo already uses.
 */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { format, resolveConfig } from 'prettier';
import { describe, expect, it } from 'vitest';
import type { TrackQuery } from '../types';
import {
  FIXTURE_KINDS,
  checkFixtureFile,
  describeProblem,
  fixtureId,
  formatFixtureJson,
  mergeFixtureFile,
  parseFixtureFile,
  slugify,
  type FixtureEntry,
  type FixtureProblem,
} from './fixtures';

const TRACKS_FILE = fileURLToPath(new URL('./tracks.json', import.meta.url));

// Invented ids and names: nothing here comes from a real library.
const TRACK_ID = 'spotify:track:0000000000000000000001';
const OTHER_TRACK_ID = 'spotify:track:0000000000000000000002';
const LOCAL_ID = 'spotify:local:Test+Artist:Test+Album:Test+Song:215';
const VIDEO_ID = 'M7lc1UVf-VE';
const OTHER_VIDEO_ID = 'abcdefghij0';

function track(overrides: Partial<TrackQuery> = {}): TrackQuery {
  return {
    uri: TRACK_ID,
    kind: 'track',
    name: 'Test Song (feat. Guest)',
    artist: 'Test Artist',
    album: 'Test Album',
    albumArtist: 'Test Artist',
    durationSeconds: 215.04,
    ...overrides,
  };
}

/** A valid entry as plain JSON, with any field replaced (or, with `undefined`, removed). */
function entry(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const value: Record<string, unknown> = {
    id: 'test-artist-test-song',
    kinds: ['feat'],
    track: track(),
    expect: { verdict: 'video', videoIds: [VIDEO_ID] },
    note: null,
    ...overrides,
  };
  for (const [key, field] of Object.entries(value)) {
    if (field === undefined) Reflect.deleteProperty(value, key);
  }
  return value;
}

/** A valid entry whose track has fields replaced (or, with `undefined`, removed). */
function entryWithTrack(overrides: Record<string, unknown>): Record<string, unknown> {
  const value: Record<string, unknown> = { ...track(), ...overrides };
  for (const [key, field] of Object.entries(value)) {
    if (field === undefined) Reflect.deleteProperty(value, key);
  }
  return entry({ track: value });
}

function problemsOf(text: string): FixtureProblem[] {
  const checked = checkFixtureFile(text);
  if (checked.ok) throw new Error('expected the file to be refused');
  return checked.problems;
}

async function prettierFormat(text: string): Promise<string> {
  const config = (await resolveConfig(TRACKS_FILE)) ?? {};
  return format(text, { ...config, filepath: TRACKS_FILE });
}

describe('checkFixtureFile', () => {
  it('accepts an empty file and every shape an entry may take', () => {
    expect(checkFixtureFile('[]\n')).toEqual({ ok: true, entries: [] });

    const entries = [
      entry(),
      entry({
        id: 'test-artist-local-song',
        kinds: [],
        track: track({ uri: LOCAL_ID, kind: 'local', name: 'Local Song', albumArtist: '' }),
        expect: { verdict: 'no-video' },
        note: 'A home recording.',
      }),
      entry({
        id: 'ipek-ornek-isigi-sondur',
        kinds: ['turkish-music-video', 'turkish-letters'],
        track: track({ uri: OTHER_TRACK_ID, name: 'Işığı Söndür', artist: 'İpek Örnek' }),
        expect: null,
      }),
    ];
    const checked = checkFixtureFile(JSON.stringify(entries));
    expect(checked).toEqual({ ok: true, entries });
  });

  it('accepts a file that starts with a byte order mark', () => {
    expect(checkFixtureFile(String.fromCharCode(0xfeff) + JSON.stringify([entry()])).ok).toBe(true);
  });

  it('refuses text that is not JSON, or not an array', () => {
    expect(problemsOf('[{')).toEqual([
      { entry: null, id: null, field: null, message: expect.any(String) as string },
    ]);
    expect(problemsOf('{}')[0]?.message).toMatch(/must hold a JSON array of entries/);
  });

  // Each case breaks one thing in an otherwise valid entry and expects exactly one problem.
  const cases: [string, Record<string, unknown>, string | null, RegExp][] = [
    ['a missing field', entry({ note: undefined }), 'note', /is missing/],
    ['an unknown field', entry({ expects: null }), 'expects', /is not a field here/],
    ['an id that is not a slug', entry({ id: 'Test Song' }), 'id', /lower-case ASCII/],
    ['an id that is too long', entry({ id: 'a'.repeat(65) }), 'id', /at most 64/],
    ['kinds that are not a list', entry({ kinds: 'feat' }), 'kinds', /list of kinds/],
    ['an unknown kind', entry({ kinds: ['feat', 'cover'] }), 'kinds[1]', /must be one of/],
    ['a kind listed twice', entry({ kinds: ['feat', 'feat'] }), 'kinds[1]', /listed twice/],
    ['a track that is not an object', entry({ track: 'Test Song' }), 'track', /an object/],
    [
      'a track field missing',
      entryWithTrack({ albumArtist: undefined }),
      'track.albumArtist',
      /is missing/,
    ],
    [
      'an extra track field',
      entryWithTrack({ artworkUrl: 'https://i.scdn.co/image/0' }),
      'track.artworkUrl',
      /is not a field here/,
    ],
    [
      'an ad',
      entryWithTrack({ uri: 'spotify:ad:000000000000000000000000000000ad' }),
      'track.uri',
      /which is an ad/,
    ],
    [
      'a podcast episode',
      entryWithTrack({ uri: 'spotify:episode:0000000000000000000003' }),
      'track.uri',
      /which is a podcast episode/,
    ],
    [
      'an id of another kind',
      entryWithTrack({ uri: 'spotify:chapter:0000000000000000000004' }),
      'track.uri',
      /which is not a song/,
    ],
    [
      'a kind that does not match the uri',
      entryWithTrack({ uri: LOCAL_ID }),
      'track.kind',
      /must be "local" for this uri/,
    ],
    ['a kind that is not a song', entryWithTrack({ kind: 'episode' }), 'track.kind', /"track"/],
    ['a name that is not a string', entryWithTrack({ name: null }), 'track.name', /a string/],
    [
      'a duration in milliseconds',
      entryWithTrack({ durationSeconds: 215_040 }),
      'track.durationSeconds',
      /from 1 to 86400/,
    ],
    [
      'a duration under a second',
      entryWithTrack({ durationSeconds: 0.215 }),
      'track.durationSeconds',
      /seconds/,
    ],
    [
      'a duration that is a string',
      entryWithTrack({ durationSeconds: '215' }),
      'track.durationSeconds',
      /seconds/,
    ],
    ['an expectation that is a bare list', entry({ expect: [VIDEO_ID] }), 'expect', /verdict/],
    [
      'an unknown verdict',
      entry({ expect: { verdict: 'maybe' } }),
      'expect.verdict',
      /"video" or "no-video"/,
    ],
    [
      '"no-video" with video ids',
      entry({ expect: { verdict: 'no-video', videoIds: [VIDEO_ID] } }),
      'expect.videoIds',
      /is not a field here/,
    ],
    [
      '"video" without video ids',
      entry({ expect: { verdict: 'video' } }),
      'expect.videoIds',
      /is missing/,
    ],
    [
      'an empty list of videos',
      entry({ expect: { verdict: 'video', videoIds: [] } }),
      'expect.videoIds',
      /at least one/,
    ],
    [
      'a video URL instead of an id',
      entry({ expect: { verdict: 'video', videoIds: [`https://youtu.be/${VIDEO_ID}`] } }),
      'expect.videoIds[0]',
      /11-character YouTube video id/,
    ],
    [
      'a video listed twice',
      entry({ expect: { verdict: 'video', videoIds: [VIDEO_ID, OTHER_VIDEO_ID, VIDEO_ID] } }),
      'expect.videoIds[2]',
      /listed twice/,
    ],
    ['an empty note', entry({ note: '  ' }), 'note', /null for none/],
    ['a note that is not text', entry({ note: 3 }), 'note', /null for none/],
  ];

  it.each(cases)('refuses %s, naming the entry and the field', (_, value, field, message) => {
    const problems = problemsOf(JSON.stringify([value]));
    expect(problems).toHaveLength(1);
    const [problem] = problems;
    expect(problem).toMatchObject({ entry: 1, field });
    expect(problem?.message).toMatch(message);
  });

  it('names an entry by its id, even an invalid one', () => {
    const [problem] = problemsOf(JSON.stringify([entry({ id: 'Test Song' })]));
    expect(problem?.id).toBe('Test Song');
    const [none] = problemsOf(JSON.stringify([entry({ id: undefined })]));
    expect(none?.id).toBeNull();
  });

  it('refuses an id or a track used twice, pointing at the first', () => {
    const sameId = entry({ track: track({ uri: OTHER_TRACK_ID }) });
    expect(problemsOf(JSON.stringify([entry(), sameId]))).toEqual([
      {
        entry: 2,
        id: 'test-artist-test-song',
        field: 'id',
        message: '"test-artist-test-song" is also the id of entry 1',
      },
    ]);
    const sameTrack = entry({ id: 'another-id' });
    expect(problemsOf(JSON.stringify([entry(), sameTrack]))).toEqual([
      {
        entry: 2,
        id: 'another-id',
        field: 'track.uri',
        message: 'is the same track as entry 1',
      },
    ]);
  });

  it('reports every problem in the file at once', () => {
    const bad = entry({ id: 'bad', kinds: ['nope'], note: '', track: track({ uri: 'x' }) });
    const problems = problemsOf(JSON.stringify([entry(), bad, 7]));
    expect(problems.map(({ entry: at, field }) => [at, field])).toEqual([
      [2, 'kinds[0]'],
      [2, 'track.uri'],
      [2, 'note'],
      [3, null],
    ]);
  });

  it('lists the kinds the brief asks for, plus other', () => {
    expect(FIXTURE_KINDS).toEqual([
      'turkish-music-video',
      'english-long-intro',
      'visualizer-only',
      'deep-cut-no-video',
      'live-version',
      'remix',
      'feat',
      'turkish-letters',
      'other',
    ]);
  });
});

describe('parseFixtureFile', () => {
  it('returns the entries of a valid file', () => {
    expect(parseFixtureFile(JSON.stringify([entry()]))).toEqual([entry()]);
  });

  it('throws an error that says where every problem is', () => {
    const text = JSON.stringify([entry(), entryWithTrack({ uri: 'x', durationSeconds: 0 })]);
    expect(() => parseFixtureFile(text)).toThrow(
      [
        'not a valid fixture file:',
        '  entry 2 ("test-artist-test-song"), track.uri: must be a spotify:track: or spotify:local: URI (got "x", which is not a song)',
        '  entry 2 ("test-artist-test-song"), track.durationSeconds: must be a number of seconds from 1 to 86400 (got 0)',
      ].join('\n'),
    );
  });

  it('describes a problem with the whole file without an entry', () => {
    expect(describeProblem({ entry: null, id: null, field: null, message: 'oops' })).toBe('oops');
  });
});

describe('formatFixtureJson', () => {
  it('writes what Prettier leaves as it is', async () => {
    const entries: FixtureEntry[] = [
      {
        id: 'test-artist-test-song-feat-guest',
        kinds: ['feat', 'english-long-intro'],
        track: track(),
        expect: { verdict: 'video', videoIds: [VIDEO_ID, OTHER_VIDEO_ID] },
        note: 'The official video starts with a "long" intro.',
      },
      {
        id: 'ipek-ornek-isigi-sondur',
        kinds: [],
        track: track({ uri: OTHER_TRACK_ID, name: 'Işığı Söndür', artist: 'İpek Örnek' }),
        expect: { verdict: 'no-video' },
        note: null,
      },
    ];
    const text = formatFixtureJson(entries);
    expect(await prettierFormat(text)).toBe(text);
    expect(JSON.parse(text)).toEqual(entries);
    expect(formatFixtureJson([])).toBe('[]\n');
    expect(await prettierFormat('[]\n')).toBe('[]\n');
  });

  it('puts a list of strings on one line exactly when Prettier would', async () => {
    const layouts = new Set<string>();
    // Widths either side of 100 columns, as the last field of an object and before another.
    for (let length = 60; length <= 80; length += 1) {
      for (const last of [true, false]) {
        const ids = ['aaaaaaaaaaa', 'b'.repeat(length)];
        const value = [last ? { kinds: ids } : { kinds: ids, note: null }];
        const text = formatFixtureJson(value);
        expect(await prettierFormat(text)).toBe(text);
        layouts.add(text.includes('"kinds": [\n') ? 'broken' : 'flat');
      }
    }
    expect(layouts).toEqual(new Set(['flat', 'broken']));
  });

  it('writes empty lists and objects as Prettier does', async () => {
    const text = formatFixtureJson([{ kinds: [], other: {}, nested: { list: ['x'] } }]);
    expect(text).toContain('"kinds": [],');
    expect(text).toContain('"other": {},');
    expect(await prettierFormat(text)).toBe(text);
  });
});

describe('ids', () => {
  it('turns Turkish and other letters into plain ASCII', () => {
    expect(slugify('İpek Örnek Işığı Söndür')).toBe('ipek-ornek-isigi-sondur');
    expect(slugify('ĞÜŞİÖÇ ğüşıöç')).toBe('gusioc-gusioc');
    expect(slugify('Beyoncé & Jay-Z')).toBe('beyonce-and-jay-z');
    expect(slugify('Mötley Crüe – Straße (Live)')).toBe('motley-crue-strasse-live');
    expect(slugify('Ølstykke Łódź')).toBe('olstykke-lodz');
    expect(slugify('東京')).toBe('');
  });

  it('derives an id from artist and title, short and unused', () => {
    const taken = new Set(['test-artist-test-song']);
    expect(fixtureId({ artist: 'Test Artist', name: 'Other Song' }, taken)).toBe(
      'test-artist-other-song',
    );
    expect(fixtureId({ artist: 'Test Artist', name: 'Test Song' }, taken)).toBe(
      'test-artist-test-song-2',
    );
    taken.add('test-artist-test-song-2');
    expect(fixtureId({ artist: 'Test Artist', name: 'Test Song' }, taken)).toBe(
      'test-artist-test-song-3',
    );
    expect(fixtureId({ artist: '東京', name: '' }, new Set())).toBe('track');
    expect(fixtureId({ artist: '東京', name: '' }, new Set(['track']))).toBe('track-2');
  });

  it('cuts a long id at a word boundary', () => {
    const id = fixtureId(
      { artist: 'The Placeholders', name: 'Placeholder Anthem - Remastered 2011 Deluxe Edition' },
      new Set(),
    );
    expect(id).toBe('the-placeholders-placeholder-anthem-remastered');
    expect(id.length).toBeLessThanOrEqual(48);
    expect(fixtureId({ artist: 'x'.repeat(80), name: '' }, new Set())).toBe('x'.repeat(48));
  });
});

describe('mergeFixtureFile', () => {
  it('makes a file of new, unlabelled entries', async () => {
    const local = track({ uri: LOCAL_ID, kind: 'local', name: 'Local Song', albumArtist: '' });
    const merge = mergeFixtureFile(null, [track(), local]);
    expect(merge.added).toEqual([
      {
        id: 'test-artist-test-song-feat-guest',
        kinds: [],
        track: track(),
        expect: null,
        note: null,
      },
      { id: 'test-artist-local-song', kinds: [], track: local, expect: null, note: null },
    ]);
    expect(merge.existing).toEqual([]);
    expect(merge.total).toBe(2);
    expect(parseFixtureFile(merge.text)).toEqual(merge.added);
    expect(await prettierFormat(merge.text)).toBe(merge.text);
  });

  it('keeps the entries already there as they are and appends the rest', () => {
    // Labelled by hand, fields in another order, not formatted.
    const labelled = {
      note: 'Checked by hand.',
      expect: { videoIds: [VIDEO_ID], verdict: 'video' },
      id: 'test-artist-test-song',
      track: { ...track(), durationSeconds: 214.5 },
      kinds: ['feat'],
    };
    const current = JSON.stringify([labelled]);
    const sameNameOtherUri = track({ uri: OTHER_TRACK_ID, name: 'Test Song' });
    const merge = mergeFixtureFile(current, [track(), sameNameOtherUri, track()]);

    const written = JSON.parse(merge.text) as unknown[];
    expect(written[0]).toEqual(labelled);
    expect(Object.keys(written[0] as object)).toEqual(Object.keys(labelled));
    expect(merge.existing.map((there) => there.id)).toEqual(['test-artist-test-song']);
    expect(merge.added.map((added) => added.id)).toEqual(['test-artist-test-song-2']);
    expect(merge.total).toBe(2);
  });

  it('records a track captured twice once', () => {
    const merge = mergeFixtureFile('[]', [track(), track()]);
    expect(merge.added).toHaveLength(1);
    expect(merge.existing).toEqual([]);
  });

  it('refuses to merge into a file that is not valid', () => {
    expect(() => mergeFixtureFile('[{"id": "x"}]', [track()])).toThrow(/entry 1 \("x"\)/);
  });
});

describe('tracks.json', () => {
  it.runIf(existsSync(TRACKS_FILE))('parses', () => {
    expect(() => parseFixtureFile(readFileSync(TRACKS_FILE, 'utf8'))).not.toThrow();
  });
});
