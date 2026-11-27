/** Where an appended ad sits on the shared timeline of the MediaSource. */
export interface Segment {
  mediaId: string;
  start: number;
  end: number;
  played: boolean;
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

/**
 * One <video> fed by a MediaSource: ads are appended back to back ("sequence" mode), so a TV with a single video
 * decoder plays them one after another without reloading — no black frame between them. Requires every ad to
 * share codec, resolution and frame rate (the server's TV-optimized copies do).
 */
export class MseSession {
  readonly segments: Segment[] = [];
  private readonly mediaSource: MediaSource;
  private sourceBuffer: SourceBuffer | null = null;
  private readonly url: string;
  private chain: Promise<unknown> = Promise.resolve();
  private readonly opened: Promise<boolean>;
  private broken = false;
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
  }

  get usable(): boolean {
    return !this.broken;
  }

  /** Appends one whole ad (init + fragments) after the previous one; null when the buffer refused it. */
  append(mediaId: string, bytes: ArrayBuffer): Promise<Segment | null> {
    const run = async (): Promise<Segment | null> => {
      if (!(await this.opened) || !this.sourceBuffer) {
        this.lastError = 'buffer not created';
        return null;
      }
      const sb = this.sourceBuffer;
      const start = this.segments.at(-1)?.end ?? 0;
      const appendOnce = async () => {
        if (sb.updating) await once(sb, 'updateend');
        // In sequence mode this sets where the next coded frame group starts: right after the previous ad.
        sb.timestampOffset = start;
        const done = Promise.race([once(sb, 'updateend').then(() => true), once(sb, 'error').then(() => false)]);
        sb.appendBuffer(bytes);
        if (!(await done)) throw new Error(`decode error code=${this.video.error?.code ?? '?'}`);
      };
      try {
        await appendOnce();
      } catch (err) {
        // The TV's video memory is full: drop the ads already played and try once more before giving up.
        const freed = (err as Error)?.name === 'QuotaExceededError' && (await this.dropPlayed(sb));
        try {
          if (!freed) throw err;
          await appendOnce();
        } catch (last) {
          const e = last as Error;
          this.lastError = `${e?.name && e.name !== 'Error' ? `${e.name}: ` : ''}${e?.message ?? String(last)}${freed ? ' (after freeing played ads)' : ''}`;
          this.broken = true;
          return null;
        }
      }
      const [dataStart, end] = lastRange(sb, start);
      if (end <= start) {
        this.lastError = 'nothing buffered';
        this.broken = true;
        return null;
      }
      // Files whose video starts a few frames after the audio leave a small hole before the ad: start on its data.
      const segment: Segment = { mediaId, start: Math.max(start, dataStart), end, played: false };
      this.segments.push(segment);
      return segment;
    };
    const result = this.chain.then(run, run);
    this.chain = result;
    return result;
  }

  /**
   * Removes everything before the ad under the playhead (an ad's start is a keyframe, so nothing it needs goes).
   * False when there is nothing to remove.
   */
  private async dropPlayed(sb: SourceBuffer): Promise<boolean> {
    const t = this.video.currentTime;
    const current = this.segments.find((s) => t >= s.start - 0.5 && t < s.end);
    const until = current ? current.start : 0;
    if (until <= 0.1) return false;
    try {
      if (sb.updating) await once(sb, 'updateend');
      const done = once(sb, 'updateend');
      sb.remove(0, until);
      await done;
      return true;
    } catch {
      return false;
    }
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

  /** Stops chaining onto this buffer (it stays on screen until its ad ends). */
  disable(): void {
    this.broken = true;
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
    URL.revokeObjectURL(this.url);
    this.broken = true;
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
