/**
 * What Spotify says a track is, taken apart: the song's own title, who is credited, and which
 * version of the song it is (docs/BRIEF.md, "Resolver", item 4: "Strip 'feat.', '(with ...)',
 * 'prod.', '- Remastered' for matching while keeping live/remix flags").
 *
 * Spotify decorates titles in a few regular ways: a bracketed part (`(feat. Ayaz)`, `(Kuzey
 * Remix)`, `[Deluxe]`) or a part after a spaced dash (`- Remastered 2011`, `- Live at
 * Brixton`, `- Radio Edit`). Each part is read on its own and is one of: featured artists, a
 * producer credit, a version that changes which video is right (live, remix, acoustic,
 * instrumental, sped up or slowed), a decoration that does not, or none of these, in which case
 * it is part of the title (`(I Can't Get No) Satisfaction`). Parts that are none of these are
 * kept in `title` and dropped from `shortTitle`, so the matcher can try both.
 *
 * Titles keep Spotify's spelling, for search queries; matching puts them in comparison form.
 */
import type { TrackQuery } from '../types';
import { compilePhrases, firstPhrase, wordSet } from './phrases';
import { comparisonForm, tokensOf } from './text';
import {
  DECORATION_WORDS,
  FEATURING_WORDS,
  NOT_A_REMIXER,
  NO_ARTIST,
  PRODUCER_WORDS,
  SOUNDTRACK_WORDS,
  VERSION_CUES,
  type VersionFlag,
} from './vocabulary';

/** Which version of the song a track is. A plain studio recording has no flags. */
export interface TrackVersion {
  /** In a fixed order (VERSION_FLAGS), so equal versions compare equal. */
  readonly flags: readonly VersionFlag[];
  /** The remixer's name as Spotify writes it, when the track is a remix that names one. */
  readonly remixer: string | null;
  /** The version parts as written, for search queries: `Live at Brixton`, `Kuzey Remix`. */
  readonly words: readonly string[];
}

export interface ParsedTrack {
  /** The song's title in Spotify's spelling, without credits, versions or decorations. */
  readonly title: string;
  /** `title` without the parts the parser could not place either. Never empty if `title` is not. */
  readonly shortTitle: string;
  /** The artist field as given (or as recovered for a local file), for names with a comma in them. */
  readonly credit: string;
  /** The main artists, first the primary, in Spotify's spelling. Empty when nobody is credited. */
  readonly artists: readonly string[];
  /** Featured artists, from the artist field or the title. */
  readonly featured: readonly string[];
  readonly version: TrackVersion;
  /** The parts taken out of the title, as written, for the debug panel. */
  readonly removed: readonly string[];
  /** Null when Spotify gave no usable duration. */
  readonly durationSeconds: number | null;
}

export const VERSION_FLAGS: readonly VersionFlag[] = [
  'live',
  'acoustic',
  'remix',
  'instrumental',
  'altered',
];

const VERSION_PHRASES = VERSION_FLAGS.map((flag) => ({
  flag,
  phrases: compilePhrases(VERSION_CUES[flag]),
}));
const FEATURING = wordSet(FEATURING_WORDS);
const PRODUCER = wordSet(PRODUCER_WORDS);
const DECORATION = wordSet(DECORATION_WORDS);
const SOUNDTRACK = wordSet(SOUNDTRACK_WORDS);
const NOT_REMIXER = wordSet(NOT_A_REMIXER);
const NOBODY = wordSet(NO_ARTIST);

/**
 * Spotify writes a collaboration as `(with X)`, in lower case. Matching only that spelling keeps
 * a title such as `Stay (With Me)` whole.
 */
const WITH_CREDIT = /^\s*(?:with|w\/)\s+/u;
const LEADING_CREDIT_WORD = /^\s*(?:feat\.?|ft\.?|featuring|with|w\/)\s*/iu;
const BARE_FEATURING = /\s+(?:feat\.?|ft\.?|featuring)\s+/iu;
const CREDIT_SEPARATORS = /\s*,\s*|\s*\/\s*|\s+(?:&|x|×|vs\.?)\s+/iu;
const OPENERS = '([{【［（';
const CLOSERS = ')]}】］）';
const SPACED_DASH = /\s+[-\u2010-\u2015]\s+/uy;
const EDGE_JUNK = /^[\s\-\u2010-\u2015:|,]+|[\s\-\u2010-\u2015:|,]+$/gu;
const REMIX_WORD = /\b(?:remix|rmx|remixed|rework|reworked|bootleg)\b/iu;
const ORDINAL = /^\d+(?:st|nd|rd|th)?$/u;
const QUOTES = /["\u201c\u201d\u00ab\u00bb'\u2018\u2019]/u;
/** `03 - `, `03. ` or `03) ` before a local file's name: a track number from the file name. */
const TRACK_NUMBER = /^\d{1,3}\s*[-.)]\s+/u;
const ARTIST_THEN_TITLE = /^(.+?)\s+[-\u2010-\u2015]\s+(.+)$/u;

