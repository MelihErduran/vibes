/**
 * Reading answers whose shape is not known until it is checked: the few guards every parser in
 * this directory uses, and the one rule they share about lists.
 *
 * That rule: an item that is not what the API documents is left out and the rest are kept,
 * unless every item is malformed. One odd item says little; a whole list of them says the
 * format changed, and that must not pass for an empty answer.
 *
 * A problem is described by the path of the field that did not fit (`items[3].snippet.title`),
 * never by its value, so it can go into a `SourceFailure` detail. Pure: no I/O.
 */

export type JsonObject = Readonly<Record<string, unknown>>;

export function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isText(value: unknown): value is string {
  return typeof value === 'string';
}

/** A parse that worked, or the path of the field that did not fit. */
export type Parsed<T> = { ok: true; value: T } | { ok: false; problem: string };

export function parsed<T>(value: T): Parsed<T> {
  return { ok: true, value };
}

export function problem(path: string): { ok: false; problem: string } {
  return { ok: false, problem: path };
}

/**
 * Reads the fields of one object, remembering the first that does not fit; `problem` is null
 * while all have. A field that does not fit reads as an empty value, so the caller can read on
 * and check `problem` once at the end.
 */
export interface FieldReader {
  /** A string that must be there. */
  text(key: string): string;
  /** A string, or null when the field is absent or null. */
  optionalText(key: string): string | null;
  flag(key: string): boolean;
  /** An object that must be there. */
  object(key: string): FieldReader;
  /** An object, or null when the field is absent or null. */
  optionalObject(key: string): FieldReader | null;
  /** A list of strings, or null when the field is absent or null. */
  optionalTextList(key: string): string[] | null;
  readonly problem: string | null;
}

export function fieldsOf(value: unknown, path: string): FieldReader {
  const shared = { problem: isObject(value) ? null : path };
  return readerFor(isObject(value) ? value : {}, path, shared);
}

function readerFor(
  object: JsonObject,
  path: string,
  shared: { problem: string | null },
): FieldReader {
  const bad = (key: string): void => {
    shared.problem ??= `${path}.${key}`;
  };
  const absent = (key: string): boolean => object[key] === undefined || object[key] === null;
  const nested = (key: string): FieldReader => {
    const value = object[key];
    if (!isObject(value)) bad(key);
    return readerFor(isObject(value) ? value : {}, `${path}.${key}`, shared);
  };
  return {
    text(key) {
      const value = object[key];
      if (isText(value)) return value;
      bad(key);
      return '';
    },
    optionalText(key) {
      if (absent(key)) return null;
      const value = object[key];
      if (isText(value)) return value;
      bad(key);
      return null;
    },
    flag(key) {
      const value = object[key];
      if (typeof value === 'boolean') return value;
      bad(key);
      return false;
    },
    object: nested,
    optionalObject(key) {
      return absent(key) ? null : nested(key);
    },
    optionalTextList(key) {
      if (absent(key)) return null;
      const value = object[key];
      if (Array.isArray(value) && value.every(isText)) return value;
      bad(key);
      return null;
    },
    get problem() {
      return shared.problem;
    },
  };
}

/**
 * Parses every item of a list. Malformed items are left out; if there were items and none of
 * them parsed, the first item's problem is the answer. `path` names the list, for that problem.
 */
export function eachItem<T>(
  items: readonly unknown[],
  path: string,
  parse: (item: unknown, path: string, index: number) => Parsed<T>,
): Parsed<T[]> {
  const values: T[] = [];
  let first: string | null = null;
  for (const [index, item] of items.entries()) {
    const result = parse(item, `${path}[${String(index)}]`, index);
    if (result.ok) values.push(result.value);
    else first ??= result.problem;
  }
  return values.length === 0 && first !== null ? problem(first) : parsed(values);
}
