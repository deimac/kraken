import type { PlayResult, Screen } from './player';
import { MseSession, holeEnd, mseSupported, type Segment } from './mse-sequence';
import { renderCard } from './cards/render';
import type { Item, Transition } from './types';

/** Something that went wrong on this TV, sent to the panel for diagnosis. */
export interface ScreenIssue {
  kind: 'load_timeout' | 'load_error' | 'image_error' | 'play_rejected' | 'stalled' | 'video_error' | 'mse_error';
  mediaId?: string;
  detail?: string;
}

interface Layer {
  el: HTMLDivElement;
  video: HTMLVideoElement;
  img: HTMLImageElement;
  /** The HTML card (network campaigns), drawn by renderCard. */
  card: HTMLDivElement;
  /** Set while the layer's video is fed by a MediaSource (TV-optimized ads appended back to back). */
  mse?: MseSession;
  /** True while an ad of the layer's MediaSource is being played and watched to its end. */
  watching?: boolean;
}

const MAX_PREFETCH_BYTES = 80 * 1024 * 1024;
const MAX_PREFETCHED = 3;
/** TV copies: attempts per download, and the slowest connection a download is given time for (~1.6 Mbit/s). */
const DOWNLOAD_ATTEMPTS = 3;
const SLOW_BYTES_PER_SECOND = 200 * 1024;
const MAX_DOWNLOAD_MS = 5 * 60_000;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/**
 * play(), tried again when the browser interrupted it (AbortError: a pause, a reload, or Chrome pausing a page it
 * thinks is not visible): a passing interruption must not cost the ad its turn. Other refusals fail at once.
 */
async function playRetrying(video: HTMLVideoElement, attempts = 3): Promise<void> {
  for (let i = 1; ; i++) {
    try {
      await video.play();
      return;
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError' || i >= attempts) throw err;
      await sleep(300);
    }
  }
}

const pageHidden = () => document.visibilityState === 'hidden';

/**
 * As withTimeout, but the clock only runs while the page is visible: a hidden page has its videos paused and its
 * timers slowed down by the browser, and what waits on playback there is not late.
 */
function withVisibleTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    let left = ms;
    const step = Math.min(1000, ms);
    const tick = setInterval(() => {
      if (!pageHidden()) left -= step;
      if (left <= 0) finish(fallback);
    }, step);
    const finish = (value: T) => {
      clearInterval(tick);
      resolve(value);
    };
    p.then(finish, () => finish(fallback));
  });
}

const withTimeout = <T>(p: Promise<T>, ms: number, fallback: T) => Promise.race([p, sleep(ms).then(() => fallback)]);

/** Two reusable layers: one on screen, one loading the next ad. */
export class DomScreen implements Screen {
  private readonly stage: HTMLDivElement;
  private readonly waiting: HTMLDivElement;
  private readonly layers: [Layer, Layer];
  private active = 1; // the first present() shows layer 0
  private transitionMs = 600;
  private freeAt: Promise<void> = Promise.resolve();
  private readonly loadTimeoutMs: number;
  private readonly stallTimeoutMs: number;
  private readonly retryDelayMs: number;
  private readonly onIssue: (issue: ScreenIssue) => void;
  /** mediaId → object URL of a video downloaded ahead (at most a couple, to spare the TV's memory). */
  private readonly prefetched = new Map<string, Promise<string | null>>();
  private tvCodecs: string | undefined;
  /** The TV copy whose append was just refused, kept for the retry on a fresh buffer (one, and only until then). */
  private lastDownload: { mediaId: string; bytes: ArrayBuffer } | null = null;
  /** Where the last preloaded MediaSource ad sits; chained = appended to the video on screen (same layer). */
  private prepared: { layer: Layer; segment: Segment; chained: boolean } | null = null;

