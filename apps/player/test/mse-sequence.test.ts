import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DomScreen } from '../src/dom-screen';
import { MseSession, mseSupported, splitFragments } from '../src/mse-sequence';
import { runPlayer, type PlayResult, type Screen } from '../src/player';
import type { Item, Manifest } from '../src/types';

const CODECS = 'avc1.640028, mp4a.40.2';
const AD_SECONDS = 15;

/**
 * Minimal MediaSource: each appended ad adds 15 s to the timeline, as "sequence" mode would. `lead` mimics files whose
 * video starts a little after the audio (B-frame delay): the buffered ranges then have a small hole before each ad.
 */
class FakeSourceBuffer extends EventTarget {
  static lead = 0;
  /** Seconds each append adds: a whole ad, or one fragment in the piece-by-piece tests. */
  static perAppend = AD_SECONDS;
  mode = 'segments';
  updating = false;
  /** Where the next piece goes: set through timestampOffset, then each piece follows the one before it. */
  private next = 0;
  get timestampOffset() {
    return this.next;
  }
  set timestampOffset(v: number) {
    this.next = v;
  }
  appended: number[] = [];
  removed: [number, number][] = [];
  fail = false;
  /** Refuses appends while this holds, as a buffer with no room until the playhead has moved on. */
  full: (() => boolean) | null = null;
  private ranges: [number, number][] = [];
  buffered = this.view();
  private view() {
    const r = this.ranges.map((x) => [...x] as [number, number]);
    return { length: r.length, start: (i: number) => r[i]![0], end: (i: number) => r[i]![1] };
  }
  appendBuffer(bytes: ArrayBuffer) {
    if (this.fail) throw new DOMException('broken', 'InvalidStateError');
    if (this.full?.()) throw new DOMException('full', 'QuotaExceededError');
    this.appended.push(bytes.byteLength);
    this.updating = true;
    queueMicrotask(() => {
      // Chromium sequence mode: frames go at the group start; timestampOffset does NOT become the end.
      const from = this.next + FakeSourceBuffer.lead;
      const to = this.next + FakeSourceBuffer.perAppend;
      this.next = to;
      const last = this.ranges.at(-1);
      if (last && from <= last[1]) last[1] = Math.max(last[1], to);
      else this.ranges.push([from, to]);
      this.buffered = this.view();
      this.updating = false;
      this.dispatchEvent(new Event('updateend'));
    });
  }
  remove(start: number, end: number) {
    this.removed.push([start, end]);
    queueMicrotask(() => {
      this.ranges = this.ranges.filter((r) => r[1] > end).map((r) => [Math.max(r[0], end), r[1]]);
      this.buffered = this.view();
      this.dispatchEvent(new Event('updateend'));
    });
  }
}
class FakeMediaSource extends EventTarget {
  static isTypeSupported = (t: string) => t.includes('avc1.640028');
  static last: FakeMediaSource;
  sb = new FakeSourceBuffer();
  constructor() {
    super();
    FakeMediaSource.last = this;
    queueMicrotask(() => this.dispatchEvent(new Event('sourceopen')));
  }
  addSourceBuffer() {
    return this.sb;
  }
}

/** A fragmented MP4 as the server's TV copies are laid out: ftyp, moov, `fragments` × (moof + mdat), mfra. */
function mp4(fragments: number): ArrayBuffer {
  const box = (type: string, size: number) => {
    const b = new Uint8Array(size);
    new DataView(b.buffer).setUint32(0, size);
    for (let i = 0; i < 4; i++) b[4 + i] = type.charCodeAt(i);
    return b;
  };
  const boxes = [box('ftyp', 16), box('moov', 16), ...Array.from({ length: fragments }, () => [box('moof', 8), box('mdat', 16)]).flat(), box('mfra', 12)];
  const out = new Uint8Array(boxes.reduce((n, b) => n + b.byteLength, 0));
  let offset = 0;
  for (const b of boxes) {
    out.set(b, offset);
    offset += b.byteLength;
  }
  return out.buffer;
}

const tvVideo = (id: string): Item => ({
  campaignId: `c-${id}`, kind: 'commercial', name: id, frequencyLevel: 'low',
  media: {
    id, url: `/api/media/${id}`, tvUrl: `/api/media/${id}/tv`, mediaType: 'video', mime: 'video/mp4', sha256: 's',
    sizeBytes: 10, durationMs: AD_SECONDS * 1000, displaySeconds: null,
  },
});

