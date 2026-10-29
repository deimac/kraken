import { afterEach, describe, expect, it, vi } from 'vitest';
import { createYoutubeProgram, type YtNamespace, type YtPlayer } from '../src/youtube';

type Events = ConstructorParameters<YtNamespace['Player']>[1]['events'];

/** A stand-in for YouTube's player: the test drives its events; `lists` holds each playlist's videos. */
class FakeYt {
  players: FakePlayer[] = [];
  lists: Record<string, string[]> = {};
  ns: YtNamespace;
  constructor() {
    const register = (p: FakePlayer) => this.players.push(p);
    const lists = () => this.lists;
    this.ns = {
      Player: class {
        constructor(_el: HTMLElement, opts: { playerVars: Record<string, number | string>; events: Events }) {
          const p = new FakePlayer(lists, opts.events, opts.playerVars);
          register(p);
          queueMicrotask(() => opts.events.onReady({ target: p }));
          return p;
        }
      } as unknown as YtNamespace['Player'],
    };
  }
  get player() {
    return this.players.at(-1)!;
  }
}

class FakePlayer implements YtPlayer {
  list = '';
  index = 0;
  muted = false;
  destroyed = false;
  log: string[] = [];
  constructor(private lists: () => Record<string, string[]>, private events: Events, readonly vars: Record<string, number | string>) {}
  loadPlaylist(o: { list: string; index?: number }) {
    this.list = o.list;
    this.index = o.index ?? 0;
    this.log.push(`load ${o.list} #${this.index}`);
  }
  playVideoAt(i: number) {
    this.index = i;
    this.log.push(`at #${i}`);
  }
  getPlaylist() {
    return this.lists()[this.list] ?? null;
  }
  getPlaylistIndex() {
    return this.index;
  }
  mute() {
    this.muted = true;
  }
  unMute() {
    this.muted = false;
  }
  destroy() {
    this.destroyed = true;
  }
  /**
   * The video now loaded starts, then ends. As the real player does, inside a playlist it moves to the next video by
   * itself with no ENDED event (only an "unstarted" state with the new index); ENDED comes only after the last video.
   */
  playToEnd() {
    this.events.onStateChange({ data: 1, target: this });
    if (this.index + 1 < (this.getPlaylist()?.length ?? 0)) {
      this.index += 1;
      this.events.onStateChange({ data: -1, target: this });
    } else {
      this.events.onStateChange({ data: 0, target: this });
    }
  }
  fail(code: number) {
    this.events.onError({ data: code, target: this });
  }
}

const tick = () => new Promise((r) => setTimeout(r, 0));
const config = (playlists: string[], every = 2) => ({ playlists, breakEveryVideos: every, breakMaxItems: 1 });

afterEach(() => {
  document.body.innerHTML = '';
  vi.useRealTimers();
});

describe('YouTube program', () => {
  it('plays the given number of videos muted, then leaves the screen', async () => {
    const yt = new FakeYt();
    yt.lists.A = ['a1', 'a2', 'a3'];
    const program = createYoutubeProgram({ root: document.body, loadApi: async () => yt.ns });
    const block = program.play(config(['A']), 2);
    await tick();
    expect(document.querySelector('.youtube')).not.toBeNull();
    expect(yt.player.muted).toBe(true);
    expect(yt.player.vars).toMatchObject({ autoplay: 1, mute: 1, controls: 0, rel: 0 });
    yt.player.playToEnd();
    yt.player.playToEnd();
    expect(await block).toBe(2);
    expect(yt.player.destroyed).toBe(true);
    expect(document.querySelector('.youtube')).toBeNull();
  });

  it('resumes after the break with the next video, moves to the next playlist at the end and loops', async () => {
    const yt = new FakeYt();
    yt.lists.A = ['a1', 'a2', 'a3'];
    yt.lists.B = ['b1'];
    const program = createYoutubeProgram({ root: document.body, loadApi: async () => yt.ns });

    let block = program.play(config(['A', 'B']), 2);
    await tick();
    yt.player.playToEnd();
    yt.player.playToEnd();
    await block;

    block = program.play(config(['A', 'B']), 3);
    await tick();
    expect(yt.player.log).toEqual(['load A #2']);
    yt.player.playToEnd(); // a3, last of A: B comes next
    expect(yt.player.log).toEqual(['load A #2', 'load B #0']);
    yt.player.playToEnd(); // b1, last of B: back to A
    expect(yt.player.log.at(-1)).toBe('load A #0');
    yt.player.playToEnd();
    expect(await block).toBe(3);
  });

  it('skips a video its owner does not allow outside YouTube and reports it', async () => {
    const yt = new FakeYt();
    yt.lists.A = ['a1', 'a2'];
    const issues: { kind: string }[] = [];
    const program = createYoutubeProgram({ root: document.body, loadApi: async () => yt.ns, onIssue: (i) => issues.push(i) });
    const block = program.play(config(['A']), 1);
    await tick();
    yt.player.fail(150);
    expect(yt.player.log.at(-1)).toBe('at #1');
    yt.player.playToEnd();
    expect(await block).toBe(1);
    expect(issues).toEqual([{ kind: 'youtube_error', detail: '150 A #0' }]);
  });

  it('skips a playlist that never starts and gives up when none does', async () => {
    vi.useFakeTimers();
    const yt = new FakeYt();
    const issues: { kind: string }[] = [];
    const program = createYoutubeProgram({ root: document.body, loadApi: async () => yt.ns, onIssue: (i) => issues.push(i), startTimeoutMs: 1000 });
    const block = program.play(config(['A', 'B']), 2);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(1000);
    expect(yt.player.log).toEqual(['load A #0', 'load B #0']);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await block).toBe(0);
    expect(issues.map((i) => i.kind)).toEqual(['youtube_stalled', 'youtube_stalled']);
    expect(document.querySelector('.youtube')).toBeNull();
  });

  it('gives up when the player never gets ready', async () => {
    vi.useFakeTimers();
    const yt = new FakeYt();
    yt.ns.Player = class { destroy() {} } as unknown as YtNamespace['Player'];
    const issues: { kind: string; detail?: string }[] = [];
    const program = createYoutubeProgram({ root: document.body, loadApi: async () => yt.ns, onIssue: (i) => issues.push(i), startTimeoutMs: 1000 });
    const block = program.play(config(['A']), 2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await block).toBe(0);
    expect(issues[0]).toMatchObject({ kind: 'youtube_stalled' });
    expect(document.querySelector('.youtube')).toBeNull();
  });

  it('returns 0 without touching the screen when YouTube cannot load', async () => {
    const issues: { kind: string }[] = [];
    const program = createYoutubeProgram({ root: document.body, loadApi: async () => { throw new Error('offline'); }, onIssue: (i) => issues.push(i) });
    expect(await program.play(config(['A']), 2)).toBe(0);
    expect(issues).toEqual([{ kind: 'youtube_api', detail: 'offline' }]);
    expect(document.querySelector('.youtube')).toBeNull();
  });

  it('follows the TV sound button', async () => {
    const yt = new FakeYt();
    yt.lists.A = ['a1'];
    const program = createYoutubeProgram({ root: document.body, loadApi: async () => yt.ns });
    void program.play(config(['A']), 5);
    await tick();
    program.setMuted(false);
    expect(yt.player.muted).toBe(false);
  });
});
