import { describe, expect, it, vi } from 'vitest';
import { HELPER_CONFIG } from './helper-protocol';
import type { HelperChild } from './helper-runner';
import {
  OSASCRIPT,
  createMacOsNowPlayingSource,
  helperArguments,
  spawnHelper,
} from './macos-source';
import helperScript from './spotify-helper.jxa.js?raw';

describe('helperArguments', () => {
  it('hands osascript the script text and the config, as JXA', () => {
    const args = helperArguments(helperScript, HELPER_CONFIG);
    expect(args.slice(0, 4)).toEqual(['-l', 'JavaScript', '-e', helperScript]);
    expect(JSON.parse(args[4] ?? '')).toEqual(HELPER_CONFIG);
    expect(args).toHaveLength(5);
  });

  it('carries the whole helper, well within the argument limit', () => {
    expect(helperScript).toContain('function run(argv)');
    expect(helperScript).toContain("'com.spotify.client'");
    // macOS allows 1 MiB of arguments and environment together (getconf ARG_MAX).
    const bytes = helperArguments(helperScript, HELPER_CONFIG).join(' ').length;
    expect(bytes).toBeLessThan(64 * 1024);
  });

  it('runs osascript from its absolute path', () => {
    expect(OSASCRIPT).toBe('/usr/bin/osascript');
  });
});

describe('createMacOsNowPlayingSource', () => {
  it('is there on macOS only, and starts nothing until asked', () => {
    const source = createMacOsNowPlayingSource({ log: () => undefined });
    if (process.platform === 'darwin') {
      expect(source).not.toBeNull();
      source?.stop();
    } else {
      expect(source).toBeNull();
    }
  });
});

/** Collects what a real child process prints and when it exits. */
function watch(child: HelperChild) {
  const seen = { stdout: '', stderr: '', exits: [] as string[] };
  child.onStdout((text) => {
    seen.stdout += text;
  });
  child.onStderr((text) => {
    seen.stderr += text;
  });
  child.onExit((description) => seen.exits.push(description));
  return seen;
}

/** A Node child that echoes stdin and exits at its end, like the helper does. */
const ECHO = `
process.stdin.setEncoding('utf8');
process.stdout.write('ready\\n');
process.stdin.on('data', (data) => process.stdout.write('got ' + JSON.stringify(data) + '\\n'));
process.stdin.on('end', () => process.exit(0));
`;

describe('spawnHelper', () => {
  it('passes stdin writes to the process and its stdout back', async () => {
    const child = spawnHelper(process.execPath, ['-e', ECHO]);
    const seen = watch(child);
    await vi.waitFor(() => {
      expect(seen.stdout).toBe('ready\n');
    });
    child.write('\n');
    await vi.waitFor(() => {
      expect(seen.stdout).toBe('ready\ngot "\\n"\n');
    });
    child.kill();
    await vi.waitFor(() => {
      expect(seen.exits).toHaveLength(1);
    });
    expect(seen.exits[0]).toMatch(/^(signal SIGTERM|exit code 0)$/);
  });

  it('keeps a character that arrives split across two chunks', async () => {
    // "é" is two bytes in UTF-8; they are written 50 ms apart.
    const child = spawnHelper(process.execPath, [
      '-e',
      'process.stdout.write(Buffer.from([0xc3])); setTimeout(() => process.stdout.write(Buffer.from([0xa9, 0x0a])), 50);',
    ]);
    const seen = watch(child);
    await vi.waitFor(() => {
      expect(seen.exits).toEqual(['exit code 0']);
    });
    expect(seen.stdout).toBe('é\n');
  });

  it('reports the exit code, and stderr', async () => {
    const child = spawnHelper(process.execPath, [
      '-e',
      'process.stderr.write("execution error"); process.exit(3)',
    ]);
    const seen = watch(child);
    await vi.waitFor(() => {
      expect(seen.exits).toEqual(['exit code 3']);
    });
    expect(seen.stderr).toBe('execution error');
  });

  it('reports a command that cannot be run as an exit, once, and ignores writes after it', async () => {
    const child = spawnHelper('/nonexistent/osascript', []);
    const seen = watch(child);
    await vi.waitFor(() => {
      expect(seen.exits).toHaveLength(1);
    });
    expect(seen.exits[0]).toMatch(/^could not run \/nonexistent\/osascript: .*ENOENT/);
    expect(() => {
      child.write('\n');
      child.kill();
    }).not.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(seen.exits).toHaveLength(1);
  });
});
