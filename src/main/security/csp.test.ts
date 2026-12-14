import { describe, expect, it } from 'vitest';
import { APP_UI_ORIGIN, PLAYER_HOST_ORIGIN } from '@shared/app-identity';
import { playerHostCsp, uiCsp } from './csp';

function parse(policy: string): Map<string, string[]> {
  return new Map(
    policy.split('; ').map((directive) => {
      const [name = '', ...sources] = directive.split(' ');
      return [name, sources] as const;
    }),
  );
}

/** Every remote (http/https/ws/wss) source a policy allows, across all directives. */
function remoteSources(policy: string): string[] {
  return [...parse(policy).values()].flat().filter((source) => /^(https?|wss?):/.test(source));
}

describe('uiCsp (built app)', () => {
  const policy = uiCsp();
  const directives = parse(policy);

  it('denies by default and allows exactly one remote host: album art, as images only', () => {
    expect(directives.get('default-src')).toEqual(["'none'"]);
    expect(remoteSources(policy)).toEqual(['https://i.scdn.co']);
    expect(directives.get('img-src')).toEqual(["'self'", 'data:', 'https://i.scdn.co']);
  });

  it('blocks the smoke check probe (an image from a host nobody allowed)', () => {
    // src/main/smoke.ts loads https://csp-probe.invalid/x.png and expects img-src to stop it.
    expect(directives.get('img-src')).not.toContain('https:');
    expect(policy).not.toContain('csp-probe.invalid');
    expect(policy).not.toContain('*');
  });

  it('runs only our own script, with no inline or eval escape hatch', () => {
    expect(directives.get('script-src')).toEqual(["'self'"]);
    expect(policy).not.toContain('unsafe-inline');
    expect(policy).not.toContain('unsafe-eval');
  });

  it('may frame the player host and nothing else, and cannot be framed', () => {
    expect(directives.get('frame-src')).toEqual([PLAYER_HOST_ORIGIN]);
    expect(directives.get('frame-ancestors')).toEqual(["'none'"]);
  });

  it('makes no network requests from the UI', () => {
    expect(directives.get('connect-src')).toEqual(["'none'"]);
  });
});

describe('uiCsp (dev server)', () => {
  const policy = uiCsp({ devServerOrigin: 'http://localhost:5173' });
  const directives = parse(policy);

  it('loosens only what Vite needs', () => {
    expect(directives.get('script-src')).toEqual(["'self'", "'unsafe-inline'"]);
    expect(directives.get('connect-src')).toEqual(["'self'", 'ws://localhost:5173']);
    expect(new Set(remoteSources(policy))).toEqual(
      new Set(['https://i.scdn.co', 'ws://localhost:5173']),
    );
    expect(policy).not.toContain('unsafe-eval');
  });

  it('allows the same album art host as the built app, and no other image host', () => {
    expect(directives.get('img-src')).toEqual(["'self'", 'data:', 'https://i.scdn.co']);
  });

  it('still frames only the player host', () => {
    expect(directives.get('frame-src')).toEqual([PLAYER_HOST_ORIGIN]);
  });
});

describe('playerHostCsp', () => {
  const policy = playerHostCsp({ uiOrigin: APP_UI_ORIGIN });
  const directives = parse(policy);

  it('allows exactly one remote host: www.youtube.com', () => {
    expect(new Set(remoteSources(policy))).toEqual(new Set(['https://www.youtube.com']));
    expect(directives.get('script-src')).toEqual(["'self'", 'https://www.youtube.com']);
    expect(directives.get('frame-src')).toEqual(['https://www.youtube.com']);
  });

  it('can only be framed by the UI', () => {
    expect(directives.get('frame-ancestors')).toEqual([APP_UI_ORIGIN]);
    expect(
      parse(playerHostCsp({ uiOrigin: 'http://localhost:5173' })).get('frame-ancestors'),
    ).toEqual(['http://localhost:5173']);
  });

  it('never uses wildcards, inline script, or eval', () => {
    expect(policy).not.toContain('*');
    expect(policy).not.toContain('unsafe-inline');
    expect(policy).not.toContain('unsafe-eval');
  });
});
