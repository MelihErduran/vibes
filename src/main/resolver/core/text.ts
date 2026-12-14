/**
 * Text in comparison form: what the resolver compares when it asks whether a YouTube title
 * names the song that is playing (docs/BRIEF.md, "Resolver", item 4: "Turkish-aware matching").
 *
 * Searches use a title as Spotify spells it; comparisons never do. A Spotify title and a
 * YouTube title for the same song differ in ways that carry no meaning: case and ALL-CAPS
 * stylisation; Turkish letters typed without their marks (`Sevmeyi Denemedin` for `SEVMEYİ
 * DENEMEDİN`); straight or typographic apostrophes and quotes; dashes of every width; brackets
 * of every shape; emoji, and the decorative Unicode "fonts" uploaders use (`𝐎𝐟𝐟𝐢𝐜𝐢𝐚𝐥`);
 * `&`, "and" or the Turkish "ve"; dotted acronyms; `$` for `s` in artist names; other money
 * signs standing in for letters (`FR££DOM`); Roman or Arabic part numbers; and words censored
 * with asterisks. The comparison form erases those
 * differences and keeps everything else, as a list of lower-case tokens.
 *
 * The JavaScript trap the brief names: `'İ'.toLowerCase()` is `i` followed by U+0307 COMBINING
 * DOT ABOVE, which never equals a plain `i`. Here the marks go before the case is folded, and
 * casing is never locale-dependent: `toLocaleLowerCase('tr')` would turn every English `I` into
 * a dotless `ı`.
 */

/**
 * Letters that Unicode does not split into a base letter and a mark, so stripping marks would
 * leave them alone. `ı` is the one that matters: uploaders type `i` for it, and `I` is its
 * capital in Turkish. `İ` would decompose by itself; it is listed so the trap is visible here.
 */
const UNDECOMPOSABLE: Readonly<Record<string, string>> = {
  ı: 'i',
  İ: 'i',
  ß: 'ss',
  ẞ: 'ss',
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
  Ð: 'd',
  þ: 'th',
  Þ: 'th',
  ħ: 'h',
  Ħ: 'h',
};
const UNDECOMPOSABLE_PATTERN = new RegExp(`[${Object.keys(UNDECOMPOSABLE).join('')}]`, 'gu');

/**
 * The marks that go: the combining diacritical blocks (the accents, cedillas and breves that
 * Latin, Greek and Cyrillic letters decompose into, and the extended and supplementary blocks
 * "zalgo" text piles on), and the variation selectors that turn a symbol into an emoji.
 * Deliberately not every mark (`\p{M}`): Devanagari vowel signs and the Japanese voicing marks
 * are marks too, and removing them would change the word, not its spelling.
 */
const DIACRITIC_BLOCKS: readonly (readonly [number, number])[] = [
  [0x0300, 0x036f],
  [0x1ab0, 0x1aff],
  [0x1dc0, 0x1dff],
  [0x20d0, 0x20ff],
  [0xfe00, 0xfe0f],
  [0xfe20, 0xfe2f],
  [0xe0100, 0xe01ef],
];

function withoutDiacritic(mark: string): string {
  const code = mark.codePointAt(0) ?? 0;
  return DIACRITIC_BLOCKS.some(([first, last]) => code >= first && code <= last) ? '' : mark;
}

