import { describe, expect, it } from 'vitest';
import {
  compactForm,
  comparisonForm,
  findAllPhrases,
  findPhrase,
  sameToken,
  tokensOf,
  wordCoverage,
} from './text';

const COMBINING_DOT_ABOVE = String.fromCodePoint(0x307);

describe('comparisonForm', () => {
  it('avoids the JavaScript İ trap', () => {
    // The trap itself, so the test fails loudly if the engine ever changes.
    expect('İ'.toLowerCase()).toBe(`i${COMBINING_DOT_ABOVE}`);
    expect(comparisonForm('İ')).toBe('i');
    expect(comparisonForm('SEVMEYİ DENEMEDİN')).not.toContain(COMBINING_DOT_ABOVE);
  });

  it.each<[string, string, string]>([
    ['Turkish capitals and the letters uploaders drop', 'SEVMEYİ DENEMEDİN', 'Sevmeyi Denemedin'],
    ['ğ, ş, ç, ö, ü, ı', 'Gökyüzü Işığı Çağrısı Şarkı', 'gokyuzu isigi cagrisi sarki'],
    ['dotted and dotless i in either case', 'IŞIK ışık İşık', 'isik isik isik'],
    ['typographic and straight apostrophes', 'Don’t Stop', "Don't Stop"],
    ['an apostrophe before a Turkish suffix', "İstanbul'da", 'Istanbulda'],
    ['an apostrophe dropped', 'Dont Stop', "Don't Stop"],
    ['& and "and"', 'Simon & Garfunkel', 'Simon and Garfunkel'],
    ['the Turkish "ve"', 'Sen ve Ben', 'Sen & Ben'],
    ['+ as and', 'Slowed + Reverb', 'slowed and reverb'],
    ["'n'", "Rock 'n' Roll", 'Rock and Roll'],
    ['an en dash, an em dash and a hyphen', 'Gölge – Sokak — Lambası', 'Gölge - Sokak - Lambası'],
    ['brackets of every shape', '【MV】 Song [Official] (Video)', 'mv song official video'],
    ['emoji and symbols', '🔥 Song ★ Official Video 🇹🇷', 'Song Official Video'],
    ['mathematical bold letters', '𝐎𝐟𝐟𝐢𝐜𝐢𝐚𝐥 𝐕𝐢𝐝𝐞𝐨', 'Official Video'],
    ['full-width letters', 'ＯＦＦＩＣＩＡＬ', 'official'],
    ['a ligature', 'ﬁre', 'fire'],
    ['dotted acronyms', 'B.o.B and N.W.A.', 'BOB NWA'],
    ['$ for s', 'A$AP Rocky, Ke$ha', 'ASAP Rocky Kesha'],
    ['Roman part numbers', 'Interlude Pt. II', 'Interlude Part 2'],
    ['decorative asterisks', '**Official Video**', 'official video'],
    ['German ß and Nordic ø', 'Straße Ørsted', 'strasse orsted'],
  ])('treats %s as the same', (_, a, b) => {
    expect(comparisonForm(a)).toBe(comparisonForm(b));
  });

  it.each<[string, string]>([
    ['Sokak Lambası', 'Sokak Çocukları'],
    ['Live Forever', 'Livestream Forever'],
    ['Official', 'Unofficial'],
    ['Part 2', 'Part 3'],
  ])('keeps %j and %j apart', (a, b) => {
    expect(comparisonForm(a)).not.toBe(comparisonForm(b));
  });

  it.each<[string, string]>([
    ['', ''],
    ['   ', ''],
    ['🔥🔥🔥', ''],
    ['- | -', ''],
    ['and', ''],
    ['Gölge', 'golge'],
    ['  Many   spaces  ', 'many spaces'],
    ['Track 07', 'track 07'],
    ['ＡＢＣ１２３', 'abc123'],
  ])('%j becomes %j', (input, output) => {
    expect(comparisonForm(input)).toBe(output);
  });

  it('keeps scripts other than Latin readable', () => {
    expect(comparisonForm('BTS (방탄소년단) ダイナマイト')).toBe('bts 방탄소년단 ダイナマイト');
    // Japanese voicing marks and Devanagari vowel signs are marks, but not diacritics.
    expect(comparisonForm('が')).toBe('が');
    expect(comparisonForm('गीत')).toBe('गीत');
  });

  it('keeps a censored word censored, and only that', () => {
    expect(tokensOf('F**k This')).toEqual(['f**k', 'this']);
    expect(tokensOf('sh*t')).toEqual(['sh*t']);
    expect(tokensOf('***')).toEqual([]);
  });

  it('reads a money sign inside a word as some letter, and elsewhere as nothing', () => {
    expect(tokensOf('FR££DOM')).toEqual(['fr**dom']);
    expect(tokensOf('M€ney Talks')).toEqual(['m*ney', 'talks']);
    // `$` is always an `s`, as before.
    expect(tokensOf('A$AP Rocky')).toEqual(['asap', 'rocky']);
    // A price, or a sign on its own, is not part of a word.
    expect(tokensOf('£5 Note')).toEqual(['5', 'note']);
    expect(tokensOf('100 € Bill')).toEqual(['100', 'bill']);
    expect(tokensOf('Love £ Money')).toEqual(['love', 'money']);
    // At the start of a word an asterisk is decoration (cleanAsterisks), so the sign goes.
    expect(tokensOf('£ove')).toEqual(['ove']);
  });

  it('never maps a word to a prototype key', () => {
    expect(tokensOf('Constructor Part ToString')).toEqual(['constructor', 'part', 'tostring']);
  });
});

