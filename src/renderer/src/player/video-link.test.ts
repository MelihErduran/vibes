import { describe, expect, it } from 'vitest';
import { videoIdFromInput } from './video-link';

const ID = 'M7lc1UVf-VE';

describe('videoIdFromInput', () => {
  it.each([
    ID,
    `  ${ID}\n`,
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
  ])('finds the id in %j', (input) => {
    expect(videoIdFromInput(input)).toBe(ID);
  });

  it.each([
    '',
    '   ',
    'not a video',
    'M7lc1UVf-V',
    'M7lc1UVf-VE1',
    'https://www.youtube.com/',
    'https://www.youtube.com/watch',
    'https://www.youtube.com/watch?v=short',
    `https://www.youtube.com/watch?v=${ID}x`,
    `https://www.youtube.com/channel/${ID}`,
    `https://www.youtube.com/embed/${ID}/extra`,
    'https://youtu.be/',
    `https://youtu.be/${ID}/extra`,
    `https://www.youtube.com.evil.example/watch?v=${ID}`,
    `https://evil.example/watch?v=${ID}`,
    `https://evil.example/?u=https://youtu.be/${ID}`,
    `https://youtube-nocookie.com/embed/${ID}`,
    `ftp://youtu.be/${ID}`,
    `javascript:alert('${ID}')`,
    `file:///youtu.be/${ID}`,
  ])('finds nothing in %j', (input) => {
    expect(videoIdFromInput(input)).toBeNull();
  });
});
