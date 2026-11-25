import { describe, expect, it } from 'vitest';
import { createRotation } from '../src/rotation';
import type { Item, Level } from '../src/types';

const W = { low: 1, medium: 2, high: 3 };
const item = (id: string, level: Level, piece = id): Item => ({
  campaignId: id, kind: 'commercial', name: id, frequencyLevel: level,
  media: { id: `m-${piece}`, url: `/api/media/m-${piece}`, mediaType: 'image', mime: 'image/png', sha256: 'x', sizeBytes: 1, durationMs: null, displaySeconds: 10 },
});

function run(items: Item[], n: number, weights = W) {
  const r = createRotation(items, weights);
  const seq: string[] = [];
  for (let i = 0; i < n; i++) seq.push(r.next()!.campaignId);
  return seq;
}
const count = (seq: string[], id: string) => seq.filter((x) => x === id).length;
const repeats = (seq: string[]) => seq.filter((x, i) => i > 0 && x === seq[i - 1]).length;

describe('createRotation', () => {
  it('returns null when there is nothing to play', () => {
    expect(createRotation([], W).next()).toBeNull();
  });

  it('keeps the exact 1:2:3 proportion without consecutive repeats', () => {
    const seq = run([item('L', 'low'), item('M', 'medium'), item('H', 'high')], 6000);
    expect(count(seq, 'L')).toBe(1000);
    expect(count(seq, 'M')).toBe(2000);
    expect(count(seq, 'H')).toBe(3000);
    expect(repeats(seq)).toBe(0);
  });

  it('honors partner weights and repeats only when the proportion requires it', () => {
    const seq = run([item('H', 'high'), item('L', 'low')], 4000);
    expect(count(seq, 'H')).toBe(3000);
    expect(count(seq, 'L')).toBe(1000);
    const custom = run([item('L', 'low'), item('H', 'high')], 600, { low: 1, medium: 1, high: 5 });
    expect(count(custom, 'H')).toBe(500);
  });

  it('loops a single item', () => {
    expect(run([item('A', 'low')], 3)).toEqual(['A', 'A', 'A']);
  });

  it('spreads many items evenly per level', () => {
    const items = [item('L1', 'low'), item('L2', 'low'), item('M1', 'medium'), item('H1', 'high')];
    const seq = run(items, 7000);
    expect(count(seq, 'L1')).toBe(1000);
    expect(count(seq, 'L2')).toBe(1000);
    expect(count(seq, 'M1')).toBe(2000);
    expect(count(seq, 'H1')).toBe(3000);
  });

  it('weights subscriptions, not pieces, and alternates pieces inside a subscription', () => {
    const items = [item('H', 'high', 'h1'), item('H', 'high', 'h2'), item('L', 'low', 'l1')];
    const r = createRotation(items, W);
    const pieces: string[] = [];
    for (let i = 0; i < 4000; i++) pieces.push(r.next()!.media.id);
    expect(count(pieces, 'm-h1')).toBe(1500);
    expect(count(pieces, 'm-h2')).toBe(1500);
    expect(count(pieces, 'm-l1')).toBe(1000);
    // the same piece never plays twice in a row while there is another one to show
    expect(repeats(pieces)).toBe(0);
  });
});

