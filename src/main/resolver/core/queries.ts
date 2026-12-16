/**
 * The YouTube searches worth making for a track, best first (docs/BRIEF.md, "Resolver", item 3,
 * and item 4: "search with the original title").
 *
 * Searches are scarce: 100 a day in their own bucket (`quota.ts`). So the first query is the
 * one most likely to find the official video on its own, and the second is only for when the
 * first found no video of the song. The third looks for something else: a live or studio clip,
 * for a song that turned out to have no official video (D-049). Each query keeps Spotify's spelling, Turkish letters and all:
 * YouTube's search folds them itself, and the original spelling ranks the artist's own upload
 * higher than a fan's ASCII copy.
 *
 * No query adds words to exclude fan uploads ("-cover"): the scorer rules those out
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
  /**
   * What it looks for, which decides when it is worth sending (pipeline.ts): the song's own
   * `video`, as long as the best so far is at most a live or studio clip; or such a `clip`, only
   * when there is nothing to show at all.
   */
  readonly wants: 'video' | 'clip';
}

/**
 * How many main artists the first query names. Two covers a duet; past that the query is a
 * list of names, and the video's title usually names only the first one or two.
 */
export const QUERY_ARTISTS = 2;

/** Added to the second query to lift official uploads above the fan copies that buried them. */
const OFFICIAL_HINT = 'official video';

/**
 * Added to the third query: the two words the cues for such clips share (vocabulary.ts).
 */
const CLIP_HINT = 'live session';

/**
 * At most three queries. Featured artists are left out: the main artist's upload may not credit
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
      wants: 'video',
    },
  ];
  if (comparisonForm(second) !== comparisonForm(first)) {
    queries.push({
      q: second,
      purpose:
        'only if the first finds nothing acceptable: the primary artist and the short title, ' +
        (version.length > 0 ? 'with the version words' : `with "${OFFICIAL_HINT}"`),
      wants: 'video',
    });
  }
  // Not for a remix, a live or a sped-up track: a clip of the plain song is not that track, and
  // the queries above already asked for the version.
  if (version.length === 0 && primary !== '') {
    queries.push({
      q: query([primary, parsed.shortTitle, CLIP_HINT]),
      purpose: `only if there is no video of the song: the same, with "${CLIP_HINT}"`,
      wants: 'clip',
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
