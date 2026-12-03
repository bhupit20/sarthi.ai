import { describe, expect, it } from 'vitest';
import { Diagnostics, formatReport } from '../../../src/core/diagnostics/diagnostics';
import { loadReports, REPORTS_KEPT, saveReport } from '../../../src/core/diagnostics/store';
import { memoryStore } from '../../../src/core/storage/kv';

describe('Diagnostics', () => {
  it('counts events, summarises timings and reports uptime', () => {
    let now = 1_000_000;
    const d = new Diagnostics(() => now);
    d.event('ai.retry', { provider: 'nvidia', attempt: 1 });
    d.event('ai.retry', { provider: 'nvidia', attempt: 2 });
    d.event('audio.call.ended');
    for (const ms of [100, 200, 300, 400, 5000]) d.timing('suggest.firstReply', ms);
    now += 90 * 60_000;
    const r = d.report();
    expect(r.uptimeMs).toBe(90 * 60_000);
    expect(r.counts).toEqual({ 'ai.retry': 2, 'audio.call.ended': 1 });
    expect(r.timings['suggest.firstReply']).toEqual({ n: 5, p50: 300, p95: 5000, max: 5000 });
    expect(r.events[0]).toMatchObject({ type: 'ai.retry', data: { provider: 'nvidia', attempt: 1 } });
  });

  it('never keeps words: only short codes, numbers and flags', () => {
    const d = new Diagnostics();
    d.event('x', { code: 'timeout', n: 3.14159, ok: true, said: 'Can we reuse the visit module for Acme Co?', key: 'nvapi-secretsecretsecretsecretsecretsecret1234567' });
    const [event] = d.report().events;
    expect(event!.data).toEqual({ code: 'timeout', n: 3.1, ok: true, said: '[text]', key: '[text]' });
    expect(JSON.stringify(d.report())).not.toContain('Acme');
    expect(JSON.stringify(d.report())).not.toContain('nvapi');
  });

  it('stays small over a very long meeting', () => {
    const d = new Diagnostics();
    for (let i = 0; i < 5000; i++) {
      d.event('stt.line');
      d.timing('stt.transcribe', i);
    }
    const r = d.report();
    expect(r.events).toHaveLength(300);
    expect(r.droppedEvents).toBe(4700);
    expect(r.counts['stt.line']).toBe(5000);
    expect(r.timings['stt.transcribe']!.n).toBe(600);
    // The newest samples are kept.
    expect(r.timings['stt.transcribe']!.max).toBe(4999);
  });

  it('ignores impossible timings and keeps memory samples bounded', () => {
    const d = new Diagnostics();
    d.timing('a', -5);
    d.timing('a', Number.NaN);
    for (let i = 0; i < 1000; i++) d.sampleMemory((100 + (i % 50)) * 1024 * 1024);
    d.sampleMemory(0);
    const r = d.report();
    expect(r.timings.a).toBeUndefined();
    expect(r.memory.samples).toBe(600);
    expect(r.memory.firstMb).toBeGreaterThanOrEqual(100);
    expect(r.memory.maxMb).toBe(149);
  });

  it('starts fresh for a new meeting', () => {
    const d = new Diagnostics();
    d.event('a');
    d.timing('t', 1);
    d.reset();
    expect(d.report()).toMatchObject({ counts: {}, timings: {}, events: [], droppedEvents: 0 });
  });

  it('writes a readable report', () => {
    const d = new Diagnostics();
    d.event('ai.switch', { from: 'nvidia', to: 'gemini' });
    d.timing('suggest.firstReply', 1800);
    d.sampleMemory(120 * 1024 * 1024);
    const text = formatReport(d.report());
    expect(text).toContain('Reply on screen after the client stopped');
    expect(text).toContain('ai.switch');
    expect(text).toContain('from=nvidia to=gemini');
    expect(text).toContain('Memory of this window: start 120 MB');
  });
});

describe('kept reports', () => {
  it('keeps the last few meetings, newest first, one report per meeting', async () => {
    const kv = memoryStore();
    const d = new Diagnostics();
    for (let i = 1; i <= REPORTS_KEPT + 2; i++) await saveReport(kv, `m${i}`, d.report());
    await saveReport(kv, `m${REPORTS_KEPT + 2}`, d.report());
    const saved = await loadReports(kv);
    expect(saved.map((r) => r.id)).toEqual(['m7', 'm6', 'm5', 'm4', 'm3']);
  });
});