export function parseTrack(track: TrackQuery): ParsedTrack {
  let name = track.name.trim();
  let credit = track.artist.trim();
  const albumArtist = track.albumArtist.trim();
  if (credit === '' && albumArtist !== '' && !NOBODY.has(comparisonForm(albumArtist))) {
    credit = albumArtist;
  }
  if (track.kind === 'local') ({ name, credit } = recoverLocal(name, credit));

  const [mainCredit = '', featuredCredit = ''] = credit.split(BARE_FEATURING, 2);
  const title = parseTitle(name);
  const featured = unique([...splitCredit(featuredCredit), ...title.featured]);
  const featuredForms = new Set(featured.map(comparisonForm));
  const artists = unique(splitCredit(mainCredit)).filter(
    (artist) => !featuredForms.has(comparisonForm(artist)),
  );

  const duration = track.durationSeconds;
  return {
    title: title.title,
    shortTitle: title.shortTitle,
    credit,
    artists,
    featured,
    version: title.version,
    removed: title.removed,
    durationSeconds: Number.isFinite(duration) && duration > 0 ? duration : null,
  };
}

/**
 * A local file without tags reaches Spotify as its file name: `03 - Gölge - Sokak Lambası`.
 * The track number goes, and when no artist is credited, `Artist - Title` is split, unless the
 * part after the dash is itself a version or a decoration (`Sokak Lambası - Live`).
 */
function recoverLocal(name: string, credit: string): { name: string; credit: string } {
  const unnumbered = name.replace(TRACK_NUMBER, '');
  if (credit !== '') return { name: unnumbered, credit };
  const split = ARTIST_THEN_TITLE.exec(unnumbered);
  const [, artist, rest] = split ?? [];
  if (artist === undefined || rest === undefined) return { name: unnumbered, credit };
  if (classifyPart(rest).type !== 'title') return { name: unnumbered, credit };
  return { name: rest, credit: artist };
}

/** One artist field split into names: `Ezhel, Murda`, `Gölge & Ayaz`, `Gölge x Ayaz`. */
function splitCredit(text: string): string[] {
  return text
    .split(CREDIT_SEPARATORS)
    .map((part) => part.trim())
    .filter((part) => comparisonForm(part) !== '');
}

/** Drops later names that compare equal to an earlier one. */
function unique(names: readonly string[]): string[] {
  const seen = new Set<string>();
  return names.filter((name) => {
    const form = comparisonForm(name);
    if (seen.has(form)) return false;
    seen.add(form);
    return true;
  });
}

// ---- Titles ---------------------------------------------------------------------------------

type Part =
  | { type: 'featuring'; artists: string[] }
  | { type: 'producer' }
  | { type: 'version'; flags: VersionFlag[]; remixer: string | null }
  | { type: 'decoration' }
  | { type: 'title' };

/** What one bracketed or dashed part of a title is. */
function classifyPart(text: string): Part {
  const tokens = tokensOf(text);
  const first = tokens[0];
  if (first === undefined) return { type: 'decoration' };
  if (FEATURING.has(first) || WITH_CREDIT.test(text)) {
    return { type: 'featuring', artists: splitCredit(text.replace(LEADING_CREDIT_WORD, '')) };
  }
  if (PRODUCER.has(first)) return { type: 'producer' };

  const flags = VERSION_PHRASES.filter(({ phrases }) => firstPhrase(tokens, phrases) !== null).map(
    ({ flag }) => flag,
  );
  if (flags.length > 0) {
    return { type: 'version', flags, remixer: flags.includes('remix') ? remixerOf(text) : null };
  }
  return isDecoration(tokens, text) ? { type: 'decoration' } : { type: 'title' };
}

function isDecoration(tokens: readonly string[], text: string): boolean {
  if (
    tokens.every((token) => DECORATION.has(token) || SOUNDTRACK.has(token) || ORDINAL.test(token))
  ) {
    return true;
  }
  // `- From "Yeşilçam"`, `(From the Motion Picture Soundtrack)`.
  return (
    tokens[0] === 'from' && (QUOTES.test(text) || tokens.some((token) => SOUNDTRACK.has(token)))
  );
}

/** `Kuzey Remix` → `Kuzey`; `Remix by Kuzey` → `Kuzey`; `Official Remix` → null. */
function remixerOf(text: string): string | null {
  const word = REMIX_WORD.exec(text);
  if (word === null) return null;
  let name = text.slice(0, word.index);
  if (comparisonForm(name) === '') {
    name = /\bby\s+(.+)$/iu.exec(text.slice(word.index + word[0].length))?.[1] ?? '';
  }
  name = name.replace(EDGE_JUNK, '');
  return tokensOf(name).some((token) => !NOT_REMIXER.has(token)) ? name : null;
}

