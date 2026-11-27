/** Where an appended ad sits on the shared timeline of the MediaSource. */
export interface Segment {
  mediaId: string;
  start: number;
  end: number;
  played: boolean;
  /** Pieces of the ad are still to be appended: `end` is where it is expected to end. */
  open?: boolean;
  /** The buffer broke before the ad was whole: it ends where its data ends, short of its real end. */
  cut?: boolean;
}

/** True when this browser can append the server's TV-optimized videos into one MediaSource buffer. */
export function mseSupported(codecs: string | undefined): codecs is string {
  return (
    !!codecs &&
    typeof MediaSource !== 'undefined' &&
    typeof MediaSource.isTypeSupported === 'function' &&
    MediaSource.isTypeSupported(`video/mp4; codecs="${codecs}"`)
  );
}

const once = (target: EventTarget, type: string) =>
  new Promise<Event>((resolve) => target.addEventListener(type, resolve, { once: true }));

/** Seconds of video kept ahead of the playhead, and behind it. TVs give video little memory: never a whole ad at once. */
const AHEAD_SECONDS = 20;
const MIN_AHEAD_SECONDS = 6;
const BEHIND_SECONDS = 4;
const PUMP_MS = 500;

/**
 * Cuts a fragmented MP4 into what can be appended piece by piece: the first piece carries the init segment and the
 * first fragment, each of the others one fragment (moof + mdat, 2 s of video in the server's TV copies). A file that
 * is not fragmented (or not understood) comes back whole.
 */
export function splitFragments(bytes: ArrayBuffer): Uint8Array<ArrayBuffer>[] {
  const whole = [new Uint8Array(bytes)];
  const view = new DataView(bytes);
  const length = bytes.byteLength;
  const moofs: number[] = [];
  let end = length;
  let offset = 0;
  while (offset + 8 <= length) {
    let size = view.getUint32(offset);
    const type = String.fromCharCode(view.getUint8(offset + 4), view.getUint8(offset + 5), view.getUint8(offset + 6), view.getUint8(offset + 7));
    if (size === 1) {
      if (offset + 16 > length) return whole;
      size = view.getUint32(offset + 8) * 2 ** 32 + view.getUint32(offset + 12);
    } else if (size === 0) {
      size = length - offset;
    }
    if (size < 8 || offset + size > length) return whole;
    if (type === 'moof') moofs.push(offset);
    if (type === 'mfra') {
      end = offset; // the index at the end of the file: players of fragments do not need it
      break;
    }
    offset += size;
  }
  if (moofs.length < 2) return whole;
  return moofs.map((start, i) => new Uint8Array(bytes, i === 0 ? 0 : start, (moofs[i + 1] ?? end) - (i === 0 ? 0 : start)));
}

interface Job {
  mediaId: string;
  pieces: Uint8Array<ArrayBuffer>[];
  next: number;
  /** Seconds the ad lasts, to place its end before its last piece is in. */
  seconds: number;
  segment: Segment | null;
  quotaTries: number;
  resolve: (segment: Segment | null) => void;
}

/**
 * Resolves when the append under way ends: true when it went in, false on a decode error. Both listeners leave with
 * the first event — a buffer lives for hours and takes a piece every couple of seconds.
 */
function appended(sb: SourceBuffer): Promise<boolean> {
  return new Promise((resolve) => {
    const finish = (ok: boolean) => {
      sb.removeEventListener('updateend', onEnd);
      sb.removeEventListener('error', onError);
      resolve(ok);
    };
    let failed = false;
    const onError = () => {
      failed = true; // an error is followed by updateend
    };
    const onEnd = () => finish(!failed);
    sb.addEventListener('updateend', onEnd);
    sb.addEventListener('error', onError);
  });
}

/**
 * One <video> fed by a MediaSource: ads are appended back to back ("sequence" mode), so a TV with a single video
 * decoder plays them one after another without reloading — no black frame between them. Requires every ad to
 * share codec, resolution and frame rate (the server's TV-optimized copies do).
 *
 * Ads go in piece by piece, as streaming players do: only some seconds ahead of the playhead are buffered and what
 * was shown is removed, so the memory used does not depend on how long the ads are.
 */
export class MseSession {
  readonly segments: Segment[] = [];
  private readonly mediaSource: MediaSource;
  private sourceBuffer: SourceBuffer | null = null;
  private readonly url: string;
  private chain: Promise<unknown> = Promise.resolve();
  private readonly opened: Promise<boolean>;
  private broken = false;
  /** No more ads are taken (the one being fed still gets its pieces). */
  private closed = false;
  private readonly queue: Job[] = [];
  private pumping = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** Where the next ad starts: the end of the last one fully appended. */
  private timelineEnd = 0;
  private ahead = AHEAD_SECONDS;
  /** Why the last append was refused, for the panel's diagnostics. */
  lastError = '';

