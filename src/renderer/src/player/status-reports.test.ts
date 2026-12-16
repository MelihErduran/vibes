import { describe, expect, it } from 'vitest';
import type { HostStatus, PlayerState } from '@shared/player-protocol';
import { STATUS_REPORT_INTERVAL_MS, createStatusForwarder } from './status-reports';

function status(state: PlayerState, videoTime: number): HostStatus {
  return { seq: 1, state, videoTime, duration: 200, muted: true, sampledAt: 0 };
}

describe('createStatusForwarder', () => {
  it('forwards every change of state at once, however close together', () => {
    let now = 0;
    const forwarded: HostStatus[] = [];
    const forward = createStatusForwarder(
      (s) => forwarded.push(s),
      () => now,
    );
    const statuses = [status('playing', 1), status('buffering', 1.1), status('playing', 1.4)];
    for (const s of statuses) {
      forward(s);
      now += 5;
    }
    expect(forwarded).toEqual(statuses);
  });

  it('forwards an unchanged state once a second, and not in between', () => {
    let now = 0;
    const forwarded: number[] = [];
    const forward = createStatusForwarder(
      (s) => forwarded.push(s.videoTime),
      () => now,
    );
    for (let i = 0; i <= 12; i += 1) {
      now = i * 250;
      forward(status('playing', i * 0.25));
    }
    expect(forwarded).toEqual([0, 1, 2, 3]);
    expect(STATUS_REPORT_INTERVAL_MS).toBe(1000);
  });

  it('counts the second from the last status it forwarded', () => {
    let now = 0;
    const forwarded: string[] = [];
    const forward = createStatusForwarder(
      (s) => forwarded.push(`${s.state}@${String(now)}`),
      () => now,
    );
    forward(status('playing', 0));
    now = 900;
    forward(status('paused', 0.9));
    now = 1100;
    forward(status('paused', 0.9));
    now = 1900;
    forward(status('paused', 0.9));
    expect(forwarded).toEqual(['playing@0', 'paused@900', 'paused@1900']);
  });
});