/** The tokens of a remixer's name that identify them: without "Official", "Club" and the like. */
export function remixerTokens(remixer: string): string[] {
  return tokensOf(remixer).filter((token) => !NOT_REMIXER.has(token));
}

type Item =
  | { type: 'text'; raw: string }
  | { type: 'bracket'; raw: string; inner: string }
  | { type: 'dash'; raw: string };

/** Splits a title into plain text, bracketed groups and spaced dashes, keeping every character. */
function scan(name: string): Item[] {
  const items: Item[] = [];
  let text = '';
  const flush = () => {
    if (text !== '') items.push({ type: 'text', raw: text });
    text = '';
  };
  let i = 0;
  while (i < name.length) {
    const char = name.charAt(i);
    if (OPENERS.includes(char)) {
      let close = i + 1;
      while (close < name.length && !CLOSERS.includes(name.charAt(close))) close++;
      if (close < name.length) {
        flush();
        items.push({
          type: 'bracket',
          raw: name.slice(i, close + 1),
          inner: name.slice(i + 1, close),
        });
        i = close + 1;
        continue;
      }
    }
    SPACED_DASH.lastIndex = i;
    const dash = SPACED_DASH.exec(name);
    if (dash !== null) {
      flush();
      items.push({ type: 'dash', raw: dash[0] });
      i += dash[0].length;
      continue;
    }
    text += char;
    i++;
  }
  flush();
  return items;
}

interface Piece {
  raw: string;
  /** `core`: the title itself. `unknown`: kept in `title`, not in `shortTitle`. `known`: removed. */
  role: 'core' | 'unknown' | 'known';
}

interface ParsedTitle {
  title: string;
  shortTitle: string;
  featured: string[];
  version: TrackVersion;
  removed: string[];
}

function parseTitle(name: string): ParsedTitle {
  const pieces: Piece[] = [];
  const featured: string[] = [];
  const flags = new Set<VersionFlag>();
  const words: string[] = [];
  const removed: string[] = [];
  let remixer: string | null = null;

  /** Records what a recognised part says; false if it is part of the title after all. */
  const take = (text: string): boolean => {
    const part = classifyPart(text);
    switch (part.type) {
      case 'title':
        return false;
      case 'featuring':
        featured.push(...part.artists);
        break;
      case 'version':
        for (const flag of part.flags) flags.add(flag);
        remixer ??= part.remixer;
        words.push(text.trim());
        break;
      case 'producer':
      case 'decoration':
        break;
    }
    removed.push(text.trim());
    return true;
  };

  const items = scan(name);
  let inHead = true;
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (item === undefined) continue;
    if (item.type === 'bracket') {
      pieces.push({ raw: item.raw, role: take(item.inner) ? 'known' : 'unknown' });
    } else if (item.type === 'text' && inHead) {
      pieces.push(...splitBareFeaturing(item.raw, featured, removed));
    } else if (item.type === 'dash') {
      inHead = false;
      // A dashed part runs to the next dash; its brackets are read on their own.
      const rest: Item[] = [];
      for (let j = i + 1; j < items.length && items[j]?.type !== 'dash'; j++) {
        const next = items[j];
        if (next !== undefined) rest.push(next);
      }
      const text = rest.map((part) => (part.type === 'text' ? part.raw : ' ')).join('');
      const role = take(text) ? 'known' : 'unknown';
      pieces.push({ raw: item.raw, role });
      for (const part of rest) {
        if (part.type === 'text') pieces.push({ raw: part.raw, role });
        else if (part.type === 'bracket') {
          pieces.push({ raw: part.raw, role: take(part.inner) ? 'known' : role });
        }
      }
      i += rest.length;
    }
  }

  const join = (roles: readonly Piece['role'][]) =>
    tidy(
      pieces
        .filter((piece) => roles.includes(piece.role))
        .map((piece) => piece.raw)
        .join(''),
    );
  const title = join(['core', 'unknown']) || tidy(name);
  const shortTitle = join(['core']) || title;
  return {
    title,
    shortTitle,
    featured,
    version: { flags: VERSION_FLAGS.filter((flag) => flags.has(flag)), remixer, words },
    removed,
  };
}

/** `Sokak Lambası feat. Ayaz`, without brackets: the credit after the word goes. */
function splitBareFeaturing(raw: string, featured: string[], removed: string[]): Piece[] {
  const match = BARE_FEATURING.exec(raw);
  if (match === null) return [{ raw, role: 'core' }];
  const credit = raw.slice(match.index + match[0].length);
  featured.push(...splitCredit(credit));
  removed.push(raw.slice(match.index).trim());
  return [
    { raw: raw.slice(0, match.index), role: 'core' },
    { raw: raw.slice(match.index), role: 'known' },
  ];
}

function tidy(text: string): string {
  return text.replace(/\s+/gu, ' ').replace(EDGE_JUNK, '').trim();
}
