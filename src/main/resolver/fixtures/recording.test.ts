/**
 * The recording format: what the book keeps of a run's answers, reading a file back, and when a
 * recording may be used. Made-up tracks and ids throughout.
 */
import { describe, expect, it } from 'vitest';
import { song } from '../test-support';
import type { FixtureEntry } from './fixtures';
import {
  createRecordingBook,
  formatRecording,
  isExpired,
  parseRecording,
  RECORDING_MAX_AGE_MS,
  recordingStatus,
  type Recording,
} from './recording';
import { requestMeaning } from './requests';

const T0 = Date.UTC(2026, 11, 14, 18);
const DAY = 24 * 60 * 60 * 1_000;
const TRACK = song(1, 'Sokak Lambası', 'Gölge', 214);
const FIXTURE: FixtureEntry = {
  id: 'golge-sokak',
  kinds: [],
  track: TRACK,
  expect: null,
  note: null,
};
const NONE = { searches: 0, units: 0, freeRequests: 0 };

const SEARCH =
  'https://www.googleapis.com/youtube/v3/search?part=snippet&maxResults=25&q=G%C3%B6lge&regionCode=TR';
const VIDEOS = (ids: string) =>
  `https://www.googleapis.com/youtube/v3/videos?part=snippet&id=${ids}&fields=items(id)`;
const FREE = 'https://musicbrainz.org/ws/2/artist/x?inc=url-rels&fmt=json';

function meaning<K extends ReturnType<typeof requestMeaning>['kind']>(url: string, kind: K) {
  const found = requestMeaning(url);
  if (found.kind !== kind) throw new Error(`not a ${kind}: ${url}`);
  return found as Extract<ReturnType<typeof requestMeaning>, { kind: K }>;
}

function finish(book: ReturnType<typeof createRecordingBook>, recordedAt = T0): Recording {
  return book.finish({
    fixtureId: FIXTURE.id,
    track: TRACK,
    recordedAt,
    region: 'TR',
    spent: NONE,
  });
}

describe('requestMeaning', () => {
  it('reads a search by query and region, the rest as its shape', () => {
    expect(requestMeaning(SEARCH)).toEqual({
      kind: 'search',
      q: 'Gölge',
      regionCode: 'TR',
      shape: { maxResults: '25', part: 'snippet' },
    });
  });

  it('reads videos.list by ids, a free source by URL, and anything else as other', () => {
    expect(requestMeaning(VIDEOS('aaaaaaaaaaa,bbbbbbbbbbb'))).toEqual({
      kind: 'videos',
      videoIds: ['aaaaaaaaaaa', 'bbbbbbbbbbb'],
      shape: { fields: 'items(id)', part: 'snippet' },
    });
    expect(requestMeaning(FREE)).toEqual({ kind: 'free', source: 'musicbrainz', url: FREE });
    expect(requestMeaning('https://www.googleapis.com/youtube/v3/channels')).toEqual({
      kind: 'other',
      host: 'www.googleapis.com',
    });
    expect(requestMeaning('not a url')).toEqual({ kind: 'other', host: '' });
  });
});

