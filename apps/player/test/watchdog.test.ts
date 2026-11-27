import { describe, expect, it, vi } from 'vitest';
import { createWatchdog } from '../src/watchdog';

function setup(o: { ads?: boolean; program?: boolean; reachable?: boolean; hidden?: () => boolean; reloads?: number } = {}) {
  let t = 0;
  const reload = vi.fn();
  const dog = createWatchdog({
    now: () => t,
    hasAds: () => o.ads ?? true,
    programOn: () => o.program ?? false,
    reachable: async () => o.reachable ?? true,
    hidden: o.hidden,
    reloads: () => o.reloads ?? 0,
    reload,
  });
  return { dog, reload, advance: (ms: number) => (t += ms) };
}

describe('watchdog', () => {
  it('reloads after three minutes on the waiting screen with ads to play', async () => {
    const { dog, reload, advance } = setup();
    dog.waiting(true);
    advance(2 * 60_000);
    dog.played();
    dog.waiting(true); // still the same stretch of waiting
    advance(60_000);
    await dog.check();
    expect(reload).toHaveBeenCalledWith('waiting 180s');
  });

  it('time with the page hidden does not count', async () => {
    let hidden = true;
    const { dog, reload, advance } = setup({ hidden: () => hidden });
    dog.waiting(true);
    advance(30 * 60_000);
    await dog.check();
    hidden = false;
    advance(2 * 60_000);
    await dog.check();
    expect(reload).not.toHaveBeenCalled();
    advance(60_000);
    await dog.check();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('reloads that did not help are spaced out, up to half an hour', async () => {
    const a = setup({ reloads: 2 });
    a.dog.waiting(true);
    a.advance(11 * 60_000);
    a.dog.played(); // only the waiting rule is under test
    await a.dog.check();
    expect(a.reload).not.toHaveBeenCalled(); // 3 min × 4 = 12 min
    a.advance(60_000);
    await a.dog.check();
    expect(a.reload).toHaveBeenCalledTimes(1);

    const b = setup({ reloads: 9 });
    b.dog.waiting(true);
    b.advance(30 * 60_000);
    await b.dog.check();
    expect(b.reload).toHaveBeenCalledTimes(1);
  });

  it('a short wait, or waiting with nothing to play, is normal', async () => {
    const a = setup();
    a.dog.waiting(true);
    a.advance(2 * 60_000);
    a.dog.waiting(false);
    a.dog.played();
    a.advance(2 * 60_000);
    await a.dog.check();
    expect(a.reload).not.toHaveBeenCalled();

    const b = setup({ ads: false });
    b.dog.waiting(true);
    b.advance(60 * 60_000);
    await b.dog.check();
    expect(b.reload).not.toHaveBeenCalled();
  });

  it('reloads after ten minutes without an ad played to the end, except in YouTube mode', async () => {
    const a = setup();
    a.advance(10 * 60_000);
    await a.dog.check();
    expect(a.reload).toHaveBeenCalledTimes(1);

    const b = setup({ program: true });
    b.advance(30 * 60_000);
    await b.dog.check();
    expect(b.reload).not.toHaveBeenCalled();
  });

  it('never reloads while the server does not answer (the page would not come back)', async () => {
    const { dog, reload, advance } = setup({ reachable: false });
    dog.waiting(true);
    advance(30 * 60_000);
    await dog.check();
    expect(reload).not.toHaveBeenCalled();
  });
});
