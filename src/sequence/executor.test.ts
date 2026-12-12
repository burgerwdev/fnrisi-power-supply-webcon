import { afterEach, describe, expect, it, vi } from 'vitest';
import { nextStep, SequenceRunner, type RunParams, type SeqRow } from './executor';

const AUTO: RunParams = { mode: 'auto', startIndex: 1, stopIndex: 3, loops: 2 };
const MANUAL: RunParams = { mode: 'manual', startIndex: 2, stopIndex: 4, loops: 1 };

describe('nextStep', () => {
  it('manual: walks the window then done', () => {
    expect(nextStep(MANUAL, 0, 0)).toEqual({ step: 2, loop: 1, done: false });
    expect(nextStep(MANUAL, 2, 1)).toEqual({ step: 3, loop: 1, done: false });
    expect(nextStep(MANUAL, 4, 1)).toEqual({ step: 0, loop: 1, done: true });
  });
  it('auto: repeats until loops exhausted', () => {
    expect(nextStep(AUTO, 0, 0)).toEqual({ step: 1, loop: 1, done: false });
    expect(nextStep(AUTO, 3, 1)).toEqual({ step: 1, loop: 2, done: false });
    expect(nextStep(AUTO, 3, 2)).toEqual({ step: 0, loop: 2, done: true });
  });
  it('auto with loops=0 runs forever (no done at end of loop)', () => {
    const inf: RunParams = { mode: 'auto', startIndex: 1, stopIndex: 2, loops: 0 };
    expect(nextStep(inf, 2, 3)).toEqual({ step: 1, loop: 4, done: false });
  });
  it('invalid ranges are done', () => {
    expect(nextStep({ mode: 'auto', startIndex: 5, stopIndex: 3, loops: 1 }, 0, 0)).toEqual({
      step: 0,
      loop: 0,
      done: true,
    });
  });
});

describe('SequenceRunner', () => {
  afterEach(() => vi.useRealTimers());

  const rows: SeqRow[] = [
    { voltage: 1, current: 0.05, delayMs: 200 },
    { voltage: 2, current: 0.05, delayMs: 0 },
  ];
  const params: RunParams = { mode: 'manual', startIndex: 1, stopIndex: 2, loops: 1 };
  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

  it('preserves the remaining dwell time while paused', async () => {
    vi.useFakeTimers();
    const write = vi.fn(async (_row: SeqRow) => {});
    const runner = new SequenceRunner(rows, params, { apply: write, sleep, getStrategy: () => 'stop' });

    const run = runner.run();
    await vi.advanceTimersByTimeAsync(50);
    runner.togglePause();
    expect(runner.getProgress()).toMatchObject({ paused: true, step: 1 });
    await vi.advanceTimersByTimeAsync(500);
    expect(write.mock.calls).toEqual([[rows[0]]]);

    runner.togglePause();
    await vi.advanceTimersByTimeAsync(100);
    expect(write.mock.calls).toEqual([[rows[0]]]);
    await vi.advanceTimersByTimeAsync(100);
    expect(write.mock.calls).toEqual([[rows[0]], [rows[1]]]);
    expect(await run).toBe('completed');
  });

  it('pauses before writing an unhealthy row and can stop from that state', async () => {
    vi.useFakeTimers();
    const write = vi.fn(async (_row: SeqRow) => {});
    const runner = new SequenceRunner(rows, params, {
      apply: write,
      sleep,
      isDeviceOk: () => false,
      getStrategy: () => 'pause',
    });

    const run = runner.run();
    await vi.advanceTimersByTimeAsync(300);
    expect(runner.getProgress()).toMatchObject({ running: true, paused: true, step: 0 });
    expect(write).not.toHaveBeenCalled();

    runner.requestStop();
    await vi.advanceTimersByTimeAsync(50);
    expect(await run).toBe('stopped');
    expect(runner.getProgress()).toMatchObject({ running: false, paused: false, step: 0 });
  });
});
