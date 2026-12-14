/**
 * The resolver's real-world fixtures: about ten songs from the owner's Spotify library, kept in
 * `tracks.json` next to this file, and the strict parser that every reader of that file goes
 * through (docs/BRIEF.md, M2).
 *
 * How the file is made. The owner runs `npm run fixtures:capture` (scripts/fixtures-capture.mjs)
 * and plays the songs in Spotify; it records each one exactly as Spotify reports it and appends
 * it with empty `kinds`, `expect: null` and `note: null`. He then labels the entries by hand. A
 * later run keeps every entry already there as it is (matched by `uri`) and only appends.
 *
 *   [
 *     {
 *       "id": "test-artist-test-song-feat-guest",
 *       "kinds": ["feat"],
 *       "track": {
 *         "uri": "spotify:track:...",
 *         "kind": "track",
 *         "name": "Test Song (feat. Guest)",
 *         "artist": "Test Artist",
 *         "album": "Test Album",
 *         "albumArtist": "Test Artist",
 *         "durationSeconds": 215.04
 *       },
 *       "expect": { "verdict": "video", "videoIds": ["M7lc1UVf-VE"] },
 *       "note": null
 *     }
 *   ]
 *
 * - `track` is a `TrackQuery` exactly as the app would hand it to the resolver: titles are not
 *   tidied, because "feat." and "- Remastered 2011" spellings are what the tests are about, and
 *   `durationSeconds` is Spotify's (shorter than the catalogue's by the crossfade time when
 *   crossfade is on; D-011).
 * - `expect` is null until the owner has confirmed the right answer.
 *
 * `recordings/` in this directory holds the recorded API responses for these tracks (YouTube
 * search and `videos.list`, the free sources), written by `npm run fixtures:record` (record.ts),
 * so that replay.test.ts and `npm run fixtures:report` can replay a real lookup without the
 * network. It stays out of git, because YouTube API data may not be stored for more than 30
 * days (CLAUDE.md); a test that needs a recording skips when it is missing or too old.
 *
 * Pure: no I/O, no clock. scripts/fixtures-capture.mjs loads this file with Node's own type
 * stripping, not through Vite, so it keeps to two rules: runtime imports are relative (the
 * `@shared/` alias is fine only in `import type`, which is erased), and only TypeScript that
 * can be erased is used (no enums, namespaces or parameter properties). The script's test
 * (capture-command.test.ts) fails if either is broken.
 */
import { DURATION_LIMITS_SECONDS, classifyTrackId } from '../../now-playing/macos/helper-protocol';
import { isVideoId } from '../../../shared/player-protocol';
import type { IdleReason } from '@shared/now-playing';
import type { TrackQuery } from '../types';

// ---- The format -----------------------------------------------------------------------------

/** What a fixture stands for: the kinds of track the brief asks for, plus `other`. */
export type FixtureKind =
  /** A Turkish song with an official music video. */
  | 'turkish-music-video'
  /** An English song whose official video has a long intro before the song starts. */
  | 'english-long-intro'
  /** A song whose only official clip is a visualizer. */
  | 'visualizer-only'
  /** A deep cut with no video at all: the right answer is no video. */
  | 'deep-cut-no-video'
  /** A live recording, such as "Song - Live at Somewhere". */
  | 'live-version'
  | 'remix'
  /** A title with "feat." (or "ft.", "with ...") in it, spelled as Spotify spells it. */
  | 'feat'
  /** A title (or artist) with ğ, ş, ı or İ. */
  | 'turkish-letters'
  | 'other';

/** Every kind, with what it means: keyed by the union, so a new kind needs a description. */
export const FIXTURE_KIND_DESCRIPTIONS: Readonly<Record<FixtureKind, string>> = {
  'turkish-music-video': 'a Turkish song with an official music video',
  'english-long-intro': 'an English song whose video has a long intro before the song starts',
  'visualizer-only': 'a song whose only official clip is a visualizer',
  'deep-cut-no-video': 'a deep cut with no video: the right answer is no video',
  'live-version': 'a live recording',
  remix: 'a remix',
  feat: 'a "feat." track',
  'turkish-letters': 'a title or artist with ğ, ş, ı or İ',
  other: 'anything else worth testing',
};

export const FIXTURE_KINDS = Object.keys(FIXTURE_KIND_DESCRIPTIONS) as readonly FixtureKind[];

/** The right answer for a track, once the owner has confirmed it. */
export type FixtureExpectation =
  /** Each of these videos is an acceptable pick (YouTube video ids). */
  | { verdict: 'video'; videoIds: string[] }
  /** No video is right for this track: the resolver should find nothing it would show. */
  | { verdict: 'no-video' };