describe('compactForm', () => {
  it.each<[string, string]>([
    ['BLOK3', 'Blok 3'],
    ['GölgeVEVO', 'Gölge VEVO'],
    ['The Weeknd', 'TheWeeknd'],
  ])('%j and %j are one word', (a, b) => {
    expect(compactForm(a)).toBe(compactForm(b));
  });
});

describe('sameToken', () => {
  it.each<[string, string, boolean]>([
    ['fuck', 'fuck', true],
    ['f**k', 'fuck', true],
    ['fuck', 'f*ck', true],
    ['f***', 'fucking', true],
    ['sh*t', 'shot', true],
    ['f**k', 'fork', true],
    ['f**k', 'fk', false],
    ['f**k', 'f**k', true],
    ['fr**dom', 'freedom', true],
    ['fr**dom', 'fr**dom', true],
    ['fr**dom', 'fandom', false],
    ['f**k', 's**t', false],
    ['song', 'sing', false],
    ['', 'song', false],
  ])('%j and %j: %s', (a, b, same) => {
    expect(sameToken(a, b)).toBe(same);
  });
});

describe('findPhrase', () => {
  const title = tokensOf('Gölge - Sokak Lambası (Official Video) | Sokak Lambası');

  it('finds consecutive words, from a position', () => {
    expect(findPhrase(title, tokensOf('Sokak Lambası'))).toBe(1);
    expect(findPhrase(title, tokensOf('Sokak Lambası'), 2)).toBe(5);
    expect(findAllPhrases(title, tokensOf('Sokak Lambası'))).toEqual([1, 5]);
  });

  it('does not find words out of order, apart, or nothing at all', () => {
    expect(findPhrase(title, tokensOf('Lambası Sokak'))).toBe(-1);
    expect(findPhrase(title, tokensOf('Gölge Lambası'))).toBe(-1);
    expect(findPhrase(title, [])).toBe(-1);
    expect(findPhrase([], tokensOf('Gölge'))).toBe(-1);
  });

  it('matches a title spelt with money signs to its plain spelling, either way round', () => {
    expect(
      findPhrase(tokensOf('PureSnow - FREEDOM (Official Music Video)'), tokensOf('FR££DOM')),
    ).toBe(1);
    expect(findPhrase(tokensOf('PureSnow - FR££DOM (Official Audio)'), tokensOf('Freedom'))).toBe(
      1,
    );
    expect(findPhrase(tokensOf('PureSnow - FR££DOM'), tokensOf('FR££DOM'))).toBe(1);
    expect(findPhrase(tokensOf('PureSnow - Fandom'), tokensOf('FR££DOM'))).toBe(-1);
  });

  it('matches a censored word to its full spelling', () => {
    expect(findPhrase(tokensOf('Artist - F**k Love (Official)'), tokensOf('Fuck Love'))).toBe(1);
  });
});

describe('wordCoverage', () => {
  it.each<[string, string, number]>([
    ['Sokak Lambası', 'Gölge - Sokak Lambası', 1],
    ['Gece Yarısı Rüyası', 'Gece Yarısı Rüyasi', 1],
    ['Gece Yarısı Rüyası', 'Gece Yarısı (Official)', 2 / 3],
    ['Sokak Lambası', 'Sokak Çocukları', 1 / 2],
    ['', 'anything', 0],
  ])('%j in %j: %d', (needle, haystack, share) => {
    expect(wordCoverage(tokensOf(needle), tokensOf(haystack))).toBeCloseTo(share, 10);
  });
});
