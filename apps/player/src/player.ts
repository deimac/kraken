import { createRotation, type Rotation } from './rotation';
import type { Item, Manifest, Transition } from './types';
import type { Program } from './youtube';

export type PlayResult = 'completed' | 'failed';

export interface Screen {
  /** Loads the item into the hidden layer; true when it can start without stalling. */
  preload(item: Item): Promise<boolean>;
  /** Transitions the preloaded item in and resolves when it finished (or failed). */
  present(item: Item): Promise<PlayResult>;
  setTransition(type: Transition, ms: number): void;
  setMuted(muted: boolean): void;
  showWaiting(on: boolean): void;
  /** Keeps the last frame of the video that just ended on screen and frees the TV's video decoder. */
  freezeVideo?(): void;
  /** Downloads a video's file ahead (no decoding) so it can start right after the current video. */
  prefetch?(item: Item): void;
  /** Codecs of the server's TV-optimized videos (MediaSource sequence playback). */
  setTvCodecs?(codecs: string | undefined): void;
  /** True when `next` can follow `current` on the same video decoder (MediaSource), with no gap. */
  canChain?(current: Item, next: Item): boolean;
}

interface Deps {
  screen: Screen;
  manifest(): Manifest | null;
  sleep(ms: number): Promise<void>;
  running(): boolean;
  onPlayed?(item: Item, result: PlayResult): void;
  idleMs?: number;
  /** Source of randomness for a per-TV order (tests pass a fixed one). */
  random?: () => number;
  /** YouTube mode: plays the partner's playlists between ad breaks when the manifest has them. */
  program?: Program;
  now?: () => number;
}

/** When no YouTube video plays (no network to YouTube, every playlist broken), ads only for this long before retrying. */
const PROGRAM_RETRY_MS = 5 * 60_000;

/** Identity of what the rotation depends on; polls returning the same content keep the rotation. */
function signature(m: Manifest): string {
  const w = m.partner.weights;
  return [w.low, w.medium, w.high, m.partner.shuffle ? 'shuffle' : '', ...m.items.map((i) => `${i.campaignId}:${i.media.id}:${i.frequencyLevel}:${i.order ?? ''}:${i.block ?? ''}:${i.media.mediaType === 'card' ? 'card' : ''}:${i.media.tvUrl ? 'tv' : ''}`)].join('|');
}

/** Plays ads forever, always preloading the next one while the current one is on screen. */
export async function runPlayer(deps: Deps): Promise<void> {
  const { screen } = deps;
  const idleMs = deps.idleMs ?? 10_000;
  let source: Manifest | null = null;
  let sourceSignature = '';
  let rotation: Rotation | null = null;
  // closes: no piece of the item's block is left after it (a YouTube break may end right after it).
  // early: loaded while the previous ad was still on screen (nothing had been freed for it yet).
  type Pending = { item: Item; ready: Promise<boolean>; closes: boolean; retried?: boolean; early?: boolean };
  let pending: Pending | null = null;
  let failures = 0;
  const now = deps.now ?? Date.now;
  // YouTube mode: ads still owed in the current break (0: back to YouTube) and when to retry a YouTube that failed.
  let breakLeft = 0;
  let programRetryAt = 0;
  // The item last taken off the queue left pieces of its block to play: the break cannot end before them.
  let midBlock = false;

  while (deps.running()) {
    const m = deps.manifest();
    const program = deps.program && m?.youtube?.playlists.length && now() >= programRetryAt ? m.youtube : null;
    if (!m || (m.items.length === 0 && !program)) {
      pending = null;
      screen.showWaiting(true);
      await deps.sleep(idleMs);
      continue;
    }
    if (m !== source) {
      if (!source || m.partner.transition !== source.partner.transition || m.partner.transitionMs !== source.partner.transitionMs) {
        screen.setTransition(m.partner.transition, m.partner.transitionMs);
      }
      source = m;
      screen.setTvCodecs?.(m.tvCodecs);
      const sig = signature(m);
      if (sig !== sourceSignature) {
        sourceSignature = sig;
        const random = deps.random ?? Math.random;
        rotation = createRotation(m.items, m.partner.weights, m.partner.shuffle ? { random, pick: random } : { pick: random });
        const stillListed =
          pending !== null && m.items.some((i) => i.campaignId === pending!.item.campaignId && i.media.id === pending!.item.media.id);
        if (!stillListed) pending = null;
      }
    }
    if (program && ((breakLeft <= 0 && !(pending && midBlock)) || m.items.length === 0)) {
      // The ads' stage stays underneath with nothing decoding: the TV may have a single video decoder.
      pending = null;
      midBlock = false;
      screen.freezeVideo?.();
      screen.showWaiting(false);
      const ended = await deps.program!.play(program, program.breakEveryVideos);
      if (ended === 0) {
        programRetryAt = now() + PROGRAM_RETRY_MS;
        if (m.items.length === 0) {
          screen.showWaiting(true);
          await deps.sleep(idleMs);
        }
      }
      // After a failed block, ads alone until the retry; then straight back to YouTube.
      breakLeft = ended === 0 ? 0 : program.breakMaxItems;
      continue;
    }
    if (!pending) {
      const first = rotation!.next()!;
      pending = { item: first, ready: screen.preload(first), closes: !rotation!.inBlock() };
    }

    const current: Pending = pending;
    pending = null;
    midBlock = !current.closes;
    if (!(await current.ready)) {
      // Try once more before skipping. A video loaded after the previous one ended may have found the TV's decoder
      // still busy: give it a moment. One loaded early (refused while the previous ad played) retries at once.
      if (current.item.media.mediaType === 'video' && !current.retried) {
        if (!current.early) await deps.sleep(1500);
        pending = { item: current.item, ready: screen.preload(current.item), closes: current.closes, retried: true };
        continue;
      }
      failures++;
      if (failures >= m.items.length) {
        failures = 0;
        // No ad loads: end the break and go back to YouTube.
        if (program) {
          breakLeft = 0;
          continue;
        }
        // Nothing loads (network down, broken files): rest instead of spinning.
        screen.showWaiting(true);
        await deps.sleep(idleMs);
      }
      continue;
    }

    screen.showWaiting(false);
    const playing = screen.present(current.item);
    // A block is never cut: the break goes on until its last piece has played.
    if (program && --breakLeft <= 0 && current.closes) {
      breakLeft = 0;
      // Last ad of the break: nothing to load after it, YouTube comes next.
      const result = await playing;
      deps.onPlayed?.(current.item, result);
      if (result === 'completed') failures = 0;
      continue;
    }
    const next = rotation!.next()!;
    const nextCloses = !rotation!.inBlock();
    // Fire TV and many TVs decode one video at a time: loading the next video while one plays turns both black.
    // Video after video waits for the first to end (its last frame stays on screen); images load meanwhile.
    const oneDecoder =
      current.item.media.mediaType === 'video' && next.media.mediaType === 'video' && !screen.canChain?.(current.item, next);
    if (oneDecoder) screen.prefetch?.(next);
    else pending = { item: next, ready: screen.preload(next), closes: nextCloses, early: true };
    const result = await playing;
    if (oneDecoder) {
      screen.freezeVideo?.();
      pending = { item: next, ready: screen.preload(next), closes: nextCloses };
    }
    deps.onPlayed?.(current.item, result);
    if (result === 'completed') {
      failures = 0;
    } else if (++failures >= m.items.length) {
      // Every ad refuses to play: rest instead of spinning.
      failures = 0;
      pending = null;
      screen.showWaiting(true);
      await deps.sleep(idleMs);
    }
  }
}