describe('createRotation with a different order on each TV', () => {
  // Small seeded generator: each "TV" gets its own sequence of random numbers.
  const seeded = (seed: number) => () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const shuffled = (items: Item[], n: number, seed: number, field: 'campaignId' | 'media' = 'campaignId') => {
    const r = createRotation(items, W, { random: seeded(seed) });
    const seq: string[] = [];
    for (let i = 0; i < n; i++) {
      const it = r.next()!;
      seq.push(field === 'media' ? it.media.id : it.campaignId);
    }
    return seq;
  };
  const mix = [item('L', 'low'), item('M', 'medium'), item('H', 'high')];

  it('keeps the 1:2:3 proportion and never airs the same subscription twice in a row', () => {
    for (const seed of [1, 2, 3, 42]) {
      const seq = shuffled(mix, 6000, seed);
      expect(Math.abs(count(seq, 'L') - 1000)).toBeLessThanOrEqual(2);
      expect(Math.abs(count(seq, 'M') - 2000)).toBeLessThanOrEqual(2);
      expect(Math.abs(count(seq, 'H') - 3000)).toBeLessThanOrEqual(2);
      expect(repeats(seq)).toBe(0);
    }
  });

  it('two TVs do not follow the same order', () => {
    const equal = ['A', 'B', 'C', 'D', 'E'].map((id) => item(id, 'low'));
    expect(shuffled(equal, 30, 1).join()).not.toBe(shuffled(equal, 30, 2).join());
  });

  it('the order changes from one round to the next, not just where it starts', () => {
    const equal = ['A', 'B', 'C', 'D', 'E'].map((id) => item(id, 'low'));
    const seq = shuffled(equal, 50, 7);
    const rounds = new Set<string>();
    for (let i = 0; i < 50; i += 5) {
      const round = seq.slice(i, i + 5);
      expect(new Set(round).size).toBe(5); // every subscription once per round
      rounds.add(round.join());
    }
    expect(rounds.size).toBeGreaterThan(1);
    expect(repeats(seq)).toBe(0);
  });

  it('pieces of one subscription share its turns evenly, in varying order', () => {
    const pieces = ['p1', 'p2', 'p3'].map((p) => item('S', 'low', p));
    const seq = shuffled(pieces, 300, 5, 'media');
    for (const p of ['m-p1', 'm-p2', 'm-p3']) expect(count(seq, p)).toBe(100);
    expect(repeats(seq)).toBe(0);
    const laps = new Set<string>();
    for (let i = 0; i < 300; i += 3) laps.add(seq.slice(i, i + 3).join());
    expect(laps.size).toBeGreaterThan(1);
  });
});

describe('the partner\'s own media', () => {
  const seeded = (seed: number) => () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const house = (order: 'sequence' | 'random') =>
    ['a', 'b', 'c', 'd'].map((p) => ({ ...item('house', 'high', p), kind: 'house' as const, order }));
  const housePieces = (r: ReturnType<typeof createRotation>, n: number) => {
    const out: string[] = [];
    while (out.length < n) {
      const next = r.next()!;
      if (next.campaignId === 'house') out.push(next.media.id);
    }
    return out;
  };

  it('in sequence: keeps the partner\'s order even when each TV shuffles', () => {
    const r = createRotation([item('S', 'low'), ...house('sequence')], W, { random: seeded(7), pick: seeded(9) });
    expect(housePieces(r, 8)).toEqual(['m-a', 'm-b', 'm-c', 'm-d', 'm-a', 'm-b', 'm-c', 'm-d']);
  });

  it('random: reshuffles every round even when the TVs keep the same order', () => {
    const r = createRotation([item('S', 'low'), ...house('random')], W, { pick: seeded(3) });
    const rounds = housePieces(r, 40);
    const laps = Array.from({ length: 10 }, (_, i) => rounds.slice(i * 4, i * 4 + 4));
    for (const lap of laps) expect([...lap].sort()).toEqual(['m-a', 'm-b', 'm-c', 'm-d']);
    expect(new Set(laps.map((l) => l.join())).size).toBeGreaterThan(1);
    // Never the same media twice in a row across rounds.
    expect(rounds.some((m, i) => i > 0 && m === rounds[i - 1])).toBe(false);
  });

  it('counts as one group: more media do not take more air time', () => {
    const r = createRotation([item('S', 'high'), ...house('sequence')], W);
    const seq: string[] = [];
    for (let i = 0; i < 600; i++) seq.push(r.next()!.campaignId);
    expect(count(seq, 'S')).toBe(300);
    expect(count(seq, 'house')).toBe(300);
  });
});