beforeEach(() => {
  vi.stubGlobal('MediaSource', FakeMediaSource);
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:ms', revokeObjectURL: vi.fn() }));
  vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array(8))));
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
});
afterEach(() => {
  FakeSourceBuffer.lead = 0;
  FakeSourceBuffer.perAppend = AD_SECONDS;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

describe('MseSession', () => {
  it('appends ads back to back and knows where each one sits on the timeline', async () => {
    expect(mseSupported(CODECS)).toBe(true);
    expect(mseSupported(undefined)).toBe(false);
    const session = new MseSession(document.createElement('video'), CODECS);
    const a = await session.append('a', new ArrayBuffer(4));
    const b = await session.append('b', new ArrayBuffer(4));
    expect(a).toMatchObject({ start: 0, end: 15 });
    expect(b).toMatchObject({ start: 15, end: 30 });
    expect(FakeMediaSource.last.sb.mode).toBe('sequence');
    expect(session.segments).toEqual([a, b]);
  });

  it('cuts a fragmented file into init + first fragment, then one piece per fragment, dropping the index', () => {
    const bytes = mp4(3);
    const pieces = splitFragments(bytes);
    expect(pieces.map((p) => p.byteLength)).toEqual([16 + 16 + 24, 24, 24]); // ftyp + moov + (moof + mdat), …; no mfra
    expect(pieces[1]!.byteOffset).toBe(56);
    expect(splitFragments(new ArrayBuffer(4))).toHaveLength(1); // not understood: appended whole
    expect(splitFragments(mp4(1))).toHaveLength(1);
  });

  it('feeds an ad piece by piece: it can play after the first one and is whole when the last is in', async () => {
    FakeSourceBuffer.perAppend = 3;
    const session = new MseSession(document.createElement('video'), CODECS);
    const a = (await session.append('a', mp4(5), 15))!;
    expect(a).toMatchObject({ start: 0, end: 15, open: true }); // its end is the expected one for now
    expect(FakeMediaSource.last.sb.appended).toHaveLength(1);
    await new Promise((r) => setTimeout(r, 20));
    expect(FakeMediaSource.last.sb.appended).toHaveLength(5);
    expect(a).toMatchObject({ start: 0, end: 15, open: false });
    expect(session.pending).toBe(false);
  });

  it('keeps only some seconds ahead of the playhead and drops what was shown', async () => {
    FakeSourceBuffer.perAppend = 3;
    const video = document.createElement('video');
    const session = new MseSession(video, CODECS);
    const a = (await session.append('a', mp4(12), 36))!;
    await new Promise((r) => setTimeout(r, 20));
    const sb = FakeMediaSource.last.sb;
    expect(sb.appended).toHaveLength(7); // 21 s ahead: enough for now, whatever the ad's length
    expect(a.open).toBe(true);
    video.currentTime = 10;
    await new Promise((r) => setTimeout(r, 600));
    expect(sb.appended).toHaveLength(11); // up to 33 s: 23 s ahead of second 10
    expect(sb.removed).toEqual([[0, 6]]);
    // The next ad waits its turn behind the one being fed.
    const b = session.append('b', mp4(2), 6);
    video.currentTime = 20;
    expect(await b).toMatchObject({ start: 36, open: true });
    expect(a).toMatchObject({ end: 36, open: false });
  });

  it('with no room for a piece, waits for the playhead to move on instead of giving up', async () => {
    FakeSourceBuffer.perAppend = 3;
    const video = document.createElement('video');
    Object.defineProperty(video, 'paused', { value: false });
    const session = new MseSession(video, CODECS);
    await session.append('a', mp4(2), 6);
    await new Promise((r) => setTimeout(r, 20));
    const sb = FakeMediaSource.last.sb;
    sb.full = () => video.currentTime < 3;
    let done = false;
    const b = session.append('b', mp4(2), 6).then((x) => ((done = true), x));
    await new Promise((r) => setTimeout(r, 600));
    expect(done).toBe(false);
    expect(session.usable).toBe(true);
    video.currentTime = 4;
    expect(await b).toMatchObject({ start: 6 });

    // Nothing buffered to play meanwhile: waiting would free nothing, the refusal stands.
    const fresh = new MseSession(document.createElement('video'), CODECS);
    FakeMediaSource.last.sb.full = () => true;
    expect(await fresh.append('a', mp4(2), 6)).toBeNull();
    expect(fresh.lastError).toBe('QuotaExceededError: full'); // shown in the panel's diagnostics
    expect(fresh.usable).toBe(false);
  });

  it('a buffer that breaks halfway through an ad ends it where its data ends', async () => {
    FakeSourceBuffer.perAppend = 3;
    const video = document.createElement('video');
    const session = new MseSession(video, CODECS);
    const a = (await session.append('a', mp4(12), 36))!;
    await new Promise((r) => setTimeout(r, 20));
    FakeMediaSource.last.sb.fail = true;
    const b = session.append('b', mp4(2), 6);
    video.currentTime = 10;
    expect(await b).toBeNull();
    expect(a).toMatchObject({ end: 21, open: false, cut: true });
  });

  it('an ad whose video starts late begins where its data begins, not in the hole before it', async () => {
    FakeSourceBuffer.lead = 0.066;
    const session = new MseSession(document.createElement('video'), CODECS);
    await session.append('a', new ArrayBuffer(4));
    const b = await session.append('b', new ArrayBuffer(4));
    expect(b!.start).toBeCloseTo(15.066, 3);
    expect(b!.end).toBe(30);
  });
});

describe('DomScreen with TV-optimized videos', () => {
  it('appends the next video to the one on screen and plays it on the same element', async () => {
    const root = document.body.appendChild(document.createElement('div'));
    const screen = new DomScreen(root, { loadTimeoutMs: 50 });
    screen.setTvCodecs(CODECS);
    const videos = root.querySelectorAll('video');
    const playing = new Set<HTMLVideoElement>();
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (this: HTMLMediaElement) {
      playing.add(this as HTMLVideoElement);
      return Promise.resolve();
    });
    for (const v of videos) {
      Object.defineProperty(v, 'paused', { get: () => !playing.has(v) });
      Object.defineProperty(v, 'readyState', { value: 4 });
    }

    expect(await screen.preload(tvVideo('a'))).toBe(true);
    const first = screen.present(tvVideo('a'));
    await new Promise((r) => setTimeout(r, 700)); // transition
    expect(screen.canChain(tvVideo('a'), tvVideo('b'))).toBe(true);
    expect(await screen.preload(tvVideo('b'))).toBe(true);
    const element = [...videos].find((v) => v.getAttribute('src') === 'blob:ms')!;
    expect([...videos].filter((v) => v.getAttribute('src') === 'blob:ms')).toHaveLength(1); // one decoder only

    element.currentTime = 14.95;
    expect(await first).toBe('completed');
    const second = screen.present(tvVideo('b'));
    element.currentTime = 17;
    await new Promise((r) => setTimeout(r, 150));
    expect(FakeMediaSource.last.sb.removed).toEqual([[0, 14.9]]); // the first ad leaves memory once the second plays
    element.currentTime = 29.95;
    expect(await second).toBe('completed');
  });

  it('downloads the TV copy again after a dropped connection or a server error, but not after a 404', async () => {
    const issues: { kind: string; detail?: string }[] = [];
    const root = document.body.appendChild(document.createElement('div'));
    const screen = new DomScreen(root, { loadTimeoutMs: 50, retryDelayMs: 1, onIssue: (i) => issues.push(i) });
    screen.setTvCodecs(CODECS);
    for (const v of root.querySelectorAll('video')) Object.defineProperty(v, 'readyState', { value: 4 });
    const fetchMock = vi.mocked(fetch);
    fetchMock
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(new Response(null, { status: 502 }))
      .mockResolvedValueOnce(new Response(new Uint8Array(8)));
    expect(await screen.preload(tvVideo('a'))).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(issues).toEqual([]);

    fetchMock.mockClear();
    fetchMock.mockResolvedValue(new Response(null, { status: 404 }));
    await screen.preload(tvVideo('b')); // falls back to the uploaded file
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/b/tv'))).toHaveLength(1);
    expect(issues[0]).toMatchObject({ kind: 'mse_error', detail: 'download 404' });
  });

  it('an ad waiting its turn while the page is hidden is not reported as refused', async () => {
    const issues: { kind: string; detail?: string }[] = [];
    const root = document.body.appendChild(document.createElement('div'));
    const screen = new DomScreen(root, { loadTimeoutMs: 50, onIssue: (i) => issues.push(i) });
    screen.setTvCodecs(CODECS);
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    for (const v of root.querySelectorAll('video')) {
      Object.defineProperty(v, 'paused', { get: () => false });
      Object.defineProperty(v, 'readyState', { value: 4 });
    }
    expect(await screen.preload(tvVideo('a'))).toBe(true);
    void screen.present(tvVideo('a'));
    await new Promise((r) => setTimeout(r, 700));
    expect(await screen.preload(tvVideo('b'))).toBe(true);
    // A third ad waits for the playhead (30 s buffered ahead), which a hidden page keeps still.
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    vi.useFakeTimers();
    let settled = false;
    void screen.preload(tvVideo('c')).then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(120_000);
    expect(settled).toBe(false);
    expect(issues).toEqual([]);
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(issues).toMatchObject([{ kind: 'mse_error', detail: 'append refused: timeout' }]); // visible and still waiting
    vi.useRealTimers();
  });

  it('jumps the small hole between two ads instead of stalling in it', async () => {
    FakeSourceBuffer.lead = 0.066;
    const root = document.body.appendChild(document.createElement('div'));
    const screen = new DomScreen(root, { loadTimeoutMs: 50 });
    screen.setTvCodecs(CODECS);
    const videos = root.querySelectorAll('video');
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    for (const v of videos) {
      Object.defineProperty(v, 'paused', { get: () => false });
      Object.defineProperty(v, 'readyState', { value: 4 });
    }
    expect(await screen.preload(tvVideo('a'))).toBe(true);
    const element = [...videos].find((v) => v.getAttribute('src') === 'blob:ms')!;
    const first = screen.present(tvVideo('a'));
    await new Promise((r) => setTimeout(r, 700));
    expect(await screen.preload(tvVideo('b'))).toBe(true);
    element.currentTime = 15; // the first ad ended; the playhead sits in the hole and does not move
    expect(await first).toBe('completed');
    const second = screen.present(tvVideo('b'));
    await new Promise((r) => setTimeout(r, 600));
    expect(element.currentTime).toBeGreaterThanOrEqual(15.066);
    element.currentTime = 29.95;
    expect(await second).toBe('completed');
  });
});

describe('runPlayer with chainable videos', () => {
  it('keeps preloading during playback (no one-at-a-time wait) when videos can be chained', async () => {
    const log: string[] = [];
    const screen: Screen = {
      preload: vi.fn(async (i: Item) => (log.push(`preload ${i.media.id}`), true)),
      present: vi.fn(async (i: Item): Promise<PlayResult> => {
        log.push(`present ${i.media.id}`);
        await Promise.resolve();
        log.push(`end ${i.media.id}`);
        return 'completed';
      }),
      setTransition: vi.fn(),
      setMuted: vi.fn(),
      showWaiting: vi.fn(),
      freezeVideo: vi.fn(() => log.push('freeze')),
      setTvCodecs: vi.fn(),
      canChain: () => true,
    };
    const m: Manifest = {
      partner: { name: 'P', weights: { low: 1, medium: 2, high: 3 }, transition: 'fade', transitionMs: 600 },
      items: [tvVideo('a'), tvVideo('b')], generatedAt: 'x', tvCodecs: CODECS,
    };
    let n = 0;
    await runPlayer({ screen, manifest: () => m, sleep: async () => {}, running: () => n++ < 2 });
    expect(log.indexOf('preload b')).toBeLessThan(log.indexOf('end a'));
    expect(log).not.toContain('freeze');
    expect(screen.setTvCodecs).toHaveBeenCalledWith(CODECS);
  });
});

describe('DomScreen keeps a single video decoder busy at most', () => {
  const image = (id: string): Item => ({
    campaignId: `c-${id}`, kind: 'commercial', name: id, frequencyLevel: 'low',
    media: { id, url: `/api/media/${id}`, mediaType: 'image', mime: 'image/png', sha256: 's', sizeBytes: 1, durationMs: null, displaySeconds: 1 },
  });

  function setup() {
    Object.defineProperty(HTMLImageElement.prototype, 'decode', { configurable: true, value: () => Promise.resolve() });
    const root = document.body.appendChild(document.createElement('div'));
    const screen = new DomScreen(root, { loadTimeoutMs: 50 });
    screen.setTvCodecs(CODECS);
    const videos = [...root.querySelectorAll('video')];
    const playing = new Set<HTMLMediaElement>();
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (this: HTMLMediaElement) {
      playing.add(this);
      return Promise.resolve();
    });
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (this: HTMLMediaElement) {
      playing.delete(this);
    });
    for (const v of videos) {
      Object.defineProperty(v, 'paused', { get: () => !playing.has(v) });
      Object.defineProperty(v, 'readyState', { value: 4 });
    }
    const loaded = () => videos.filter((v) => v.getAttribute('src')).length;
    return { screen, videos, loaded };
  }

  it('video, image, image, video: the old MediaSource is dropped before another video loads', async () => {
    const { screen, videos, loaded } = setup();
    expect(await screen.preload(tvVideo('v1'))).toBe(true);
    const v1 = screen.present(tvVideo('v1'));
    videos.forEach((v) => (v.currentTime = 15));
    await v1;
    for (const id of ['i1', 'i2']) {
      expect(await screen.preload(image(id))).toBe(true);
      await screen.present(image(id));
      await new Promise((r) => setTimeout(r, 700));
    }
    expect(await screen.preload(tvVideo('v2'))).toBe(true);
    expect(loaded()).toBe(1);
  });

  it('a failed append for the next ad does not cut the ad on screen', async () => {
    const { screen, videos } = setup();
    expect(await screen.preload(tvVideo('a'))).toBe(true);
    void screen.present(tvVideo('a'));
    await new Promise((r) => setTimeout(r, 700));
    const onScreen = videos.find((v) => v.getAttribute('src'))!;
    FakeMediaSource.last.sb.fail = true;
    expect(screen.canChain(tvVideo('a'), tvVideo('b'))).toBe(true);
    await screen.preload(tvVideo('b'));
    expect(onScreen.getAttribute('src')).toBe('blob:ms');
    expect(screen.canChain(tvVideo('a'), tvVideo('c'))).toBe(false);
  });

  it('an ad appended but never played does not keep the screen busy after a failed append', async () => {
    const { screen, videos, loaded } = setup();
    expect(await screen.preload(tvVideo('a'))).toBe(true);
    const a = screen.present(tvVideo('a'));
    await new Promise((r) => setTimeout(r, 700));
    expect(await screen.preload(tvVideo('b'))).toBe(true); // appended, then dropped by a manifest change
    videos.forEach((v) => (v.currentTime = 12)); // near enough the end of what is buffered for the next ad to go in
    FakeMediaSource.last.sb.fail = true;
    expect(await screen.preload(tvVideo('c'))).toBe(false);
    videos.forEach((v) => (v.currentTime = 15));
    expect(await a).toBe('completed');
    expect(await screen.preload(tvVideo('c'))).toBe(true);
    expect(loaded()).toBe(1);
  });

  it('a video paused by the browser while the page is hidden is not reported as stalled', async () => {
    const issues: { kind: string }[] = [];
    Object.defineProperty(HTMLImageElement.prototype, 'decode', { configurable: true, value: () => Promise.resolve() });
    const root = document.body.appendChild(document.createElement('div'));
    const screen = new DomScreen(root, { loadTimeoutMs: 50, stallTimeoutMs: 300, onIssue: (i) => issues.push(i) });
    screen.setTvCodecs(CODECS);
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    for (const v of root.querySelectorAll('video')) Object.defineProperty(v, 'readyState', { value: 4 });
    expect(await screen.preload(tvVideo('a'))).toBe(true);
    let done = false;
    const a = screen.present(tvVideo('a')).then((r) => ((done = true), r));
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    await new Promise((r) => setTimeout(r, 700)); // the playhead does not move: more than the stall limit
    expect(done).toBe(false);
    expect(issues).toEqual([]);
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    expect(await a).toBe('failed'); // visible and still not moving: now it is a stall
    expect(issues).toMatchObject([{ kind: 'stalled' }]);
  });

  it('after a failed append, the next video still loads once the ad on screen has ended (no stuck waiting screen)', async () => {
    const { screen, videos, loaded } = setup();
    expect(await screen.preload(tvVideo('a'))).toBe(true);
    const a = screen.present(tvVideo('a'));
    await new Promise((r) => setTimeout(r, 700));
    FakeMediaSource.last.sb.fail = true;
    expect(await screen.preload(tvVideo('b'))).toBe(false);
    // The ad ends; a MediaSource video at the end of its data is not paused, it waits for more.
    videos.forEach((v) => (v.currentTime = 15));
    expect(await a).toBe('completed');
    expect(await screen.preload(tvVideo('b'))).toBe(true);
    expect(loaded()).toBe(1);
    // The bytes refused on the full buffer are appended to the fresh one: no second download.
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith('/b/tv'))).toHaveLength(1);
  });
});
