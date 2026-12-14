/**
 * The macOS now-playing source: the Spotify desktop app, read by a JXA helper that osascript
 * runs (spotify-helper.jxa.js; docs/DECISIONS.md, D-011).
 *
 * How the script ships: its text is built into the main bundle with Vite's `?raw` and handed to
 * osascript with `-e`, so there is no file to find, unpack from the asar, or get out of step
 * with the code, and dev and packaged apps run it the same way. stdin stays free for
 * `pollNow`: a newline wakes the helper, and end of file tells it the app has gone. The script
 * is about 10 KB; macOS allows 1 MiB of arguments and environment (`getconf ARG_MAX`).
 *
 * Plain Node, no Electron, so it can be tested.
 */
import { spawn } from 'node:child_process';
import type { NowPlayingSource } from '../source';
import { HELPER_CONFIG, type HelperConfig } from './helper-protocol';
import { createHelperRunner, type HelperChild } from './helper-runner';
import helperScript from './spotify-helper.jxa.js?raw';

/** By absolute path, so nothing on PATH can stand in for it. */
export const OSASCRIPT = '/usr/bin/osascript';

/** The script text and its arguments, as osascript takes them. */
export function helperArguments(script: string, config: HelperConfig): string[] {
  return ['-l', 'JavaScript', '-e', script, JSON.stringify(config)];
}

/** Runs a command as a HelperChild: stdout and stderr as UTF-8 text, stdin for wake-ups. */
export function spawnHelper(command: string, args: readonly string[]): HelperChild {
  const child = spawn(command, args, { stdio: 'pipe' });
  // Decoding here, not per chunk, keeps a character split across two chunks intact.
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  // Writing to a helper that has just died fails with EPIPE; the exit is reported separately.
  child.stdin.on('error', () => undefined);

  const exitListeners: ((description: string) => void)[] = [];
  let exited = false;
  const exit = (description: string): void => {
    if (exited) return;
    exited = true;
    for (const listener of exitListeners) listener(description);
  };
  child.once('error', (error) => {
    exit(`could not run ${command}: ${error.message}`);
  });
  child.once('close', (code, signal) => {
    exit(code === null ? `signal ${signal ?? 'unknown'}` : `exit code ${code}`);
  });

  return {
    onStdout(listener) {
      child.stdout.on('data', (chunk: string) => {
        listener(chunk);
      });
    },
    onStderr(listener) {
      child.stderr.on('data', (chunk: string) => {
        listener(chunk);
      });
    },
    onExit(listener) {
      exitListeners.push(listener);
    },
    write(text) {
      if (!exited && child.stdin.writable) child.stdin.write(text);
    },
    kill() {
      if (exited) return;
      child.stdin.end();
      child.kill();
    },
  };
}

export interface MacOsSourceOptions {
  /** Where problems with the helper are reported. Default: `console.warn`. */
  log?: (message: string) => void;
}

/**
 * The now-playing source for the Spotify desktop app on macOS, or null on any other platform.
 * Nothing runs until `start()`. Call `stop()` when the app quits; the helper also exits by
 * itself when the app's process goes away.
 */
export function createMacOsNowPlayingSource(
  options: MacOsSourceOptions = {},
): NowPlayingSource | null {
  if (process.platform !== 'darwin') return null;
  const args = helperArguments(helperScript, HELPER_CONFIG);
  const log =
    options.log ??
    ((message: string) => {
      console.warn(message);
    });
  return createHelperRunner({ spawn: () => spawnHelper(OSASCRIPT, args), log });
}