describe('the recording book', () => {
  it('keeps the last answer to each free URL, and every attempt', () => {
    const book = createRecordingBook();
    const free = meaning(FREE, 'free');
    book.addFree(free, { status: 503, retryAfter: '1', location: null }, T0);
    book.addFree(free, null, T0 + 1);
    book.addFree(
      free,
      { status: 200, json: { relations: [] }, retryAfter: null, location: null },
      T0 + 2,
    );
    expect(finish(book).free).toEqual([
      {
        url: FREE,
        source: 'musicbrainz',
        attempts: [503, 'error', 200],
        answer: { status: 200, json: { relations: [] }, retryAfter: null, location: null },
        at: T0 + 2,
      },
    ]);
  });

  it('keeps video items by id, and what YouTube left out, the latest word winning', () => {
    const book = createRecordingBook();
    const item = (id: string) => ({ id, snippet: { title: id } });
    expect(
      book.addVideos(meaning(VIDEOS('aaaaaaaaaaa,bbbbbbbbbbb'), 'videos'), {
        items: [item('aaaaaaaaaaa'), { id: 'not an id' }],
      }),
    ).toBeNull();
    expect(book.knowsVideo('bbbbbbbbbbb')).toBe(true);
    // Later it came back.
    book.addVideos(meaning(VIDEOS('bbbbbbbbbbb'), 'videos'), { items: [item('bbbbbbbbbbb')] });
    const recording = finish(book);
    expect(Object.keys(recording.videos.items)).toEqual(['aaaaaaaaaaa', 'bbbbbbbbbbb']);
    expect(recording.videos.missing).toEqual([]);
    expect(recording.videos.shape).toEqual({ fields: 'items(id)', part: 'snippet' });
    expect(book.knowsVideo('ccccccccccc')).toBe(false);
  });

  it('refuses a videos.list answer it cannot keep', () => {
    const book = createRecordingBook();
    expect(book.addVideos(meaning(VIDEOS('aaaaaaaaaaa'), 'videos'), { nope: [] })).toBe(
      'a videos.list answer without items',
    );
    book.addVideos(meaning(VIDEOS('aaaaaaaaaaa'), 'videos'), { items: [] });
    const other = 'https://www.googleapis.com/youtube/v3/videos?part=id&id=aaaaaaaaaaa';
    expect(book.addVideos(meaning(other, 'videos'), { items: [] })).toContain(
      'different parameters',
    );
  });

  it('keeps searches by query and region, and lists the ids they found', () => {
    const book = createRecordingBook();
    const body = {
      items: [{ id: { videoId: 'aaaaaaaaaaa' } }, { id: { videoId: 'bbbbbbbbbbb' } }],
    };
    book.addSearch(meaning(SEARCH, 'search'), body, T0);
    expect(book.hasSearch('Gölge', 'TR')).toBe(true);
    expect(book.hasSearch('Gölge', null)).toBe(false);
    expect(book.searchedIds()).toEqual(['aaaaaaaaaaa', 'bbbbbbbbbbb']);
    expect(finish(book).searches).toEqual([
      { q: 'Gölge', regionCode: 'TR', shape: { maxResults: '25', part: 'snippet' }, at: T0, body },
    ]);
  });
});

describe('reading a recording back', () => {
  it('reads what it wrote', () => {
    const book = createRecordingBook();
    book.addSearch(meaning(SEARCH, 'search'), { items: [] }, T0);
    const recording = finish(book);
    expect(parseRecording(formatRecording(recording))).toEqual({ ok: true, recording });
  });

  it('refuses another format, or a part that is not what a recording holds', () => {
    const good = JSON.parse(formatRecording(finish(createRecordingBook()))) as Record<
      string,
      unknown
    >;
    /** What is wrong with the recording after `change`, or null if nothing is. */
    const problem = (change: Record<string, unknown>) => {
      const result = parseRecording(JSON.stringify({ ...good, ...change }));
      return result.ok ? null : result.problem;
    };
    expect(parseRecording('{')).toEqual({ ok: false, problem: 'it is not JSON' });
    expect(parseRecording('[]')).toEqual({ ok: false, problem: 'it is not a JSON object' });
    expect(problem({ format: 2 })).toBe('it is in format 2, not 1');
    expect(problem({ format: undefined })).toBe('it is in format none, not 1');
    expect(problem({ track: { uri: 'x' } })).toBe('its track is not what a recording holds');
    expect(problem({ videos: { shape: null, items: { 'not an id': {} }, missing: [] } })).toBe(
      'its videos is not what a recording holds',
    );
    expect(
      problem({ free: [{ url: FREE, source: 'elsewhere', attempts: [], answer: null, at: 0 }] }),
    ).toBe('its free is not what a recording holds');
    expect(problem({})).toBeNull();
  });
});

describe('recordingStatus', () => {
  const recording = finish(createRecordingBook());

  it('is usable for its own fixture and track, younger than 30 days', () => {
    expect(recordingStatus(recording, FIXTURE, T0 + DAY)).toEqual({ usable: true, ageMs: DAY });
  });

  it('is not for another fixture, a track that has changed, or a time to come', () => {
    expect(recordingStatus(recording, { ...FIXTURE, id: 'other' }, T0)).toMatchObject({
      usable: false,
    });
    const changed = { ...FIXTURE, track: { ...TRACK, durationSeconds: 215 } };
    expect(recordingStatus(recording, changed, T0)).toEqual({
      usable: false,
      why: 'the fixture track has changed since it was recorded',
    });
    expect(recordingStatus(recording, FIXTURE, T0 - 1)).toMatchObject({ usable: false });
  });

  it('is not once it is 30 days old: YouTube API data may be kept no longer', () => {
    expect(RECORDING_MAX_AGE_MS).toBe(30 * DAY);
    expect(isExpired(T0, T0 + 30 * DAY - 1)).toBe(false);
    expect(isExpired(T0, T0 + 30 * DAY)).toBe(true);
    expect(recordingStatus(recording, FIXTURE, T0 + 30 * DAY)).toEqual({
      usable: false,
      why: 'it is older than 30 days (YouTube API data, D-031)',
    });
  });
});