/** Apostrophes vanish rather than split a word: `Don’t` and `dont`, `İstanbul'da` and `Istanbulda`. */
const APOSTROPHES = /['\u2018\u2019\u201b\u02bb\u02bc`\u00b4\u2032]/gu;

/** `$` used as a letter: `A$AP`, `Ke$ha`. A `$` before a digit is a price and goes. */
const DOLLAR_AS_S = /(?<=\p{L})\$|\$(?=\p{L})/gu;

/**
 * Any other money sign written as a letter: `FR££DOM` for `FREEDOM`. Which letter it stands for
 * is the artist's choice (`£` is an `E` there and an `L` elsewhere), so it is not guessed: each
 * sign becomes a censoring asterisk, "some letter here", and `sameToken` does the rest. Like
 * `$`, a sign next to no letter is a price and goes.
 */
const MONEY_AS_LETTER = /(?<=\p{L})(?:(?!\$)\p{Sc})+|(?:(?!\$)\p{Sc})+(?=\p{L})/gu;

/** Single letters joined by dots, `B.o.B` or `N.W.A.`, written as one word. */
const DOTTED_ACRONYM = /(?<![\p{L}\p{N}])(?:\p{L}\.){2,}/gu;

/**
 * Anything that is not a letter, a digit or a censoring asterisk separates tokens. The marks
 * still standing belong to their letter (see DIACRITIC_BLOCKS).
 */
const SEPARATORS = /[^\p{L}\p{M}\p{N}*]+/gu;

/**
 * Words for "and" in the languages the library is in, dropped so that `Sen & Ben`, `Sen ve
 * Ben` and `Sen and Ben` compare equal, as do `Slowed + Reverb` and `slowed and reverb`. `n`
 * is the "'n'" in `Rock 'n' Roll` and `Guns N' Roses`.
 */
const CONNECTORS: ReadonlySet<string> = new Set(['and', 've', 'n']);

/** Words after which a Roman numeral is a number: `Part II` is `Part 2`. */
const NUMBERED: ReadonlySet<string> = new Set([
  'part',
  'vol',
  'volume',
  'chapter',
  'bolum',
  'kisim',
]);
/** Maps, not object literals: a title word such as `constructor` must not find a prototype key. */
const ROMAN: ReadonlyMap<string, string> = new Map(
  ['i', 'ii', 'iii', 'iv', 'v', 'vi', 'vii', 'viii', 'ix', 'x'].map((numeral, i) => [
    numeral,
    String(i + 1),
  ]),
);
/** Abbreviations spelt out, so `Pt. 2` and `Part 2` agree. */
const ABBREVIATIONS: ReadonlyMap<string, string> = new Map([['pt', 'part']]);

/**
 * An asterisk at the end of a word censors it when it follows at most this many letters
 * (`f***`, `sh**`); after a longer word it is decoration (`**Official Video**`).
 */
const CENSORED_PREFIX_MAX = 3;

/** The comparison form of `text` as tokens. Empty for text with no letters or digits. */
export function tokensOf(text: string): string[] {
  const folded = text
    .replace(UNDECOMPOSABLE_PATTERN, (letter) => UNDECOMPOSABLE[letter] ?? letter)
    // NFKD rather than the brief's NFD: it also folds full-width letters, ligatures and the
    // mathematical "bold" and "script" alphabets uploaders decorate titles with.
    .normalize('NFKD')
    .replace(/\p{M}/gu, withoutDiacritic)
    .toLowerCase()
    .replace(APOSTROPHES, '')
    .replace(DOLLAR_AS_S, 's')
    .replace(MONEY_AS_LETTER, (signs) => '*'.repeat(signs.length))
    .replace(DOTTED_ACRONYM, (acronym) => acronym.replaceAll('.', ''))
    .replace(SEPARATORS, ' ');

  const tokens: string[] = [];
  for (const raw of folded.split(' ')) {
    const token = cleanAsterisks(raw).normalize('NFC');
    if (!/[\p{L}\p{N}]/u.test(token) || CONNECTORS.has(token)) continue;
    const previous = tokens.at(-1);
    const roman = previous !== undefined && NUMBERED.has(previous) ? ROMAN.get(token) : undefined;
    tokens.push(roman ?? ABBREVIATIONS.get(token) ?? token);
  }
  return tokens;
}

/** The comparison form of `text`: its tokens joined by single spaces. */
export function comparisonForm(text: string): string {
  return tokensOf(text).join(' ');
}

/** The comparison form with no spaces at all, for names written as one word: `BLOK3`, `Blok 3`. */
export function compactForm(text: string): string {
  return tokensOf(text).join('');
}

function cleanAsterisks(token: string): string {
  const trimmed = token.replace(/^\*+/u, '');
  const trailing = /\*+$/u.exec(trimmed);
  if (trailing === null) return trimmed;
  const prefix = trimmed.slice(0, trailing.index);
  return prefix.replaceAll('*', '').length > CENSORED_PREFIX_MAX ? prefix : trimmed;
}

/**
 * Whether two tokens are the same word. A token with asterisks in it is a censored word (or one
 * spelt with money signs, MONEY_AS_LETTER), and each run of asterisks stands for one or more
 * letters: `f**k` is `fuck`, `sh*t` is `shit`, `fr**dom` is `freedom`.
 */
export function sameToken(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.includes('*') === b.includes('*')) return false;
  const [pattern, word] = a.includes('*') ? [a, b] : [b, a];
  return new RegExp(`^${pattern.replace(/\*+/gu, '\\p{L}+')}$`, 'u').test(word);
}

/**
 * Where `needle` first appears in `haystack` as consecutive tokens, at or after `from`; -1 if
 * it does not. An empty needle is never found: it would match anything.
 */
export function findPhrase(
  haystack: readonly string[],
  needle: readonly string[],
  from = 0,
): number {
  if (needle.length === 0) return -1;
  for (let start = Math.max(0, from); start + needle.length <= haystack.length; start++) {
    if (needle.every((token, i) => sameToken(haystack[start + i] ?? '', token))) return start;
  }
  return -1;
}

/** Every position at which `needle` appears in `haystack`, without overlaps. */
export function findAllPhrases(haystack: readonly string[], needle: readonly string[]): number[] {
  const found: number[] = [];
  for (let at = findPhrase(haystack, needle); at >= 0;) {
    found.push(at);
    at = findPhrase(haystack, needle, at + needle.length);
  }
  return found;
}

/**
 * The share of `needle`'s tokens that appear anywhere in `haystack`, from 0 to 1. It tolerates
 * what an exact phrase does not: a word misspelt or dropped by an uploader, or a changed word
 * order. 0 for an empty needle.
 */
export function wordCoverage(needle: readonly string[], haystack: readonly string[]): number {
  if (needle.length === 0) return 0;
  const found = needle.filter((token) => haystack.some((other) => sameToken(other, token)));
  return found.length / needle.length;
}