  constructor(
    root: HTMLElement,
    opts: { loadTimeoutMs?: number; stallTimeoutMs?: number; retryDelayMs?: number; onIssue?: (issue: ScreenIssue) => void } = {},
  ) {
    this.onIssue = opts.onIssue ?? (() => undefined);
    this.loadTimeoutMs = opts.loadTimeoutMs ?? 30_000;
    this.stallTimeoutMs = opts.stallTimeoutMs ?? 15_000;
    this.retryDelayMs = opts.retryDelayMs ?? 2000;
    this.stage = document.createElement('div');
    this.stage.className = 'stage fade';
    root.appendChild(this.stage);
    this.layers = [this.makeLayer(), this.makeLayer()];
    this.waiting = document.createElement('div');
    this.waiting.className = 'waiting hidden';
    this.waiting.innerHTML =
      '<img class="brand-mark" src="/player/kraken-symbol.png" alt="" /><h1>Kraken Ads</h1><p>Aguardando campanhas…</p>';
    root.appendChild(this.waiting);
    // Browsers pause videos of a page they think is hidden (Chrome on Windows when the window is covered or
    // minimized): pick the ad up again as soon as the page is visible.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') this.resumeOnScreen();
    });
  }

  /** Plays the video on screen again when something paused it before its end. */
  private resumeOnScreen(): void {
    const v = this.layers[this.active]!.video;
    if (v.getAttribute('src') && v.classList.contains('show') && v.paused && !v.ended) void v.play()?.catch(() => undefined);
  }

  private makeLayer(): Layer {
    const el = document.createElement('div');
    el.className = 'layer';
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    video.setAttribute('playsinline', '');
    const img = document.createElement('img');
    img.alt = '';
    const card = document.createElement('div');
    card.className = 'card';
    el.append(video, img, card);
    this.stage.appendChild(el);
    return { el, video, img, card };
  }

  setTransition(type: Transition, ms: number): void {
    this.transitionMs = type === 'cut' ? 0 : ms;
    this.stage.classList.remove('fade', 'slide', 'cut');
    this.stage.classList.add(type);
    this.stage.style.setProperty('--t', `${this.transitionMs}ms`);
  }

  setMuted(muted: boolean): void {
    for (const l of this.layers) l.video.muted = muted;
  }

  showWaiting(on: boolean): void {
    this.waiting.classList.toggle('hidden', !on);
  }

  setTvCodecs(codecs: string | undefined): void {
    this.tvCodecs = codecs;
  }

  /** True when `next` can be appended to the video now on screen, so it needs no second decoder. */
  canChain(current: Item, next: Item): boolean {
    return (
      mseSupported(this.tvCodecs) &&
      !!current.media.tvUrl &&
      !!next.media.tvUrl &&
      !!this.layers[this.active]!.mse?.usable
    );
  }

  /**
   * Downloads the TV copy (tried again on network errors) and appends it to the layer's MediaSource. On failure the
   * buffer stops being used; if it is on screen it is left alone until its ad ends.
   */
  private async appendTo(layer: Layer, item: Item, onScreen: boolean): Promise<Segment | null> {
    let bytes: ArrayBuffer | undefined;
    try {
      bytes = await this.downloadTv(item);
      // On a video that is playing, the ad only goes in when the playhead nears the end of what is buffered.
      const wait = this.loadTimeoutMs + layer.mse!.remainingMs() + 5000;
      const segment = await withVisibleTimeout(layer.mse!.append(item.media.id, bytes, (item.media.durationMs ?? 0) / 1000), wait, null);
      if (!segment) throw new Error(`append refused: ${layer.mse?.lastError || 'timeout'}`.slice(0, 300));
      return segment;
    } catch (err) {
      if (bytes) this.lastDownload = { mediaId: item.media.id, bytes };
      this.onIssue({ kind: 'mse_error', mediaId: item.media.id, detail: (err as Error).message });
      if (onScreen) layer.mse?.disable();
      else this.dropMse(layer);
      return null;
    }
  }

  /**
   * The TV copy's bytes. Each attempt gets time for its size at a slow connection (never less than the load timeout);
   * a dropped connection or a server error is tried again after a pause, a missing file (404) is not.
   */
  private async downloadTv(item: Item): Promise<ArrayBuffer> {
    // An append the TV refused is retried on a fresh buffer right after: reuse the bytes instead of downloading again.
    const kept = this.lastDownload;
    this.lastDownload = null;
    if (kept?.mediaId === item.media.id) return kept.bytes;
    const limit = Math.min(MAX_DOWNLOAD_MS, Math.max(this.loadTimeoutMs * 2, (item.media.sizeBytes / SLOW_BYTES_PER_SECOND) * 1000));
    let last: Error = new Error('download');
    for (let attempt = 0; attempt < DOWNLOAD_ATTEMPTS; attempt++) {
      if (attempt > 0) await sleep(this.retryDelayMs * attempt);
      const abort = new AbortController();
      const work = (async () => {
        const res = await fetch(item.media.tvUrl!, { credentials: 'same-origin', signal: abort.signal });
        if (!res.ok) throw Object.assign(new Error(`download ${res.status}`), { final: res.status === 404 || res.status === 403 });
        return res.arrayBuffer();
      })();
      try {
        const bytes = await withTimeout(work, limit, null);
        if (bytes) return bytes;
        last = new Error('timeout');
      } catch (err) {
        last = err as Error;
        if ((err as { final?: boolean }).final) break;
      } finally {
        abort.abort();
      }
    }
    throw last;
  }

  private dropMse(layer: Layer): void {
    layer.mse?.destroy();
    layer.mse = undefined;
    layer.watching = false;
    this.releaseVideo(layer.video);
  }

  /**
   * Nothing left to play on the layer's video: paused, or a MediaSource that takes no more ads with no ad playing
   * (at the end of its data a MediaSource video is not paused, it waits for more that will never come). Ads appended
   * but never played (dropped by a manifest change, or appended after their time ran out) do not keep it busy.
   */
  private videoIdle(layer: Layer): boolean {
    const mse = layer.mse;
    return layer.video.paused || (!!mse && !mse.usable && !layer.watching);
  }

  /** The video on screen is busy decoding (TVs have a single decoder): nothing else may load meanwhile. */
  private videoPlayingOnScreen(): boolean {
    const layer = this.layers[this.active]!;
    return !!layer.video.getAttribute('src') && !this.videoIdle(layer);
  }

  /** An idle video on screen (paused under an image, or a finished MediaSource) still holds the decoder: free it. */
  private freeIdleDecoder(): void {
    const layer = this.layers[this.active]!;
    if (!layer.video.getAttribute('src') || !this.videoIdle(layer)) return;
    this.holdLastFrame(layer);
    if (layer.mse) this.dropMse(layer);
    else this.releaseVideo(layer.video);
  }

  /** TV-optimized video through MediaSource: appended to the ad on screen when possible, else to the hidden layer. */
  private async preloadMse(item: Item): Promise<boolean> {
    const onScreen = this.layers[this.active]!;
    if (this.videoPlayingOnScreen()) {
      if (!onScreen.mse?.usable) return false; // never a second decoder: wait for the next turn
      const segment = await this.appendTo(onScreen, item, true);
      if (!segment) return false;
      this.prepared = { layer: onScreen, segment, chained: true };
      return true;
    }
    this.freeIdleDecoder();
    const layer = this.layers[1 - this.active]!;
    layer.img.removeAttribute('src');
    this.clearCard(layer);
    // A paused buffer is reused, unless an ad dropped halfway is still waiting in it.
    if (!layer.mse?.usable || layer.mse.pending) {
      this.dropMse(layer);
      layer.mse = new MseSession(layer.video, this.tvCodecs!);
    }
    const segment = await this.appendTo(layer, item, false);
    if (!segment) return false;
    layer.video.currentTime = segment.start; // the playhead must sit on the new data for canplay to fire
    if (layer.video.readyState < 3) {
      await withTimeout(new Promise((r) => layer.video.addEventListener('canplay', r, { once: true })), this.loadTimeoutMs, null);
    }
    this.prepared = { layer, segment, chained: false };
    return true;
  }

  async preload(item: Item): Promise<boolean> {
    await this.freeAt; // never touch the layer that is still transitioning out
    this.prepared = null;
    const isVideo = item.media.mediaType === 'video';
    if (isVideo && item.media.tvUrl && mseSupported(this.tvCodecs)) {
      if (await this.preloadMse(item)) return true;
      if (this.videoPlayingOnScreen()) return false;
      // MediaSource refused it: fall back to the uploaded file, one video at a time.
    }
    if (isVideo) {
      if (this.videoPlayingOnScreen()) return false; // a second decoder would black out the screen
      this.freeIdleDecoder();
    }
    const layer = this.layers[1 - this.active]!;
    if (!isVideo && layer.mse?.usable) layer.img.removeAttribute('src');
    else this.release(layer);
    this.clearCard(layer);
    if (item.media.mediaType === 'card') return this.preloadCard(layer, item);
    if (item.media.mediaType === 'image') {
      const img = layer.img;
      const loaded = new Promise<boolean>((resolve) => {
        img.onload = () => resolve(true);
        img.onerror = () => resolve(false);
      });
      img.src = item.media.url;
      // decode() also waits for decoding; older TV browsers only have load/error.
      const ready = img.decode ? img.decode().then(() => true, () => false) : loaded;
      const ok = await withTimeout(ready, this.loadTimeoutMs, false);
      img.onload = img.onerror = null;
      if (!ok) this.onIssue({ kind: 'image_error', mediaId: item.media.id });
      return ok;
    }
    const video = layer.video;
    let finish!: (ok: boolean) => void;
    const ready = new Promise<boolean>((resolve) => {
      finish = resolve;
    });
    let failedWithError = false;
    const onReady = () => finish(true);
    const onError = () => {
      failedWithError = true;
      finish(false);
    };
    // Some TV browsers fire canplay but never canplaythrough.
    video.addEventListener('canplay', onReady);
    video.addEventListener('canplaythrough', onReady);
    video.addEventListener('error', onError);
    const ahead = this.prefetched.get(item.media.id);
    const local = ahead ? await withTimeout(ahead, this.loadTimeoutMs, null) : null;
    video.src = local ?? item.media.url;
    video.load();
    const ok = await withTimeout(ready, this.loadTimeoutMs, false);
    video.removeEventListener('canplay', onReady);
    video.removeEventListener('canplaythrough', onReady);
    video.removeEventListener('error', onError);
    const usable = ok || video.readyState >= 3; // HAVE_FUTURE_DATA: enough to start
    if (!usable) {
      this.onIssue(
        failedWithError
          ? { kind: 'load_error', mediaId: item.media.id, detail: `code=${video.error?.code ?? '?'} ${video.error?.message ?? ''}`.trim() }
          : { kind: 'load_timeout', mediaId: item.media.id, detail: `readyState=${video.readyState} networkState=${video.networkState}` },
      );
    }
    return usable;
  }

  /** Loads the card's photo (when it has one) into a throwaway image, then draws the card on the hidden layer. */
  private async preloadCard(layer: Layer, item: Item): Promise<boolean> {
    const card = item.media.card;
    if (!card) return false;
    layer.img.removeAttribute('src');
    let imageUrl: string | null = null;
    if (card.hasImage) {
      const img = new Image();
      const loaded = new Promise<boolean>((resolve) => {
        img.onload = () => resolve(true);
        img.onerror = () => resolve(false);
      });
      img.src = item.media.url;
      const ready = img.decode ? img.decode().then(() => true, () => false) : loaded;
      const ok = await withTimeout(ready, this.loadTimeoutMs, false);
      img.onload = img.onerror = null;
      if (!ok) {
        this.onIssue({ kind: 'image_error', mediaId: item.media.id });
        return false;
      }
      imageUrl = item.media.url;
    }
    renderCard(layer.card, card, imageUrl);
    return true;
  }

  private clearCard(layer: Layer): void {
    layer.card.replaceChildren();
    layer.card.className = 'card';
  }

  async present(item: Item): Promise<PlayResult> {
    const prepared = this.prepared?.segment.mediaId === item.media.id ? this.prepared : null;
    this.prepared = null;
    if (prepared?.chained) {
      // Already appended after the ad on screen: same layer, same decoder, no reload.
      const { layer, segment } = prepared;
      layer.mse?.skipBefore(segment);
      const t = layer.video.currentTime;
      if (t < segment.start - 0.25 || t > segment.end) layer.video.currentTime = segment.start;
      if (layer.video.paused) await playRetrying(layer.video).catch(() => undefined);
      return this.watchSegment(layer, segment);
    }
    const previous = this.active;
    const nextIndex = 1 - previous;
    const incoming = this.layers[nextIndex]!;
    const outgoing = this.layers[previous]!;
    // Lock synchronously: preload() must not touch the outgoing layer until the transition ends.
    let unlock!: () => void;
    this.freeAt = new Promise<void>((r) => {
      unlock = r;
    });
    this.active = nextIndex;

    const isVideo = item.media.mediaType === 'video';
    const isCard = item.media.mediaType === 'card';
    incoming.video.classList.toggle('show', isVideo);
    incoming.img.classList.toggle('show', !isVideo && !isCard);
    incoming.card.classList.toggle('show', isCard);
    const segment = isVideo && prepared?.layer === incoming ? prepared.segment : undefined;
    if (segment) incoming.mse?.skipBefore(segment);
    if (isVideo) {
      incoming.video.currentTime = segment ? segment.start : 0;
      try {
        await playRetrying(incoming.video);
      } catch (err) {
        const e = err as Error;
        this.onIssue({ kind: 'play_rejected', mediaId: item.media.id, detail: (e?.name ? `${e.name}: ${e.message}` : String(err)).slice(0, 300) });
        this.active = previous; // the current ad stays on screen
        unlock();
        return 'failed';
      }
    }

    incoming.el.classList.remove('out');
    incoming.el.classList.add('on');
    outgoing.el.classList.remove('on');
    outgoing.el.classList.add('out');
    void sleep(this.transitionMs + 50).then(() => {
      outgoing.el.classList.remove('out');
      // Fully unload (not just pause): a paused video still holds the TV's only decoder. A MediaSource video is only
      // paused: the next TV-optimized ad will be appended to it.
      if (outgoing.mse?.usable) outgoing.video.pause();
      else if (outgoing.mse) this.dropMse(outgoing);
      else if (outgoing.video.getAttribute('src')) this.releaseVideo(outgoing.video);
      unlock();
    });

    if (!isVideo) {
      await sleep((item.media.displaySeconds ?? (isCard ? 12 : 10)) * 1000);
      return 'completed';
    }
    if (segment) return this.watchSegment(incoming, segment);
    return this.watchVideo(incoming.video, item.media.id);
  }

  /** An ad inside a MediaSource ends when the playhead reaches its end (the stream itself goes on). */
  private watchSegment(layer: Layer, segment: Segment): Promise<PlayResult> {
    const video = layer.video;
    const report = this.onIssue;
    layer.watching = true;
    return new Promise((resolve) => {
      let lastTime = video.currentTime;
      let lastMoved = Date.now();
      let trimmed = false;
      // Runs on a timer and on the video's own progress: a browser that slows timers down (a tab in the background)
      // must still see the ad end.
      const check = () => {
        // While pieces of the ad are still to come its end is only an estimate: it ends once all of it is in.
        if (!segment.open && video.currentTime >= segment.end - 0.12) return finish(segment.cut ? 'failed' : 'completed');
        const now = Date.now();
        // A hidden page (covered or minimized window) may have its video paused by the browser: that is not a stall.
        if (pageHidden() || video.currentTime !== lastTime) {
          lastTime = video.currentTime;
          lastMoved = now;
        }
        if (!trimmed && video.currentTime >= segment.start + 1) {
          // Well into this ad: the ads before it are no longer needed. TVs have little memory for video.
          trimmed = true;
          layer.mse?.trimBefore(segment.start, 0.1);
        }
        const still = now - lastMoved;
        if (still >= 200) {
          // Stuck in a hole between ads (or inside one): jump to where the data resumes, as Shaka's gap jumping does.
          const t = video.currentTime;
          const resume = t < segment.start && segment.start - t <= 1 ? segment.start : holeEnd(video);
          if (resume !== null && resume > t) {
            video.currentTime = resume + 0.001;
            lastMoved = now;
            return;
          }
        }
        if (still >= this.stallTimeoutMs) {
          report({ kind: 'stalled', mediaId: segment.mediaId, detail: `mse at ${Math.round(video.currentTime)}s readyState=${video.readyState}` });
          finish('failed');
        }
      };
      const tick = setInterval(check, 100);
      video.addEventListener('timeupdate', check);
      const onError = () => {
        report({ kind: 'video_error', mediaId: segment.mediaId, detail: `mse code=${video.error?.code ?? '?'}` });
        finish('failed');
      };
      const finish = (result: PlayResult) => {
        clearInterval(tick);
        video.removeEventListener('timeupdate', check);
        video.removeEventListener('error', onError);
        segment.played = true;
        layer.watching = false;
        resolve(result);
      };
      video.addEventListener('error', onError);
    });
  }

  private watchVideo(video: HTMLVideoElement, mediaId: string): Promise<PlayResult> {
    const report = this.onIssue;
    return new Promise((resolve) => {
      let lastTime = video.currentTime;
      const watchdog = setInterval(() => {
        if (video.currentTime === lastTime && !pageHidden()) {
          report({ kind: 'stalled', mediaId, detail: `at ${Math.round(video.currentTime)}s readyState=${video.readyState}` });
          finish('failed');
        }
        lastTime = video.currentTime;
      }, this.stallTimeoutMs);
      const onEnded = () => finish('completed');
      const onError = () => {
        report({ kind: 'video_error', mediaId, detail: `code=${video.error?.code ?? '?'}` });
        finish('failed');
      };
      function finish(result: PlayResult) {
        clearInterval(watchdog);
        video.removeEventListener('ended', onEnded);
        video.removeEventListener('error', onError);
        resolve(result);
      }
      video.addEventListener('ended', onEnded);
      video.addEventListener('error', onError);
    });
  }

  prefetch(item: Item): void {
    const { id, url, mediaType, sizeBytes } = item.media;
    if (mediaType !== 'video' || this.prefetched.has(id) || sizeBytes > MAX_PREFETCH_BYTES) return;
    const download = fetch(url, { credentials: 'same-origin' })
      .then((r) => (r.ok ? r.blob() : null))
      .then((blob) => (blob ? URL.createObjectURL(blob) : null))
      .catch(() => null);
    this.prefetched.set(id, download);
    while (this.prefetched.size > MAX_PREFETCHED) {
      const [oldId, oldUrl] = this.prefetched.entries().next().value!;
      this.prefetched.delete(oldId);
      void oldUrl.then((u) => {
        if (u && !this.layers.some((l) => l.video.getAttribute('src') === u)) URL.revokeObjectURL(u);
      });
    }
  }

  freezeVideo(): void {
    const layer = this.layers[this.active]!;
    if (!layer.video.getAttribute('src')) return;
    this.holdLastFrame(layer);
    if (layer.mse) this.dropMse(layer);
    else this.releaseVideo(layer.video);
  }

  /**
   * Copies the frame on screen into the layer's image, so freeing the video's decoder leaves that frame up (and the
   * next transition starts from it) instead of a black screen while the next video loads.
   */
  private holdLastFrame(layer: Layer): void {
    const video = layer.video;
    if (!video.classList.contains('show')) return; // under an image or a card: nothing of it is on screen
    try {
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const ctx = canvas.getContext('2d');
      if (ctx && canvas.width > 0) {
        ctx.drawImage(video, 0, 0);
        layer.img.src = canvas.toDataURL('image/jpeg', 0.85);
        layer.img.classList.add('show');
        video.classList.remove('show');
      }
    } catch {
      // Some TV browsers cannot read video frames: a short dark gap instead.
    }
  }

  private releaseVideo(video: HTMLVideoElement): void {
    video.pause();
    video.removeAttribute('src');
    video.load();
  }

  /** Frees the decoder of a layer that is not on screen. */
  private release(layer: Layer): void {
    if (layer.mse) this.dropMse(layer);
    else this.releaseVideo(layer.video);
    layer.img.removeAttribute('src');
    this.clearCard(layer);
  }
}
