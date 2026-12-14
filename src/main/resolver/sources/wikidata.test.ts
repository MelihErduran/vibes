import { describe, expect, it } from 'vitest';
import { channelId, fakeHttp, reply } from './testing';
import { createWikidata, parseChannelClaims } from './wikidata';

const OFFICIAL = channelId('golgeofficial');
const VEVO = channelId('golgevevo');
const TOPIC = channelId('golgetopic');
const OLD = channelId('golgeold');

/** A P2397 statement as `wbgetclaims` returns it (shape from the spike), invented values. */
function statement(
  value: string,
  more: { rank?: string; snaktype?: string; qualifiers?: Record<string, unknown[]> } = {},
) {
  const snaktype = more.snaktype ?? 'value';
  return {
    mainsnak: {
      snaktype,
      property: 'P2397',
      hash: 'abc',
      ...(snaktype === 'value' ? { datavalue: { value, type: 'string' } } : {}),
      datatype: 'external-id',
    },
    type: 'statement',
    qualifiers: more.qualifiers ?? {},
    id: 'Q1$X',
    rank: more.rank ?? 'normal',
  };
}

const named = (name: string) => [
  { snaktype: 'value', property: 'P1810', datavalue: { value: name, type: 'string' } },
];
const time = (snaktype: string) => [
  {
    snaktype,
    property: 'P582',
    ...(snaktype === 'value'
      ? { datavalue: { value: { time: '+2019-01-01T00:00:00Z' }, type: 'time' } }
      : {}),
  },
];

describe('parseChannelClaims', () => {
  it('keeps the channels that are the artist’s now', () => {
    const body = {
      claims: {
        P2397: [
          statement(OFFICIAL, { qualifiers: { P1810: named('Gölge') } }),
          statement(VEVO, { rank: 'preferred', qualifiers: { P1810: named('GölgeVEVO') } }),
          statement(OFFICIAL),
          statement(OLD, { rank: 'deprecated' }),
          statement(OLD, { qualifiers: { P582: time('value') } }),
          statement(OLD, { qualifiers: { P582: time('somevalue') } }),
          statement(TOPIC, { qualifiers: { P1810: named('Gölge - Topic') } }),
          statement('', { snaktype: 'novalue' }),
          statement('not-a-channel'),
        ],
      },
    };
    expect(parseChannelClaims(body)).toEqual({ ok: true, value: [OFFICIAL, VEVO] });
  });

  it('keeps a channel whose end time is "no value"', () => {
    const body = {
      claims: { P2397: [statement(OFFICIAL, { qualifiers: { P582: time('novalue') } })] },
    };
    expect(parseChannelClaims(body)).toEqual({ ok: true, value: [OFFICIAL] });
  });

  it('is an empty answer for an item without the property, or no longer there', () => {
    expect(parseChannelClaims({ claims: {} })).toEqual({ ok: true, value: [] });
    const gone = { error: { code: 'no-such-entity', info: 'Q999999999 is not there' } };
    expect(parseChannelClaims(gone)).toEqual({ ok: true, value: [] });
  });

  it('is unexpected for other errors, naming only the code', () => {
    const invalid = { error: { code: 'param-invalid', info: 'about Q999999999999' } };
    expect(parseChannelClaims(invalid)).toEqual({
      ok: false,
      failure: { kind: 'unexpected', detail: 'wikidata: error param-invalid' },
    });
    expect(parseChannelClaims({ error: { code: 'has spaces' } })).toEqual({
      ok: false,
      failure: { kind: 'unexpected', detail: 'wikidata: error' },
    });
  });

  it('is unexpected when the shape is not wbgetclaims’s', () => {
    expect(parseChannelClaims(undefined)).toMatchObject({ ok: false });
    expect(parseChannelClaims({ claims: { P2397: 'x' } })).toEqual({
      ok: false,
      failure: { kind: 'unexpected', detail: 'wikidata: claims.P2397' },
    });
    expect(parseChannelClaims({ claims: { P2397: [{ rank: 'normal' }] } })).toEqual({
      ok: false,
      failure: { kind: 'unexpected', detail: 'wikidata: claims.P2397[0].mainsnak' },
    });
  });
});

describe('createWikidata', () => {
  it('asks wbgetclaims for P2397', async () => {
    const http = fakeHttp(() => reply({ claims: {} }));
    await createWikidata(http).channelIds('Q123456');
    expect(http.requests[0]?.url).toBe(
      'https://www.wikidata.org/w/api.php?action=wbgetclaims&entity=Q123456&property=P2397&format=json',
    );
  });

  it('refuses something that is not an item id without asking', async () => {
    const http = fakeHttp(() => reply({ claims: {} }));
    expect(await createWikidata(http).channelIds('Q1&action=edit')).toMatchObject({ ok: false });
    expect(http.requests).toHaveLength(0);
  });

  it('reads statuses it has no use for', async () => {
    const http = fakeHttp(() => reply(undefined, 403));
    expect(await createWikidata(http).channelIds('Q1')).toEqual({
      ok: false,
      failure: { kind: 'unexpected', detail: 'wikidata: HTTP 403' },
    });
  });
});
