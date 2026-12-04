import { describe, expect, it } from 'vitest';
import { CrashReloader, MeetingAwake, type PowerBlocker } from '../../src/main/resilience';

function fakeBlocker() {
  const started = new Set<number>();
  let next = 1;
  const blocker: PowerBlocker = {
    start: () => {
      started.add(next);
      return next++;
    },
    stop: (id) => void started.delete(id),
    isStarted: (id) => started.has(id),
  };
  return { blocker, started };
}

describe('MeetingAwake', () => {
  it('blocks suspension only while a session is live or saving', () => {
    const { blocker, started } = fakeBlocker();
    const awake = new MeetingAwake(blocker);
    awake.update({ session: null });
    expect(started.size).toBe(0);
    awake.update({ session: { phase: 'live' } });
    awake.update({ session: { phase: 'live' } });
    expect(started.size).toBe(1);
    awake.update({ session: { phase: 'ending' } });
    expect(started.size).toBe(1);
    awake.update({ session: { phase: 'ended' } });
    expect(started.size).toBe(0);
    expect(awake.active).toBe(false);
  });

  it('treats unknown snapshots as not live', () => {
    const { blocker, started } = fakeBlocker();
    const awake = new MeetingAwake(blocker);
    awake.update({ session: { phase: 'live' } });
    awake.update(undefined);
    expect(started.size).toBe(0);
  });
});

describe('CrashReloader', () => {
  it('reloads after a crash but not after a clean exit', () => {
    const r = new CrashReloader();
    expect(r.shouldReload('clean-exit')).toBe(false);
    expect(r.shouldReload('crashed')).toBe(true);
  });

  it('stops reloading in a crash loop and allows it again later', () => {
    let t = 0;
    const r = new CrashReloader(3, 60_000, () => t);
    expect([r.shouldReload('crashed'), r.shouldReload('oom'), r.shouldReload('crashed'), r.shouldReload('crashed')]).toEqual([true, true, true, false]);
    t = 61_000;
    expect(r.shouldReload('crashed')).toBe(true);
  });
});