  constructor(
    private readonly video: HTMLVideoElement,
    private readonly codecs: string,
  ) {
    this.mediaSource = new MediaSource();
    this.url = URL.createObjectURL(this.mediaSource);
    this.opened = once(this.mediaSource, 'sourceopen').then(() => {
      try {
        const sb = this.mediaSource.addSourceBuffer(`video/mp4; codecs="${this.codecs}"`);
        sb.mode = 'sequence';
        this.sourceBuffer = sb;
        return true;
      } catch {
        this.broken = true;
        return false;
      }
    });
    video.src = this.url;
    // The video's own progress drives the feeding: timers alone starve it where the browser slows them down (a tab in
    // the background gets one timer run per minute, less than the seconds buffered ahead).
    video.addEventListener('timeupdate', this.onProgress);
    video.addEventListener('waiting', this.onProgress);
  }

  private readonly onProgress = () => this.pump();

  /** True while more ads can be appended. */
  get usable(): boolean {
    return !this.broken && !this.closed;
  }

  /** True while an ad still has pieces to be appended. */
  get pending(): boolean {
    return this.queue.length > 0;
  }

  /**
   * Queues one whole ad (init + fragments) after the previous one. Resolves when its first piece is in — it can start
   * playing, the rest follows as the playhead advances — or with null when the buffer refused it. On a buffer that is
   * playing, that is only when the playhead gets close to the end of what is buffered.
   */
  append(mediaId: string, bytes: ArrayBuffer, seconds = 0): Promise<Segment | null> {
    if (!this.usable) {
      this.lastError ||= 'buffer closed';
      return Promise.resolve(null);
    }
    return new Promise((resolve) => {
      this.queue.push({ mediaId, pieces: splitFragments(bytes), next: 0, seconds, segment: null, quotaTries: 0, resolve });
      this.pump();
    });
  }

  /** Appends what fits ahead of the playhead, in order, and comes back later for the rest. */
  private pump(): void {
    if (this.pumping || this.broken || this.queue.length === 0) return;
    this.pumping = true;
    clearTimeout(this.timer);
    const run = async () => {
      try {
        while (this.queue.length > 0 && !this.broken) {
          if (!(await this.opened) || !this.sourceBuffer) return this.fail('buffer not created');
          if (!(await this.feed(this.queue[0]!, this.sourceBuffer))) break;
        }
      } finally {
        this.pumping = false;
        if (this.queue.length > 0 && !this.broken) this.timer = setTimeout(() => this.pump(), PUMP_MS);
      }
    };
    this.chain = this.chain.then(run, run);
  }

  /** Appends the job's next piece. False when it has to wait (enough buffered ahead, or no room yet). */
  private async feed(job: Job, sb: SourceBuffer): Promise<boolean> {
    const buffered = sb.buffered;
    const bufferedEnd = buffered.length ? buffered.end(buffered.length - 1) : 0;
    const t = this.video.currentTime;
    const first = job.next === 0;
    // A paused video (the hidden layer) will start at this ad, wherever its playhead was left.
    const from = this.video.paused ? Math.max(t, first ? this.timelineEnd : job.segment!.start) : t;
    if (bufferedEnd - from > this.ahead) return false;
    try {
      if (sb.updating) await once(sb, 'updateend');
      // What was already shown goes first, to make room. A removal also takes the frames after it up to the next
      // keyframe (ads have one every 2 s), so nothing still to be shown goes.
      if (buffered.length && buffered.start(0) < t - BEHIND_SECONDS - 2) {
        const removed = once(sb, 'updateend');
        sb.remove(0, t - BEHIND_SECONDS);
        await removed;
      }
      // In sequence mode this sets where the next coded frame group starts: right after the previous ad. The ad's
      // other pieces follow its first one by themselves.
      if (first) sb.timestampOffset = this.timelineEnd;
      sb.appendBuffer(job.pieces[job.next]!); // throws at once when there is no room; its events only come later
      if (!(await appended(sb))) throw new Error(`decode error code=${this.video.error?.code ?? '?'}`);
    } catch (err) {
      const e = err as Error;
      const reason = `${e?.name && e.name !== 'Error' ? `${e.name}: ` : ''}${e?.message ?? String(err)}`;
      if (e?.name !== 'QuotaExceededError') return this.fail(reason);
      // No room even for a piece: buffer less ahead from now on, and try again once the playhead has moved on —
      // unless nothing is left to play meanwhile (then waiting frees nothing).
      this.ahead = Math.max(MIN_AHEAD_SECONDS, this.ahead - 4);
      job.quotaTries += 1;
      if (bufferedEnd - t < 1 || this.video.paused || job.quotaTries > 60) return this.fail(reason);
      return false;
    }
    job.quotaTries = 0;
    job.next += 1;
    const [dataStart, end] = lastRange(sb, this.timelineEnd);
    if (first) {
      if (end <= this.timelineEnd) return this.fail('nothing buffered');
      // Files whose video starts a few frames after the audio leave a small hole before the ad: start on its data.
      const start = Math.max(this.timelineEnd, dataStart);
      job.segment = { mediaId: job.mediaId, start, end: Math.max(end, start + job.seconds), played: false, open: true };
      this.segments.push(job.segment);
      job.resolve(job.segment);
    }
    if (job.next >= job.pieces.length) {
      job.segment!.end = end;
      job.segment!.open = false;
      this.timelineEnd = end;
      this.queue.shift();
    }
    return true;
  }