export interface FixtureEntry {
  /** A short slug, unique in the file, that tests refer to the entry by. */
  id: string;
  /** What the track stands for. Empty until someone labels it. */
  kinds: FixtureKind[];
  /** Exactly as Spotify reported it. */
  track: TrackQuery;
  /** Null while the right answer is unknown. */
  expect: FixtureExpectation | null;
  note: string | null;
}

/** Slugs: lower-case ASCII letters and digits in hyphen-separated words. */
const ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_ID_LENGTH = 64;
/** Derived ids are cut at a word boundary at about this length. */
const DERIVED_ID_LENGTH = 48;

const ENTRY_FIELDS = ['id', 'kinds', 'track', 'expect', 'note'] as const;
const TRACK_FIELDS = [
  'uri',
  'kind',
  'name',
  'artist',
  'album',
  'albumArtist',
  'durationSeconds',
] as const;

// ---- Parsing --------------------------------------------------------------------------------

/** One thing wrong with the file, said so that it can be found and fixed by hand. */
export interface FixtureProblem {
  /** The entry's position in the file, from 1; null for a problem with the file as a whole. */
  entry: number | null;
  /** The entry's id, when it has a usable one. */
  id: string | null;
  /** Where in the entry, such as `track.durationSeconds`; null for the entry as a whole. */
  field: string | null;
  message: string;
}

