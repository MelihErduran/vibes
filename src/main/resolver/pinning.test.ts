import { afterEach, describe, expect, it } from 'vitest';
import { pinInStore, TAKEN_ON_TRUST, videoCheck } from './pinning';
import { closeHarnesses, harness, IDS, known, SOKAK, T0 } from './test-support';

afterEach(closeHarnesses);

describe('what YouTube says about a video to pin', () => {
  it('is its facts when it can be played here', () => {
    const facts = known(IDS.pasted);
    expect(videoCheck(SOKAK, IDS.pasted, { facts: [facts], missing: [] })).toEqual({
      status: 'ok',
      facts,
    });
  });

  it('lets through a video the scorer would never pick: another song, a cover', () => {
    for (const id of [IDS.otherSong, IDS.cover, IDS.lyricsFan]) {
      expect(videoCheck(SOKAK, id, { facts: [known(id)], missing: [] }).status).toBe('ok');
    }
  });

  it('refuses a video YouTube does not know', () => {
    expect(videoCheck(SOKAK, IDS.gone, { facts: [], missing: [IDS.gone] })).toEqual({
      status: 'not-found',
    });
  });

  it('refuses a video that cannot be embedded, and says why', () => {
    expect(videoCheck(SOKAK, IDS.blocked, { facts: [known(IDS.blocked)], missing: [] })).toEqual({
      status: 'not-playable',
      rejected: 'not-embeddable',
    });
  });

  it('takes the video on trust when there is no answer, or none about it', () => {
    expect(videoCheck(SOKAK, IDS.pasted, null)).toEqual(TAKEN_ON_TRUST);
    expect(videoCheck(SOKAK, IDS.pasted, { facts: [known(IDS.official)], missing: [] })).toEqual(
      TAKEN_ON_TRUST,
    );
  });
});

describe('what a pin writes', () => {
  it('the pin and the facts, and lifts "wrong video" and a player failure on it', () => {
    const { store } = harness();
    store.rejectVideo(SOKAK, IDS.pasted, T0);
    store.rejectVideo(SOKAK, IDS.label, T0);
    store.markUnplayable(IDS.pasted, 150, T0);

    pinInStore(store, SOKAK, IDS.pasted, known(IDS.pasted), T0 + 5);
    const stored = store.getTrack(SOKAK.uri);
    expect(stored?.pin).toEqual({ videoId: IDS.pasted, at: T0 + 5 });
    expect(stored?.rejections).toEqual([{ videoId: IDS.label, at: T0 }]);
    expect(store.getUnplayable([IDS.pasted]).size).toBe(0);
    expect(store.getVideoFacts([IDS.pasted]).get(IDS.pasted)).toEqual(known(IDS.pasted));
  });

  it('pins a video nothing is known about', () => {
    const { store } = harness();
    pinInStore(store, SOKAK, IDS.pasted, null, T0);
    expect(store.getTrack(SOKAK.uri)?.pin?.videoId).toBe(IDS.pasted);
    expect(store.getVideoFacts([IDS.pasted]).size).toBe(0);
  });

  it('writes nothing when a part of it fails', () => {
    const { store } = harness();
    store.rejectVideo(SOKAK, IDS.pasted, T0);
    const failing = {
      ...store,
      clearUnplayable: () => {
        throw new Error('SQLITE_FULL');
      },
    };
    expect(() => {
      pinInStore(failing, SOKAK, IDS.pasted, known(IDS.pasted), T0);
    }).toThrow();
    expect(store.getTrack(SOKAK.uri)?.pin).toBeNull();
    expect(store.getTrack(SOKAK.uri)?.rejections).toHaveLength(1);
    expect(store.getVideoFacts([IDS.pasted]).size).toBe(0);
  });
});
