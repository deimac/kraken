import type { Item, Level } from './types';

export interface Rotation {
  next(): Item | null;
  /** True while pieces of the current block are still to be delivered by `next()`. */
  inBlock(): boolean;
}

/**
 * Smooth weighted round-robin (as in nginx) over subscriptions: exact proportions, evenly spread. Each subscription's
 * pieces take turns inside its share, so adding pieces never changes how often a subscription airs.
 * Avoids playing the same subscription twice in a row only when another one is owed a turn, so the configured
 * proportion is never distorted.
 *
 * With `random` (a different order on each TV), ties are broken by lot instead of by list position and each
 * subscription's pieces are reshuffled every lap: proportions stay exact, but each TV (and each round) gets its own order.
 *
 * The unit of a campaign's turn is the block: consecutive pieces of the campaign with the same non-null `block` are
 * delivered one after the other by the following `next()` calls, without weighing again (a block counts as one turn).
 * Pieces without a block are blocks of one. Reshuffling moves blocks, never the pieces inside one.
 *
 * A group with its own `order` (the partner's media) ignores the TV setting for its pieces: 'sequence' always plays
 * them in the given order, 'random' reshuffles them every lap using `pick`.
 */
export function createRotation(
  items: Item[],
  weights: Record<Level, number>,
  opts: { random?: () => number; pick?: () => number } = {},
): Rotation {
  const { random, pick: pickRandom = Math.random } = opts;
  const groups = new Map<string, Item[]>();
  for (const item of items) {
    const list = groups.get(item.campaignId);
    if (list) list.push(item);
    else groups.set(item.campaignId, [item]);
  }
  const entries = [...groups.values()].map((list) => {
    const pieces = toBlocks(list);
    const order = list[0]!.order;
    // Which source of randomness reshuffles this group's pieces each lap, if any.
    const reshuffle = order === 'sequence' ? undefined : order === 'random' ? pickRandom : random;
    return { pieces, cursor: 0, weight: Math.max(1, weights[list[0]!.frequencyLevel]), credit: 0, reshuffle };
  });
  const total = entries.reduce((sum, e) => sum + e.weight, 0);
  let last: (typeof entries)[number] | null = null;
  // Rest of the block being played, delivered before the next weighing.
  const rest: Item[] = [];

  return {
    inBlock: () => rest.length > 0,
    next() {
      if (rest.length > 0) return rest.shift()!;
      if (entries.length === 0) return null;
      for (const e of entries) e.credit += e.weight;
      const order = random ? shuffle(entries, random) : entries;
      let best = order[0]!;
      let second: (typeof entries)[number] | null = null;
      for (const e of order.slice(1)) {
        if (e.credit > best.credit) {
          second = best;
          best = e;
        } else if (!second || e.credit > second.credit) {
          second = e;
        }
      }
      const pick = best === last && second && second.credit > 0 ? second : best;
      pick.credit -= total;
      last = pick;
      const lap = pick.cursor % pick.pieces.length;
      if (pick.reshuffle && lap === 0 && pick.pieces.length > 1) {
        const previous = pick.pieces.at(-1)!;
        pick.pieces = shuffle(pick.pieces, pick.reshuffle);
        // Never the same piece twice in a row across laps.
        if (pick.pieces[0] === previous) pick.pieces.push(pick.pieces.shift()!);
      }
      const [piece, ...others] = pick.pieces[lap]!;
      rest.push(...others);
      pick.cursor += 1;
      return piece!;
    },
  };
}

/** Splits a campaign's pieces into blocks: consecutive pieces with the same non-null `block` stay together. */
function toBlocks(list: Item[]): Item[][] {
  const blocks: Item[][] = [];
  for (const item of list) {
    const tail = blocks.at(-1);
    if (item.block && tail && tail[0]!.block === item.block) tail.push(item);
    else blocks.push([item]);
  }
  return blocks;
}

function shuffle<T>(list: T[], random: () => number): T[] {
  const out = list.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}
