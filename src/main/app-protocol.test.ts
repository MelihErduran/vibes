import { join, sep } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

// app-protocol.ts registers handlers on Electron's `protocol`; the path logic under test is pure.
vi.mock('electron', () => ({ protocol: {} }));
vi.mock('../player-host/index.html?raw', () => ({ default: '' }));
vi.mock('../player-host/host.css?raw', () => ({ default: '' }));

const { resolveInside } = await import('./app-protocol');

const root = join(sep, 'app', 'out', 'renderer');

describe('resolveInside', () => {
  it('maps URL paths to files under the root', () => {
    expect(resolveInside(root, '/index.html')).toBe(join(root, 'index.html'));
    expect(resolveInside(root, '/assets/index-abc123.js')).toBe(
      join(root, 'assets', 'index-abc123.js'),
    );
    expect(resolveInside(root, '/assets/a%20b.png')).toBe(join(root, 'assets', 'a b.png'));
  });

  it('refuses to leave the root', () => {
    const escapes = [
      '/../main/index.js',
      '/../../package.json',
      '/assets/../../main/index.js',
      '/%2e%2e/main/index.js',
      '/%2e%2e%2f%2e%2e%2fetc/passwd',
      '/..%2f..%2f..%2fetc%2fpasswd',
    ];
    for (const path of escapes) expect(resolveInside(root, path)).toBeNull();
  });

  it('refuses a sibling directory that merely shares the prefix', () => {
    expect(resolveInside(root, '/../renderer-secrets/key')).toBeNull();
  });

  it('refuses malformed escapes and NUL bytes', () => {
    expect(resolveInside(root, '/%E0%A4%A')).toBeNull();
    expect(resolveInside(root, '/index.html%00.png')).toBeNull();
  });

  it('allows the root itself and paths that dip out and come back in', () => {
    expect(resolveInside(root, '/')).toBe(root);
    expect(resolveInside(root, '/assets/../index.html')).toBe(join(root, 'index.html'));
  });
});
