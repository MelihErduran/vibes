import { describe, expect, it, vi } from 'vitest';

// guards.ts imports `shell` from electron for its side-effecting half; the functions under
// test are pure and never touch it.
vi.mock('electron', () => ({ shell: { openExternal: vi.fn() } }));

const { externalUrlToOpen, isAllowedNavigation } = await import('./guards');

describe('externalUrlToOpen', () => {
  it('lets YouTube links from the player open in the browser', () => {
    expect(externalUrlToOpen('https://www.youtube.com/watch?v=M7lc1UVf-VE')).toBe(
      'https://www.youtube.com/watch?v=M7lc1UVf-VE',
    );
    expect(externalUrlToOpen('https://youtu.be/M7lc1UVf-VE')).toBe('https://youtu.be/M7lc1UVf-VE');
    expect(externalUrlToOpen('https://support.google.com/youtube/?p=player_error1')).not.toBeNull();
  });

  it('drops anything that is not https to an allowlisted host', () => {
    const dropped = [
      'http://www.youtube.com/watch?v=x',
      'https://evil.example/',
      'https://www.youtube.com.evil.example/',
      'https://www.youtube.com@evil.example/',
      'https://user:pass@www.youtube.com/',
      'file:///etc/passwd',
      'javascript:alert(1)',
      'spotify:track:123',
      'vibes://app/index.html',
      'not a url',
      '',
    ];
    for (const url of dropped) expect(externalUrlToOpen(url)).toBeNull();
  });
});

describe('isAllowedNavigation', () => {
  it('keeps the window on the UI origin', () => {
    expect(isAllowedNavigation('vibes://app/index.html', 'vibes://app')).toBe(true);
    expect(isAllowedNavigation('http://localhost:5173/', 'http://localhost:5173')).toBe(true);
  });

  it('refuses everything else, including our own player host as a top-level page', () => {
    expect(isAllowedNavigation('vibes://player/', 'vibes://app')).toBe(false);
    expect(isAllowedNavigation('https://www.youtube.com/', 'vibes://app')).toBe(false);
    expect(isAllowedNavigation('http://localhost:5174/', 'http://localhost:5173')).toBe(false);
    expect(isAllowedNavigation('file:///tmp/x.html', 'vibes://app')).toBe(false);
  });
});
