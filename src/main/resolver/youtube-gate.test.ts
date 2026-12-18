/**
 * The gate every YouTube request passes through: the guard, the count recorded before sending,
 * YouTube's own "quota used up", a refused key, a refused region, the probe while YouTube is
 * unreachable; and the key holder behind it.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { MEMORY } from '../store/database';
import { openSqliteStore, type OpenedStore } from '../store/sqlite-store';
import type { Store } from '../store/store';
import { SEARCHES_PER_DAY, SEARCH_MARGIN, UNITS_PER_DAY } from './core';
import { createKeyHolder } from './key-holder';
import { FakeYouTube, IDS, ManualClock, memoryKeyStore, TEST_KEY, TODAY } from './test-support';
import { createYouTubeGate, PROBE_VIDEO_ID, type YouTubeGate } from './youtube-gate';

const stores: OpenedStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

function setup(options: { key?: string | null; wrapStore?: (store: Store) => Store } = {}) {
  const clock = new ManualClock();
  const store = openSqliteStore(MEMORY);
  stores.push(store);
  const youtube = new FakeYouTube(clock);
  const keyStore = memoryKeyStore(options.key === undefined ? TEST_KEY : options.key);
  const keys = createKeyHolder(keyStore.store, null);
  const told = { quota: 0, key: 0 };
  const gate: YouTubeGate = createYouTubeGate({
    store: options.wrapStore?.(store) ?? store,
    keys,
    youtube,
    regionCode: 'TR',
    now: () => clock.now,
    trace: () => undefined,
    onQuotaChange: () => {
      told.quota += 1;
    },
    onKeyChange: () => {
      told.key += 1;
    },
  });
  const signal = new AbortController().signal;
  return { store, youtube, keys, keyStore, gate, told, signal };
}

describe('the YouTube gate', () => {
  it('records each request before it is sent, a failed one too', async () => {
    const { store, youtube, gate, signal, told } = setup();
    youtube.searchAnswers.push({ kind: 'busy', retryAfterMs: null });
    const result = await gate.search({ q: 'q', signal, trackUri: null });
    expect(result).toEqual({ ok: false, failure: { kind: 'busy', retryAfterMs: null } });
    expect(store.getQuota(TODAY)).toEqual({ searches: 1, units: 0 });
    expect(told.quota).toBe(1);

    await gate.videos({ videoIds: [IDS.official], signal, trackUri: null });
    expect(store.getQuota(TODAY)).toEqual({ searches: 1, units: 1 });
    expect(youtube.requests).toEqual({ searches: 1, units: 1 });
  });

  it('sends nothing past the guard', async () => {
    const { store, youtube, gate, signal } = setup();
    store.addQuota(TODAY, { searches: SEARCHES_PER_DAY - SEARCH_MARGIN });
    expect(gate.searchesLeft()).toBe(0);
    expect(await gate.search({ q: 'q', signal, trackUri: null })).toEqual({
      ok: false,
      failure: { kind: 'quota' },
    });
    expect(youtube.searches).toEqual([]);
    expect(store.getQuota(TODAY).searches).toBe(SEARCHES_PER_DAY - SEARCH_MARGIN);
  });

  it('raises the count to the limit when YouTube says the bucket is spent', async () => {
    const { store, youtube, gate, signal } = setup();
    youtube.searchAnswers.push({ kind: 'quota' });
    youtube.videoAnswers.push({ kind: 'quota' });
    await gate.search({ q: 'q', signal, trackUri: null });
    await gate.videos({ videoIds: [IDS.official], signal, trackUri: null });
    expect(store.getQuota(TODAY)).toEqual({ searches: SEARCHES_PER_DAY, units: UNITS_PER_DAY });
  });

  it('does not send a refused key again', async () => {
    const { youtube, gate, keys, signal, told } = setup();
    youtube.searchAnswers.push({ kind: 'key-rejected', why: 'api-disabled' });
    await gate.search({ q: 'q', signal, trackUri: null });
    expect(told.key).toBe(1);
    expect(keys.status()).toBe('rejected');
    expect(keys.refusal()).toBe('api-disabled');
    expect(gate.usable()).toBe(false);
    expect(await gate.search({ q: 'q', signal, trackUri: null })).toEqual({
      ok: false,
      failure: { kind: 'no-key' },
    });
    expect(youtube.requests.searches).toBe(1);

    keys.set('new-key');
    expect(keys.status()).toBe('present');
    await gate.search({ q: 'q', signal, trackUri: null });
    expect(youtube.searches.at(-1)?.key).toBe('new-key');
  });

  it('says a key works once YouTube has answered a request made with it', async () => {
    const { gate, keys, signal, told } = setup();
    expect(keys.status()).toBe('present');
    await gate.videos({ videoIds: [IDS.official], signal, trackUri: null });
    await gate.videos({ videoIds: [IDS.official], signal, trackUri: null });
    expect(keys.status()).toBe('works');
    expect(keys.refusal()).toBeNull();
    expect(told.key).toBe(1);
  });

  it('tries a refused key once more when asked to, and keeps what YouTube says then', async () => {
    const { youtube, gate, keys, signal } = setup();
    youtube.videoAnswers.push({ kind: 'key-rejected', why: 'restricted' });
    await gate.videos({ videoIds: [IDS.official], signal, trackUri: null });
    expect(keys.refusal()).toBe('restricted');
    keys.forgetRefusal();
    expect(keys.status()).toBe('present');
    await gate.videos({ videoIds: [IDS.official], signal, trackUri: null });
    expect(keys.status()).toBe('works');
    expect(youtube.requests.units).toBe(2);
  });

  it('asks once more without a refused region, and never sends it again', async () => {
    const { store, youtube, gate, signal } = setup();
    youtube.searchAnswers.push({ kind: 'invalid-region' }, { kind: 'invalid-region' });
    expect(await gate.search({ q: 'q', signal, trackUri: null })).toEqual({
      ok: false,
      failure: { kind: 'invalid-region' },
    });
    expect(youtube.searches.map((s) => s.regionCode)).toEqual(['TR', null]);
    expect(store.getQuota(TODAY).searches).toBe(2);
    await gate.videos({ videoIds: [IDS.official], signal, trackUri: null });
    expect(youtube.videoCalls[0]?.regionCode).toBeNull();
  });

  it('probes with one unit before searching while YouTube is unreachable', async () => {
    const { youtube, gate, signal } = setup();
    youtube.searchAnswers.push({ kind: 'offline' }, [IDS.official]);
    youtube.videoAnswers.push({ kind: 'offline' });
    await gate.search({ q: 'q', signal, trackUri: null });

    expect(await gate.search({ q: 'q', signal, trackUri: null })).toEqual({
      ok: false,
      failure: { kind: 'offline' },
    });
    expect(youtube.requests).toEqual({ searches: 1, units: 1 });
    expect(youtube.videoCalls[0]?.videoIds).toEqual([PROBE_VIDEO_ID]);

    const result = await gate.search({ q: 'q', signal, trackUri: null });
    expect(result.ok).toBe(true);
    expect(youtube.requests).toEqual({ searches: 2, units: 2 });
    // Reachable again: no more probes.
    await gate.search({ q: 'q', signal, trackUri: null });
    expect(youtube.requests).toEqual({ searches: 3, units: 2 });
  });

  it('sends nothing, and counts nothing, when the count cannot be kept', async () => {
    const { youtube, gate, signal } = setup({
      wrapStore: (store) => ({
        ...store,
        getQuota: () => {
          throw new Error('disk I/O error');
        },
      }),
    });
    const result = await gate.search({ q: 'q', signal, trackUri: null });
    expect(result).toMatchObject({ ok: false, failure: { kind: 'unexpected' } });
    expect(youtube.searches).toEqual([]);
  });

  it('sends nothing for work already called off, or for no valid id', async () => {
    const { youtube, gate, store } = setup();
    const abort = new AbortController();
    abort.abort();
    expect(await gate.search({ q: 'q', signal: abort.signal, trackUri: null })).toEqual({
      ok: false,
      failure: { kind: 'aborted' },
    });
    const live = new AbortController().signal;
    expect(await gate.videos({ videoIds: ['nope', ''], signal: live, trackUri: null })).toEqual({
      ok: true,
      value: { facts: [], missing: [] },
    });
    expect(youtube.requests).toEqual({ searches: 0, units: 0 });
    expect(store.getQuota(TODAY)).toEqual({ searches: 0, units: 0 });
  });

  it('asks about each id once', async () => {
    const { youtube, gate, signal } = setup();
    await gate.videos({
      videoIds: [IDS.official, IDS.official, IDS.label],
      signal,
      trackUri: null,
    });
    expect(youtube.videoCalls[0]?.videoIds).toEqual([IDS.official, IDS.label]);
  });
});

describe('the key holder', () => {
  it('reads the stored key once, and only when a request needs it', () => {
    const { store, calls } = memoryKeyStore('stored-key');
    const keys = createKeyHolder(store, 'env-key');
    expect(keys.status()).toBe('present');
    expect(calls.get).toBe(0);
    expect(keys.key()).toBe('stored-key');
    expect(keys.key()).toBe('stored-key');
    expect(calls.get).toBe(1);
  });

  it('falls back to the key from the environment', () => {
    const keys = createKeyHolder(memoryKeyStore(null).store, ' env-key ');
    expect(keys.key()).toBe('env-key');
    expect(createKeyHolder(memoryKeyStore(null).store, '  ').status()).toBe('missing');
  });

  it('takes an unreadable key for no key', () => {
    const { store } = memoryKeyStore('stored-key');
    const keys = createKeyHolder({ ...store, get: () => ({ status: 'unreadable' }) }, null);
    expect(keys.status()).toBe('present');
    expect(keys.key()).toBeNull();
    expect(keys.status()).toBe('missing');
  });

  it('keeps a new key without decrypting it again, and forgets a cleared one', () => {
    const { store, calls } = memoryKeyStore(null);
    const keys = createKeyHolder(store, null);
    expect(keys.set(' typed-key ')).toEqual({ ok: true });
    expect(keys.key()).toBe('typed-key');
    expect(calls.get).toBe(0);
    keys.clear();
    expect(keys.key()).toBeNull();
    expect(keys.status()).toBe('missing');
  });

  it('turns a key store that throws into "write-failed"', () => {
    const { store } = memoryKeyStore(null);
    const keys = createKeyHolder(
      {
        ...store,
        set: () => {
          throw new Error('EACCES');
        },
      },
      null,
    );
    expect(keys.set('k')).toEqual({ ok: false, reason: 'write-failed' });
  });
});
