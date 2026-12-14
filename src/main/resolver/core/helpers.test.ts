import { describe, expect, it } from 'vitest';
import { decodeHtmlEntities } from './html';
import { parseIsoDuration } from './iso-duration';
import { channelRefFromUrl, videoIdFromUrl, type ChannelRef } from './youtube-url';

describe('parseIsoDuration', () => {
  it.each<[string, number]>([
    ['PT3M33S', 213],
    ['PT1H2M3S', 3723],
    ['P1DT2H', 93_600],
    ['PT0S', 0],
    ['P0D', 0],
    ['PT45S', 45],
    ['PT4M', 240],
    ['PT10H', 36_000],
    ['P1W', 604_800],
    ['PT1.5S', 1.5],
    ['PT59M59S', 3599],
    ['PT100H', 360_000],
    [' PT3M33S ', 213],
  ])('%j is %d s', (text, seconds) => {
    expect(parseIsoDuration(text)).toBe(seconds);
  });

  it.each([
    '',
    'P',
    'PT',
    'P1DT',
    'PT3M33',
    '3:33',
    'pt3m33s',
    'PT-3S',
    'P1Y',
    'P1M',
    'PTS',
    'PT3S3M',
  ])('%j is not a duration', (text) => {
    expect(parseIsoDuration(text)).toBeNull();
  });
});

describe('decodeHtmlEntities', () => {
  it.each<[string, string]>([
    ['Don&#39;t Stop', "Don't Stop"],
    ['Gölge &amp; Ayaz', 'Gölge & Ayaz'],
    ['&quot;Sokak&quot; Lambası', '"Sokak" Lambası'],
    ['&lt;3', '<3'],
    ['It&#x27;s &#X27;hex&#x27;', "It's 'hex'"],
    ['&#287;&#351;&#305;', 'ğşı'],
    ['&#x1F525; Fire', '🔥 Fire'],
    ['Rock &rsquo;n&rsquo; Roll', 'Rock \u2019n\u2019 Roll'],
    ['&amp;lt;', '&lt;'],
    ['&unknown; stays', '&unknown; stays'],
    ['no semicolon &amp here', 'no semicolon &amp here'],
    ['&#0; &#xD800; &#1114112;', '\ufffd \ufffd \ufffd'],
    ['', ''],
  ])('%j becomes %j', (text, decoded) => {
    expect(decodeHtmlEntities(text)).toBe(decoded);
  });
});

const ID = 'M7lc1UVf-VE';

describe('videoIdFromUrl', () => {
  it.each([
    ID,
    `https://www.youtube.com/watch?v=${ID}`,
    `https://www.youtube.com/watch?v=${ID}&t=42s&list=PL123`,
    `https://www.youtube.com/watch?feature=share&v=${ID}`,
    `http://youtube.com/watch?v=${ID}`,
    `www.youtube.com/watch?v=${ID}`,
    `youtube.com/watch?v=${ID}`,
    `https://m.youtube.com/watch?v=${ID}`,
    `https://music.youtube.com/watch?v=${ID}&si=abc`,
    `HTTPS://WWW.YOUTUBE.COM/watch?v=${ID}`,
    `https://youtu.be/${ID}`,
    `https://youtu.be/${ID}?si=tracking&t=10`,
    `youtu.be/${ID}`,
    `https://www.youtube.com/embed/${ID}`,
    `https://www.youtube.com/embed/${ID}?start=3`,
    `https://www.youtube-nocookie.com/embed/${ID}`,
    `https://www.youtube.com/shorts/${ID}`,
    `https://www.youtube.com/live/${ID}?feature=share`,
    `https://www.youtube.com/v/${ID}`,
  ])('finds the id in %j', (text) => {
    expect(videoIdFromUrl(text)).toBe(ID);
  });

  it.each([
    '',
    'not a link',
    'M7lc1UVf-V',
    `https://www.youtube.com/watch?v=${ID}x`,
    'https://www.youtube.com/watch',
    `https://www.youtube.com/channel/${ID}`,
    `https://www.youtube.com/embed/${ID}/extra`,
    `https://vimeo.com/${ID}`,
    `https://youtube.com.evil.example/watch?v=${ID}`,
    `ftp://youtube.com/watch?v=${ID}`,
    `javascript:alert('${ID}')`,
  ])('finds no id in %j', (text) => {
    expect(videoIdFromUrl(text)).toBeNull();
  });
});

const CHANNEL = 'UCabcdefghijklmnopqrstuv';

describe('channelRefFromUrl', () => {
  it.each<[string, ChannelRef]>([
    [CHANNEL, { type: 'id', id: CHANNEL }],
    [`https://www.youtube.com/channel/${CHANNEL}`, { type: 'id', id: CHANNEL }],
    [`https://www.youtube.com/channel/${CHANNEL}/videos`, { type: 'id', id: CHANNEL }],
    [`youtube.com/channel/${CHANNEL}?sub_confirmation=1`, { type: 'id', id: CHANNEL }],
    [`https://music.youtube.com/channel/${CHANNEL}`, { type: 'id', id: CHANNEL }],
    ['https://www.youtube.com/@golgeofficial', { type: 'handle', handle: '@golgeofficial' }],
    [
      'https://www.youtube.com/@golgeofficial/featured',
      { type: 'handle', handle: '@golgeofficial' },
    ],
    ['https://www.youtube.com/@G%C3%B6lge', { type: 'handle', handle: '@Gölge' }],
    ['@golgeofficial', { type: 'handle', handle: '@golgeofficial' }],
    ['www.youtube.com/user/GolgeVEVO', { type: 'user', name: 'GolgeVEVO' }],
    ['https://www.youtube.com/c/GolgeOfficial', { type: 'custom', name: 'GolgeOfficial' }],
    ['https://www.youtube.com/GolgeOfficial', { type: 'custom', name: 'GolgeOfficial' }],
  ])('reads %j', (text, ref) => {
    expect(channelRefFromUrl(text)).toEqual(ref);
  });

  it.each([
    '',
    'https://www.youtube.com/',
    'https://www.youtube.com/channel/UCshort',
    'https://www.youtube.com/channel/',
    'https://www.youtube.com/@ab',
    `https://www.youtube.com/watch?v=${ID}`,
    'https://www.youtube.com/results?search_query=golge',
    'https://www.youtube.com/playlist?list=PL123',
    'https://www.youtube.com/@%E0%A4%A',
    `https://example.com/channel/${CHANNEL}`,
    `https://youtu.be/${ID}`,
  ])('finds no channel in %j', (text) => {
    expect(channelRefFromUrl(text)).toBeNull();
  });
});