export type FixtureFileCheck =
  { ok: true; entries: FixtureEntry[] } | { ok: false; problems: FixtureProblem[] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A value for an error message: short, and `nothing` for a missing one. */
function show(value: unknown): string {
  if (value === undefined) return 'nothing';
  const text = JSON.stringify(value);
  return text.length > 60 ? `${text.slice(0, 57)}...` : text;
}

function list(values: readonly string[]): string {
  return values.map((value) => JSON.stringify(value)).join(', ');
}

type Report = (field: string | null, message: string) => void;

/** Reports unknown and missing fields. True when the object has exactly `fields`. */
function checkFields(
  value: Record<string, unknown>,
  fields: readonly string[],
  prefix: string,
  report: Report,
): boolean {
  let ok = true;
  for (const key of Object.keys(value)) {
    if (!fields.includes(key)) {
      report(`${prefix}${key}`, `is not a field here (the fields are ${list(fields)})`);
      ok = false;
    }
  }
  for (const key of fields) {
    if (!Object.hasOwn(value, key)) {
      report(`${prefix}${key}`, 'is missing');
      ok = false;
    }
  }
  return ok;
}

// The checks below say nothing about a missing field: `checkFields` has reported it.

function checkKinds(value: unknown, report: Report): FixtureKind[] | null {
  if (!Array.isArray(value)) {
    if (value !== undefined) {
      report('kinds', `must be a list of kinds, empty until labelled (got ${show(value)})`);
    }
    return null;
  }
  const items: unknown[] = value;
  const kinds: FixtureKind[] = [];
  let ok = true;
  for (const [index, item] of items.entries()) {
    const kind = FIXTURE_KINDS.find((known) => known === item);
    if (kind === undefined) {
      report(`kinds[${index}]`, `must be one of ${list(FIXTURE_KINDS)} (got ${show(item)})`);
      ok = false;
    } else if (kinds.includes(kind)) {
      report(`kinds[${index}]`, `${show(kind)} is listed twice`);
      ok = false;
    } else {
      kinds.push(kind);
    }
  }
  return ok ? kinds : null;
}

/** What a URI that is not a song names, for the message that says so. */
const NOT_A_SONG: Readonly<Record<IdleReason, string>> = {
  'no-track': 'empty',
  ad: 'an ad',
  episode: 'a podcast episode',
  unsupported: 'not a song',
};

function checkTrack(value: unknown, report: Report): TrackQuery | null {
  if (!isRecord(value)) {
    if (value !== undefined) {
      report('track', `must be an object with ${list(TRACK_FIELDS)} (got ${show(value)})`);
    }
    return null;
  }
  let ok = checkFields(value, TRACK_FIELDS, 'track.', report);
  const { uri, kind, name, artist, album, albumArtist, durationSeconds } = value;

  let uriKind: TrackQuery['kind'] | null = null;
  if (typeof uri !== 'string') {
    if (uri !== undefined) report('track.uri', `must be a string (got ${show(uri)})`);
    ok = false;
  } else {
    const what = classifyTrackId(uri);
    if ('kind' in what) {
      uriKind = what.kind;
    } else {
      report(
        'track.uri',
        `must be a spotify:track: or spotify:local: URI (got ${show(uri)}, which is ${NOT_A_SONG[what.idle]})`,
      );
      ok = false;
    }
  }
  if (kind !== 'track' && kind !== 'local') {
    if (kind !== undefined) report('track.kind', `must be "track" or "local" (got ${show(kind)})`);
    ok = false;
  } else if (uriKind !== null && kind !== uriKind) {
    report('track.kind', `must be ${show(uriKind)} for this uri (got ${show(kind)})`);
    ok = false;
  }
  for (const [key, text] of Object.entries({ name, artist, album, albumArtist })) {
    if (typeof text !== 'string' && text !== undefined) {
      report(`track.${key}`, `must be a string, empty if Spotify gave none (got ${show(text)})`);
      ok = false;
    }
  }
  const { min, max } = DURATION_LIMITS_SECONDS;
  if (
    typeof durationSeconds !== 'number' ||
    !Number.isFinite(durationSeconds) ||
    durationSeconds < min ||
    durationSeconds > max
  ) {
    if (durationSeconds !== undefined) {
      report(
        'track.durationSeconds',
        `must be a number of seconds from ${min} to ${max} (got ${show(durationSeconds)})`,
      );
    }
    ok = false;
  }

  if (
    !ok ||
    typeof uri !== 'string' ||
    (kind !== 'track' && kind !== 'local') ||
    typeof name !== 'string' ||
    typeof artist !== 'string' ||
    typeof album !== 'string' ||
    typeof albumArtist !== 'string' ||
    typeof durationSeconds !== 'number'
  ) {
    return null;
  }
  return { uri, kind, name, artist, album, albumArtist, durationSeconds };
}

const EXPECT_SHAPES = '{"verdict": "video", "videoIds": [...]}, {"verdict": "no-video"} or null';

/** `undefined` when it is not valid; null is a valid "not known yet". */
function checkExpect(value: unknown, report: Report): FixtureExpectation | null | undefined {
  if (value === null) return null;
  if (!isRecord(value)) {
    if (value !== undefined) report('expect', `must be ${EXPECT_SHAPES} (got ${show(value)})`);
    return undefined;
  }
  if (value.verdict === 'no-video') {
    return checkFields(value, ['verdict'], 'expect.', report) ? { verdict: 'no-video' } : undefined;
  }
  if (value.verdict !== 'video') {
    report('expect.verdict', `must be "video" or "no-video" (got ${show(value.verdict)})`);
    return undefined;
  }
  let ok = checkFields(value, ['verdict', 'videoIds'], 'expect.', report);
  const { videoIds } = value;
  if (!Array.isArray(videoIds) || videoIds.length === 0) {
    if (videoIds !== undefined) {
      report(
        'expect.videoIds',
        `must list at least one YouTube video id; use {"verdict": "no-video"} when none is right (got ${show(videoIds)})`,
      );
    }
    return undefined;
  }
  const items: unknown[] = videoIds;
  const ids: string[] = [];
  for (const [index, item] of items.entries()) {
    if (!isVideoId(item)) {
      report(
        `expect.videoIds[${index}]`,
        `must be an 11-character YouTube video id, not a URL (got ${show(item)})`,
      );
      ok = false;
    } else if (ids.includes(item)) {
      report(`expect.videoIds[${index}]`, `${show(item)} is listed twice`);
      ok = false;
    } else {
      ids.push(item);
    }
  }
  return ok ? { verdict: 'video', videoIds: ids } : undefined;
}

function checkNote(value: unknown, report: Report): string | null | undefined {
  if (value === null) return null;
  if (typeof value !== 'string' || value.trim() === '') {
    if (value !== undefined)
      report('note', `must be some text, or null for none (got ${show(value)})`);
    return undefined;
  }
  return value;
}

function checkEntry(value: unknown, report: Report): FixtureEntry | null {
  if (!isRecord(value)) {
    report(null, `must be an object with the fields ${list(ENTRY_FIELDS)} (got ${show(value)})`);
    return null;
  }
  let ok = checkFields(value, ENTRY_FIELDS, '', report);
  const { id } = value;
  if (typeof id !== 'string' || !ID_PATTERN.test(id) || id.length > MAX_ID_LENGTH) {
    if (id !== undefined) {
      report(
        'id',
        `must be a slug of lower-case ASCII letters, digits and hyphens, at most ${MAX_ID_LENGTH} long, such as "artist-title" (got ${show(id)})`,
      );
    }
    ok = false;
  }
  const kinds = checkKinds(value.kinds, report);
  const track = checkTrack(value.track, report);
  const expect = checkExpect(value.expect, report);
  const note = checkNote(value.note, report);
  if (
    !ok ||
    typeof id !== 'string' ||
    kinds === null ||
    track === null ||
    expect === undefined ||
    note === undefined
  ) {
    return null;
  }
  return { id, kinds, track, expect, note };
}

/** Checks a parsed fixture file: an array of entries, ids and track URIs each used once. */
export function checkFixtures(value: unknown): FixtureFileCheck {
  const problems: FixtureProblem[] = [];
  if (!Array.isArray(value)) {
    problems.push({
      entry: null,
      id: null,
      field: null,
      message: `the file must hold a JSON array of entries (got ${show(value)})`,
    });
    return { ok: false, problems };
  }

  const entries: FixtureEntry[] = [];
  const byId = new Map<string, number>();
  const byUri = new Map<string, number>();
  value.forEach((item: unknown, index) => {
    const entry = index + 1;
    // Named in messages even when it is not a valid id: it is how the entry is found.
    const id = isRecord(item) && typeof item.id === 'string' && item.id !== '' ? item.id : null;
    const report: Report = (field, message) => {
      problems.push({ entry, id, field, message });
    };
    const checked = checkEntry(item, report);
    if (checked === null) return;

    const sameId = byId.get(checked.id);
    if (sameId === undefined) byId.set(checked.id, entry);
    else report('id', `${show(checked.id)} is also the id of entry ${sameId}`);
    const sameUri = byUri.get(checked.track.uri);
    if (sameUri === undefined) byUri.set(checked.track.uri, entry);
    else report('track.uri', `is the same track as entry ${sameUri}`);
    if (sameId === undefined && sameUri === undefined) entries.push(checked);
  });
  return problems.length === 0 ? { ok: true, entries } : { ok: false, problems };
}

/** The text without a byte order mark, which editors sometimes add and JSON.parse refuses. */
function withoutBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/** Checks the text of a fixture file. */
export function checkFixtureFile(text: string): FixtureFileCheck {
  let value: unknown;
  try {
    value = JSON.parse(withoutBom(text));
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { ok: false, problems: [{ entry: null, id: null, field: null, message: reason }] };
  }
  return checkFixtures(value);
}

/** One problem as a line of text: `entry 3 ("some-id"), track.uri: is missing`. */
export function describeProblem(problem: FixtureProblem): string {
  if (problem.entry === null) return problem.message;
  const id = problem.id === null ? '' : ` (${show(problem.id)})`;
  const field = problem.field === null ? '' : `, ${problem.field}`;
  return `entry ${problem.entry}${id}${field}: ${problem.message}`;
}

/** The entries of a fixture file. Throws an Error that lists every problem, one per line. */
export function parseFixtureFile(text: string): FixtureEntry[] {
  const checked = checkFixtureFile(text);
  if (checked.ok) return checked.entries;
  const lines = checked.problems.map((problem) => `  ${describeProblem(problem)}`);
  throw new Error(`not a valid fixture file:\n${lines.join('\n')}`);
}

// ---- Writing --------------------------------------------------------------------------------

/** Prettier's line width for this repo (.prettierrc.json). */
const PRINT_WIDTH = 100;

function printJson(value: unknown, indent: string, column: number, trailing: number): string {
  const inner = `${indent}  `;
  if (Array.isArray(value)) {
    const items: unknown[] = value;
    if (items.length === 0) return '[]';
    if (items.every((item) => typeof item === 'string')) {
      const flat = `[${items.map((item) => JSON.stringify(item)).join(', ')}]`;
      if (column + flat.length + trailing <= PRINT_WIDTH) return flat;
    }
    const lines = items.map(
      (item, index) =>
        inner + printJson(item, inner, inner.length, index < items.length - 1 ? 1 : 0),
    );
    return `[\n${lines.join(',\n')}\n${indent}]`;
  }
  if (isRecord(value)) {
    const fields = Object.entries(value);
    if (fields.length === 0) return '{}';
    const lines = fields.map(([key, item], index) => {
      const head = `${inner}${JSON.stringify(key)}: `;
      return head + printJson(item, inner, head.length, index < fields.length - 1 ? 1 : 0);
    });
    return `{\n${lines.join(',\n')}\n${indent}}`;
  }
  return JSON.stringify(value);
}

/**
 * JSON text as Prettier leaves it in this repo, so that the capture script's output needs no
 * formatting pass and shows no noise in a diff. Prettier keeps an object expanded when it was
 * written expanded, so every object here is; an array of strings goes on one line when it fits
 * in 100 columns (measured in UTF-16 units, the same as Prettier's for ASCII, which is all such
 * arrays hold here: kinds and video ids); every other array is one item per line. A test
 * compares this with Prettier itself.
 */
export function formatFixtureJson(value: unknown): string {
  return `${printJson(value, '', 0, 0)}\n`;
}

// ---- Ids and merging ------------------------------------------------------------------------

/** Letters that Unicode decomposition does not take back to ASCII. */
const LETTERS: Readonly<Record<string, string>> = {
  ı: 'i',
  İ: 'i',
  ß: 'ss',
  æ: 'ae',
  Æ: 'ae',
  œ: 'oe',
  Œ: 'oe',
  ø: 'o',
  Ø: 'o',
  ł: 'l',
  Ł: 'l',
  đ: 'd',
  Đ: 'd',
  ð: 'd',
  þ: 'th',
  '&': ' and ',
};

/** Lower-case ASCII words joined by hyphens: "Işığı Söndür" becomes `isigi-sondur`. */
export function slugify(text: string): string {
  return Array.from(text, (character) => LETTERS[character] ?? character)
    .join('')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * A new entry's id: artist and title as a slug, cut at a word boundary to about 48 characters,
 * with `-2`, `-3`... if it is taken. `track` when neither gives any ASCII (a title in another
 * script).
 */
export function fixtureId(
  track: Pick<TrackQuery, 'artist' | 'name'>,
  taken: ReadonlySet<string>,
): string {
  let base = slugify(`${track.artist} ${track.name}`);
  if (base.length > DERIVED_ID_LENGTH) {
    const cut = base.slice(0, DERIVED_ID_LENGTH + 1);
    const boundary = cut.lastIndexOf('-');
    base = boundary > 0 ? cut.slice(0, boundary) : cut.slice(0, DERIVED_ID_LENGTH);
  }
  if (base === '') base = 'track';
  if (!taken.has(base)) return base;
  for (let suffix = 2; ; suffix += 1) {
    const id = `${base}-${suffix}`;
    if (!taken.has(id)) return id;
  }
}

/** A captured track as a new, unlabelled entry. */
export function newFixtureEntry(track: TrackQuery, taken: ReadonlySet<string>): FixtureEntry {
  return {
    id: fixtureId(track, taken),
    kinds: [],
    track: {
      uri: track.uri,
      kind: track.kind,
      name: track.name,
      artist: track.artist,
      album: track.album,
      albumArtist: track.albumArtist,
      durationSeconds: track.durationSeconds,
    },
    expect: null,
    note: null,
  };
}

export interface FixtureMerge {
  /** The whole file to write: the entries that were there, as they were, then the new ones. */
  text: string;
  /** Entries made for captured tracks the file did not have, in the order they were captured. */
  added: FixtureEntry[];
  /** Entries the file already had for captured tracks: left as they are. */
  existing: FixtureEntry[];
  /** How many entries the file has after the merge. */
  total: number;
}

/**
 * Adds captured tracks to a fixture file. `current` is the file's text, or null when there is
 * no file yet. Entries already there are kept exactly as they are (their JSON values, in their
 * own field order), matched by `uri`, so labels and expectations survive another capture. The
 * result is formatted as Prettier would leave it, and is checked before it is returned. Throws
 * if `current` is not a valid fixture file.
 */
export function mergeFixtureFile(
  current: string | null,
  captured: readonly TrackQuery[],
): FixtureMerge {
  const entries = current === null ? [] : parseFixtureFile(current);
  const kept: unknown[] = current === null ? [] : (JSON.parse(withoutBom(current)) as unknown[]);
  const byUri = new Map(entries.map((entry) => [entry.track.uri, entry]));
  const taken = new Set(entries.map((entry) => entry.id));

  const added: FixtureEntry[] = [];
  const existing: FixtureEntry[] = [];
  for (const track of captured) {
    const there = byUri.get(track.uri);
    if (there !== undefined) {
      if (!existing.includes(there) && !added.includes(there)) existing.push(there);
      continue;
    }
    const entry = newFixtureEntry(track, taken);
    added.push(entry);
    byUri.set(track.uri, entry);
    taken.add(entry.id);
  }

  const text = formatFixtureJson([...kept, ...added]);
  // The file this writes must read back; if it does not, that is a bug here, not in the input.
  const total = parseFixtureFile(text).length;
  return { text, added, existing, total };
}
