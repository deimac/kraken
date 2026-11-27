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
    /** Pause between attempts to append an ad that does not fit yet. */
    private readonly retryMs = 1000,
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
        sb.appendBuffer(bytes); // throws at once when it does not fit; its events only come later
        const done = Promise.race([once(sb, 'updateend').then(() => true), once(sb, 'error').then(() => false)]);
        if (!(await done)) throw new Error(`decode error code=${this.video.error?.code ?? '?'}`);
      };
      try {
        await appendOnce();
      } catch (first) {
        // TVs give video little memory (Samsung: about one ad's worth): the next ad only fits once most of the one
        // playing has gone by. Keep trying while it plays, dropping what was already shown, instead of giving up.
        let last = first;
        const began = Date.now();
        const deadline = began + this.remainingMs() + 5000;
        let fits = false;
        while (!fits && (last as Error)?.name === 'QuotaExceededError') {
          await this.dropPlayed(sb);
          try {
            await appendOnce();
            fits = true;
          } catch (again) {
            last = again;
            if (this.remainingMs() <= 1000 || Date.now() >= deadline) break;
            await new Promise((r) => setTimeout(r, this.retryMs));
          }
        }
        if (!fits) {
          const e = last as Error;
          const waited = Math.round((Date.now() - began) / 1000);
          this.lastError = `${e?.name && e.name !== 'Error' ? `${e.name}: ` : ''}${e?.message ?? String(last)}${waited ? ` (tried for ${waited}s)` : ''}`;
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

  /** Milliseconds left of the ad under the playhead; 0 when none is playing (a fresh or finished buffer). */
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

  /**
   * Removes what was already shown, up to 4 s behind the playhead: a removal also takes the frames after it up to
   * the next keyframe (ads have one every 2 s), so nothing still to be shown goes. False when there is nothing to remove.
   */
  private async dropPlayed(sb: SourceBuffer): Promise<boolean> {
    const until = this.video.currentTime - 4;
    const from = sb.buffered.length ? sb.buffered.start(0) : until;
    if (until - from <= 0.1) return false;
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