  /** The buffer takes nothing more: ads waiting are refused, the one being fed ends where its data ends. */
  private fail(reason: string): false {
    this.lastError = reason;
    this.broken = true;
    clearTimeout(this.timer);
    for (const job of this.queue.splice(0)) {
      if (!job.segment) job.resolve(null);
      else {
        const sb = this.sourceBuffer;
        job.segment.end = sb ? lastRange(sb, job.segment.start)[1] : job.segment.start;
        job.segment.open = false;
        job.segment.cut = true;
      }
    }
    return false;
  }

  /** Milliseconds left of the ad under the playhead; 0 when none is playing (a fresh, paused or finished buffer). */
  remainingMs(): number {
    if (this.video.paused) return 0;
    const t = this.video.currentTime;
    // The latest match: in the last instants of an ad the playhead already counts as being in the one after it.
    for (let i = this.segments.length - 1; i >= 0; i--) {
      const s = this.segments[i]!;
      if (t >= s.start - 0.5 && t < s.end) return (s.end - t) * 1000;
    }
    return 0;
  }

  /** Playing `segment` now: anything appended before it is skipped (e.g. ads dropped by a manifest change). */
  skipBefore(segment: Segment): void {
    for (const s of this.segments) {
      if (s === segment) break;
      s.played = true;
    }
    const i = this.segments.indexOf(segment);
    if (i > 5) this.segments.splice(0, i - 5);
  }

  /** Stops chaining onto this buffer: ads not started are refused, the one on screen still gets its pieces. */
  disable(): void {
    this.closed = true;
    for (let i = this.queue.length - 1; i >= 0; i--) {
      const job = this.queue[i]!;
      if (job.segment) continue;
      this.queue.splice(i, 1);
      job.resolve(null);
    }
  }

  /**
   * Drops what lies before `time` (minus `keep` seconds), to spare the TV's memory. A removal also takes the frames
   * after it up to the next keyframe: `time` must be a keyframe (an ad's start) or well behind the playhead.
   */
  trimBefore(time: number, keep = 10): void {
    const sb = this.sourceBuffer;
    const until = time - keep;
    if (!sb || until <= 0) return;
    this.chain = this.chain.then(async () => {
      if (sb.updating) await once(sb, 'updateend');
      try {
        const done = once(sb, 'updateend');
        sb.remove(0, until);
        await done;
      } catch {
        // trimming is best effort
      }
    });
  }

  destroy(): void {
    this.video.removeEventListener('timeupdate', this.onProgress);
    this.video.removeEventListener('waiting', this.onProgress);
    URL.revokeObjectURL(this.url);
    this.fail(this.lastError || 'destroyed');
  }
}

function lastRange(sb: SourceBuffer, fallback: number): [number, number] {
  const b = sb.buffered;
  return b.length ? [b.start(b.length - 1), b.end(b.length - 1)] : [fallback, fallback];
}

/** Where playback can resume when the playhead sits in a small hole between buffered ranges (TVs stall there). */
export function holeEnd(video: HTMLVideoElement, maxHole = 1): number | null {
  const b = video.buffered;
  const t = video.currentTime;
  if (!b) return null;
  for (let i = 0; i < b.length; i++) {
    if (t >= b.start(i) && t < b.end(i) - 0.05) return null; // inside data: not a hole
    if (b.start(i) > t) return b.start(i) - t <= maxHole ? b.start(i) : null;
  }
  return null;
}
