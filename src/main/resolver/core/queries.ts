/**
 * The YouTube searches worth making for a track, best first (docs/BRIEF.md, "Resolver", item 3,
 * and item 4: "search with the original title").
 *
 * Searches are scarce: 100 a day in their own bucket (`quota.ts`). So the first query is the
 * one most likely to find the official video on its own, and the second is only for when the
 * first found nothing acceptable. Each query keeps Spotify's spelling, Turkish letters and all:
 * YouTube's search folds them itself, and the original spelling ranks the artist's own upload
 * higher than a fan's ASCII copy.
 *
 * Neither query adds words to exclude fan uploads ("-cover"): the scorer rules those out
 * anyway, and a minus would also exclude a song with that word in its title.
 */
import type { TrackQuery } from '../types';
import { comparisonForm } from './text';
import { parseTrack } from './track';

export interface SearchQuery {
  /** The `q` parameter of `search.list`. */
  readonly q: string;
  /** What this query is for, for the trace and the debug panel. */
  readonly purpose: string;
}

/**
 * How many main artists the first query names. Two covers a duet; past that the query is a
 * list of names, and the video's title usually names only the first one or two.
 */
export const QUERY_ARTISTS = 2;

/** Added to the second query to lift official uploads above the fan copies that buried them. */
const OFFICIAL_HINT = 'official video';

/**
 * At most two queries. Featured artists are left out: the main artist's upload may not credit
 * them, and their names would pull in their own songs. Version words (`Live at Brixton`,
 * `Kuzey Remix`) stay in both, since they are what tells the right video from the studio one.
 */
export function searchQueries(track: TrackQuery): SearchQuery[] {
  const parsed = parseTrack(track);
  if (comparisonForm(parsed.title) === '') return [];
  const version = parsed.version.words;
  const primary = parsed.artists[0] ?? '';

  const first = query([...parsed.artists.slice(0, QUERY_ARTISTS), parsed.title, ...version]);
  const second = query([
    primary,
    parsed.shortTitle,
    ...(version.length > 0 ? version : [OFFICIAL_HINT]),
  ]);

  const queries: SearchQuery[] = [
    {
      q: first,
      purpose:
        primary === ''
          ? 'the title alone: nobody is credited'
          : 'the artists and the title as Spotify spells them, without decorations',
    },
  ];
  if (comparisonForm(second) !== comparisonForm(first)) {
    queries.push({
      q: second,
      purpose:
        'only if the first finds nothing acceptable: the primary artist and the short title, ' +
        (version.length > 0 ? 'with the version words' : `with "${OFFICIAL_HINT}"`),
    });
  }
  return queries;
}

/**
 * Joins words into a query, defusing `search.list`'s operators: a `-` at the start of a word
 * means NOT and `|` means OR. A dash standing alone (`Interlude - Sevgilim`) goes too.
 */
function query(parts: readonly string[]): string {
  return parts
    .join(' ')
    .replace(/\|/gu, ' ')
    .replace(/(^|\s)[-\u2010-\u2015]+/gu, '$1')
    .replace(/\s+/gu, ' ')
    .trim();
}
