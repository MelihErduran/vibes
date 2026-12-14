/**
 * Finding the vocabulary's cue phrases (`vocabulary.ts`) in a title, a channel name or a
 * description, as whole words in comparison form (`text.ts`).
 *
 * A phrase is compiled once into tokens. In a phrase, `#` stands for any number, so `# hours`
 * matches `10 hours`; nothing else is special.
 */
import { sameToken, tokensOf } from './text';

/** A cue phrase in comparison form, as it was written in the vocabulary. */
export interface Phrase {
  readonly text: string;
  readonly tokens: readonly string[];
}

const ANY_NUMBER = '#';

/** Compiles one phrase. A phrase with no words in it is a mistake in the vocabulary. */
export function compilePhrase(text: string): Phrase {
  const tokens = text
    .split(/\s+/u)
    .flatMap((word) => (word === ANY_NUMBER ? [ANY_NUMBER] : tokensOf(word)));
  if (tokens.length === 0) throw new Error(`cue phrase ${JSON.stringify(text)} has no words`);
  return { text, tokens };
}

export function compilePhrases(texts: readonly string[]): readonly Phrase[] {
  return texts.map(compilePhrase);
}

/** The comparison forms of single-word entries, for quick membership tests. */
export function wordSet(texts: readonly string[]): ReadonlySet<string> {
  return new Set(texts.map((text) => tokensOf(text).join(' ')));
}

function tokenMatches(token: string, cue: string): boolean {
  return cue === ANY_NUMBER ? /^\d+$/u.test(token) : sameToken(token, cue);
}

/** Whether `phrase` appears in `tokens` starting exactly at `start`. */
function matchesAt(tokens: readonly string[], phrase: Phrase, start: number): boolean {
  return phrase.tokens.every((cue, i) => tokenMatches(tokens[start + i] ?? '', cue));
}

/** One place a phrase was found: tokens `start` (inclusive) to `end` (exclusive). */
export interface PhraseMatch<T> {
  readonly start: number;
  readonly end: number;
  readonly phrase: Phrase;
  readonly value: T;
}

/** Every occurrence of every phrase in `tokens`, labelled with the value it stands for. */
export function findPhrases<T>(
  tokens: readonly string[],
  table: readonly { phrase: Phrase; value: T }[],
): PhraseMatch<T>[] {
  const matches: PhraseMatch<T>[] = [];
  for (const { phrase, value } of table) {
    for (let start = 0; start + phrase.tokens.length <= tokens.length; start++) {
      if (matchesAt(tokens, phrase, start)) {
        matches.push({ start, end: start + phrase.tokens.length, phrase, value });
      }
    }
  }
  return matches;
}

/** The first phrase of `phrases` found in `tokens`, or null. */
export function firstPhrase(tokens: readonly string[], phrases: readonly Phrase[]): Phrase | null {
  for (const phrase of phrases) {
    for (let start = 0; start + phrase.tokens.length <= tokens.length; start++) {
      if (matchesAt(tokens, phrase, start)) return phrase;
    }
  }
  return null;
}

/** Whether `tokens` begins with one of `phrases`. */
export function startsWithPhrase(tokens: readonly string[], phrases: readonly Phrase[]): boolean {
  return phrases.some((phrase) => matchesAt(tokens, phrase, 0));
}

/**
 * Drops every match that lies inside a longer one, so the most specific phrase speaks:
 * `tiny desk concert` hides `concert`, `lyric video` hides `video`.
 */
export function longestMatches<T>(matches: readonly PhraseMatch<T>[]): PhraseMatch<T>[] {
  return matches.filter(
    (match) =>
      !matches.some(
        (other) =>
          other.end - other.start > match.end - match.start &&
          other.start <= match.start &&
          other.end >= match.end,
      ),
  );
}

/** A copy of `tokens` with the given spans blanked out, so no phrase can match across them. */
export function mask(
  tokens: readonly string[],
  spans: readonly { start: number; end: number }[],
): string[] {
  const masked = [...tokens];
  for (const { start, end } of spans) masked.fill('', start, end);
  return masked;
}
