/**
 * HTML character references in the titles `search.list` returns: YouTube escapes them
 * (`Don&#39;t`, `Gölge &amp; Ayaz`), while `videos.list` gives plain text. Only search snippets
 * need this.
 */

/**
 * The named references that turn up in YouTube titles and descriptions. Unknown names are left
 * as they are rather than guessed.
 */
const NAMED: ReadonlyMap<string, string> = new Map([
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['quot', '"'],
  ['apos', "'"],
  ['nbsp', '\u00a0'],
  ['ndash', '\u2013'],
  ['mdash', '\u2014'],
  ['lsquo', '\u2018'],
  ['rsquo', '\u2019'],
  ['ldquo', '\u201c'],
  ['rdquo', '\u201d'],
  ['hellip', '\u2026'],
  ['copy', '\u00a9'],
  ['reg', '\u00ae'],
  ['trade', '\u2122'],
]);

const REFERENCE = /&(?:#(\d+)|#[xX]([\da-fA-F]+)|([A-Za-z][A-Za-z\d]*));/gu;

/** What HTML substitutes for a reference to no character, a surrogate or past Unicode's end. */
const REPLACEMENT = '\ufffd';

/**
 * Decodes numeric (`&#39;`, `&#x27;`) and the common named references, in one pass: `&amp;lt;`
 * becomes `&lt;`, not `<`.
 */
export function decodeHtmlEntities(text: string): string {
  return text.replace(
    REFERENCE,
    (whole: string, decimal?: string, hex?: string, name?: string): string => {
      if (name !== undefined) return NAMED.get(name) ?? whole;
      const code = decimal === undefined ? parseInt(hex ?? '', 16) : parseInt(decimal, 10);
      const valid =
        Number.isFinite(code) &&
        code > 0 &&
        code <= 0x10ffff &&
        !(code >= 0xd800 && code <= 0xdfff);
      return valid ? String.fromCodePoint(code) : REPLACEMENT;
    },
  );
}