describe('blocks', () => {
  const seeded = (seed: number) => () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const piece = (campaign: string, block: string | null, n: number): Item => ({ ...item(campaign, 'medium', `${campaign}${n}`), block });
  const net = (blocks: string[][]) => blocks.flatMap((b, bi) => b.map((_, n) => piece('N', `blk${bi}`, bi * 10 + n)));
  const ids = (r: ReturnType<typeof createRotation>, n: number) => Array.from({ length: n }, () => r.next()!.media.id);

  it('plays a whole block in one turn, then the next block on the campaign\'s next turn', () => {
    const r = createRotation([...net([['a', 'b', 'c'], ['d', 'e']]), item('X', 'medium')], W);
    const seq: string[] = [];
    for (let i = 0; i < 14; i++) seq.push(r.next()!.media.id);
    const nets = seq.filter((m) => m !== 'm-X');
    expect(nets).toEqual(['m-N0', 'm-N1', 'm-N2', 'm-N10', 'm-N11', 'm-N0', 'm-N1', 'm-N2', 'm-N10', 'm-N11']);
    // Blocks stay contiguous: the other campaign never lands inside one.
    expect(seq.join(',')).toMatch(/m-N0,m-N1,m-N2/);
    expect(seq.join(',')).toMatch(/m-N10,m-N11/);
  });

  it('counts a block as a single turn for the weighting', () => {
    const r = createRotation([...net([['a', 'b', 'c', 'd']]), item('X', 'medium')], W);
    const plays: string[] = [];
    for (let i = 0; i < 50; i++) plays.push(r.next()!.campaignId);
    // 10 turns of each campaign: 10 x 4 network pieces + 10 x 1 other.
    expect(count(plays, 'N') / 4).toBeCloseTo(count(plays, 'X'), 0);
  });

  it('interleaves campaigns between blocks', () => {
    const r = createRotation([...net([['a', 'b'], ['c', 'd']]), item('X', 'medium')], W);
    const seq = Array.from({ length: 12 }, () => r.next()!.campaignId);
    expect(seq).toEqual(['N', 'N', 'X', 'N', 'N', 'X', 'N', 'N', 'X', 'N', 'N', 'X']);
  });

  it('keeps pieces without a block as blocks of one, as before', () => {
    const plain = [item('A', 'low'), item('B', 'low'), { ...item('A', 'low', 'A2') }];
    const withNull = plain.map((i) => ({ ...i, block: null }));
    const a = createRotation(plain, W);
    const b = createRotation(withNull, W);
    for (let i = 0; i < 12; i++) {
      expect(b.next()!.media.id).toBe(a.next()!.media.id);
      expect(b.inBlock()).toBe(false);
      expect(a.inBlock()).toBe(false);
    }
  });

  it('only groups consecutive pieces with the same block', () => {
    const items = [piece('N', 'b1', 1), piece('N', 'b1', 2), piece('N', 'b2', 3), piece('N', 'b1', 4)];
    const r = createRotation(items, W);
    r.next();
    expect(r.inBlock()).toBe(true);
    r.next();
    expect(r.inBlock()).toBe(false);
    r.next();
    expect(r.inBlock()).toBe(false);
  });

  it('reports inBlock only while pieces of the current block are still owed', () => {
    const r = createRotation(net([['a', 'b', 'c']]), W);
    expect(r.inBlock()).toBe(false);
    r.next();
    expect(r.inBlock()).toBe(true);
    r.next();
    expect(r.inBlock()).toBe(true);
    r.next();
    expect(r.inBlock()).toBe(false);
  });

  it('reshuffles blocks but never the pieces inside a block', () => {
    const blocks = [['a', 'b', 'c'], ['d', 'e'], ['f', 'g', 'h'], ['i']];
    const r = createRotation(net(blocks), W, { random: seeded(5), pick: seeded(11) });
    const seq = ids(r, 9 * 12);
    const orders = new Set<string>();
    for (let lap = 0; lap < 12; lap++) {
      const run = seq.slice(lap * 9, lap * 9 + 9);
      expect([...run].sort()).toEqual(['m-N0', 'm-N1', 'm-N2', 'm-N10', 'm-N11', 'm-N20', 'm-N21', 'm-N22', 'm-N30'].sort());
      // Each block shows up as a contiguous, in-order run.
      for (const b of ['m-N0,m-N1,m-N2', 'm-N10,m-N11', 'm-N20,m-N21,m-N22']) expect(run.join(',')).toContain(b);
      orders.add(run.join(','));
    }
    expect(orders.size).toBeGreaterThan(1);
  });
});
