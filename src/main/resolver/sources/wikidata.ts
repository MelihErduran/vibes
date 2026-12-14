/**
 * Wikidata, asked for an artist's YouTube channels (docs/DECISIONS.md, D-032): the P2397
 * ("YouTube channel ID") statements of the item MusicBrainz links the artist to, with
 * `wbgetclaims`, about a kilobyte. It often adds a channel MusicBrainz does not list (a VEVO
 * channel, a second official one).
 *
 * Not every statement names an official channel. Dropped: deprecated ones, ones with an end time
 * (P582: the channel was the artist's once), and ones whose "subject named as" (P1810) is
 * `... - Topic`, YouTube's auto-generated art-track channels. Wikidata's data is CC0, and
 * Wikimedia asks clients to say who they are and to send requests one after another
 * (`http.ts`).
 *
 * Reading the answer is pure (`parseChannelClaims`); asking goes through `http.ts`.
 */
import { failed, failureForStatus, type Http } from './http';
import { eachItem, fieldsOf, isObject, isText, parsed, problem, type Parsed } from './json';
import type { SourceFailure, SourceResult } from './types';

const API = 'https://www.wikidata.org/w/api.php';

const ITEM = /^Q[1-9]\d*$/u;
const CHANNEL_ID = /^UC[\w-]{22}$/u;
/** YouTube names its auto-generated channels `<Artist> - Topic`. */
const TOPIC_NAME = /\s-\sTopic$/u;
/** An API error code is an identifier; anything else is not repeated in a detail. */
const CODE_SHAPE = /^[a-z][\w-]{0,63}$/u;

export interface Wikidata {
  /** The channel ids an item's P2397 statements name, without the ones dropped above. */
  channelIds(itemId: string, signal?: AbortSignal): Promise<SourceResult<string[]>>;
}

export function createWikidata(http: Http): Wikidata {
  return {
    async channelIds(itemId, signal) {
      if (!ITEM.test(itemId)) return unexpected('not an item id');
      const params = `action=wbgetclaims&entity=${itemId}&property=P2397&format=json`;
      const reply = await http.get({ url: `${API}?${params}`, signal });
      if (!reply.ok) return reply;
      if (reply.value.status !== 200) return failed(failureForStatus('wikidata', reply.value));
      return parseChannelClaims(reply.value.body);
    },
  };
}

/**
 * `{"claims": {"P2397": [...]}}`; `{"claims": {}}` when the item has none. An item that does not
 * exist (deleted since MusicBrainz linked it) is an empty answer, not a failure: the API says so
 * with HTTP 200 and `error.code` `no-such-entity`.
 */
export function parseChannelClaims(body: unknown): SourceResult<string[]> {
  if (isObject(body) && isObject(body.error)) {
    const code = body.error.code;
    if (code === 'no-such-entity') return { ok: true, value: [] };
    return unexpected(isText(code) && CODE_SHAPE.test(code) ? `error ${code}` : 'error');
  }
  if (!isObject(body) || !isObject(body.claims)) return unexpected('claims');
  const statements = body.claims.P2397;
  if (statements === undefined) return { ok: true, value: [] };
  if (!Array.isArray(statements)) return unexpected('claims.P2397');

  const channels = eachItem(statements, 'claims.P2397', readStatement);
  if (!channels.ok) return unexpected(channels.problem);
  return { ok: true, value: [...new Set(channels.value.filter((id) => id !== null))] };
}

/** The channel a statement names, or null if it is one to drop. */
function readStatement(item: unknown, path: string): Parsed<string | null> {
  const statement = fieldsOf(item, path);
  const rank = statement.text('rank');
  const snak = statement.object('mainsnak');
  // "Unknown value" and "no value" have no datavalue, and name no channel.
  const value = snak.text('snaktype') === 'value' ? snak.object('datavalue').text('value') : null;
  if (statement.problem !== null) return problem(statement.problem);
  if (value === null || rank === 'deprecated' || !CHANNEL_ID.test(value)) return parsed(null);

  const qualifiers = isObject(item) && isObject(item.qualifiers) ? item.qualifiers : {};
  if (qualifierSnaks(qualifiers, 'P582').some((end) => end.snaktype !== 'novalue')) {
    return parsed(null);
  }
  const names = qualifierSnaks(qualifiers, 'P1810').map((name) =>
    isObject(name.datavalue) && isText(name.datavalue.value) ? name.datavalue.value : '',
  );
  return names.some((name) => TOPIC_NAME.test(name)) ? parsed(null) : parsed(value);
}

/** A qualifier's snaks, as objects; malformed ones are left out. */
function qualifierSnaks(
  qualifiers: Readonly<Record<string, unknown>>,
  property: string,
): Readonly<Record<string, unknown>>[] {
  const snaks = qualifiers[property];
  return Array.isArray(snaks) ? snaks.filter(isObject) : [];
}

function unexpected(detail: string): { ok: false; failure: SourceFailure } {
  return failed({ kind: 'unexpected', detail: `wikidata: ${detail}` });
}
