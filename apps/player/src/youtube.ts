import type { YoutubeConfig } from './types';

/** The parts of the official IFrame Player API we use (https://developers.google.com/youtube/iframe_api_reference). */
export interface YtPlayer {
  loadPlaylist(opts: { list: string; listType: 'playlist'; index?: number }): void;
  playVideoAt(index: number): void;
  getPlaylist(): string[] | null;
  getPlaylistIndex(): number;
  mute(): void;
  unMute(): void;
  destroy(): void;
}
export interface YtNamespace {
  Player: new (
    el: HTMLElement,
    opts: {
      width: string;
      height: string;
      playerVars: Record<string, number | string>;
      events: {
        onReady(e: { target: YtPlayer }): void;
        onStateChange(e: { data: number; target: YtPlayer }): void;
        onError(e: { data: number; target: YtPlayer }): void;
      };
    },
  ) => YtPlayer;
}

const ENDED = 0;
const PLAYING = 1;
const BUFFERING = 3;

/** Plays the partner's YouTube playlists between ad breaks. */
export interface Program {
  /** Plays videos until `count` have ended, then leaves the screen. Resolves with how many ended (0: nothing plays). */
  play(config: YoutubeConfig, count: number): Promise<number>;
  setMuted(muted: boolean): void;
}

interface Deps {
  root: HTMLElement;
  loadApi?: () => Promise<YtNamespace>;
  onIssue?: (issue: { kind: string; detail?: string }) => void;
  /** A video or playlist that does not start in this long is skipped (autoplay refused, private list, stalled network). */
  startTimeoutMs?: number;
  muted?: boolean;
}

/**
 * The official YouTube player, full screen and only while YouTube is on: it is destroyed for every ad break, so an ad
 * never covers it, its sound never plays under an ad and the TV's single video decoder is free for the ads.
 *
 * Playlists play in order and loop; where a break interrupted, the next block resumes with the following video. A
 * video that cannot play here (removed, embedding blocked by its owner) is skipped, and so is a playlist that does not
 * start (private, deleted, empty).
 */
export function createYoutubeProgram(deps: Deps): Program {
  const loadApi = deps.loadApi ?? loadIframeApi;
  const report = deps.onIssue ?? (() => undefined);
  const startTimeoutMs = deps.startTimeoutMs ?? 20_000;
  let muted = deps.muted ?? true;
  let current: YtPlayer | null = null;
  // Where the next block starts: the playlist by id (the list may change between manifests) and the video in it.
  let cursor = { list: '', index: 0 };

  return {
    setMuted(m) {
      muted = m;
      if (current) applyMute(current);
    },
    async play(config, count) {
      const lists = config.playlists;
      if (!lists.length || count < 1) return 0;
      let YT: YtNamespace;
      try {
        YT = await loadApi();
      } catch (err) {
        report({ kind: 'youtube_api', detail: (err as Error).message });
        return 0;
      }
      let listAt = Math.max(0, lists.indexOf(cursor.list));
      let index = lists[listAt] === cursor.list ? cursor.index : 0;

      return new Promise<number>((resolve) => {
        const box = document.createElement('div');
        box.className = 'youtube';
        const mount = document.createElement('div');
        box.appendChild(mount);
        deps.root.appendChild(box);

        let ended = 0;
        let listsWithoutPlay = 0; // playlists in a row that did not play a single video: all of them means give up
        let playedInList = false;
        let started = false; // the video at `index` has played
        let timer: ReturnType<typeof setTimeout> | undefined;
        let done = false;

        const finish = () => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          cursor = { list: lists[listAt]!, index };
          try {
            player.destroy();
          } catch {
            // already gone
          }
          current = null;
          box.remove();
          resolve(ended);
        };
        const watch = (what: string) => {
          clearTimeout(timer);
          timer = setTimeout(() => {
            report({ kind: 'youtube_stalled', detail: `${what} ${lists[listAt]} #${index}` });
            if (what === 'ready') finish(); // the player never came up: leave the screen to the ads
            else if (what === 'list') nextList();
            else skip();
          }, startTimeoutMs);
        };
        const loadList = () => {
          playedInList = false;
          started = false;
          watch('list');
          player.loadPlaylist({ list: lists[listAt]!, listType: 'playlist', index });
        };
        const nextList = () => {
          if (!playedInList && ++listsWithoutPlay >= lists.length) return finish();
          listAt = (listAt + 1) % lists.length;
          index = 0;
          loadList();
        };
        // The video after the current one, or the next playlist after the last video.
        const skip = () => {
          started = false;
          const size = player.getPlaylist()?.length ?? 0;
          index += 1;
          if (index >= size) return nextList();
          watch('video');
          player.playVideoAt(index);
        };

        /** Counts the video that ended; `next` is where the playlist goes. True when the block is over. */
        const videoEnded = (next: number): boolean => {
          started = false;
          ended += 1;
          index = next;
          // We choose what comes after a playlist, so YouTube's suggestions never show.
          const last = index >= (player.getPlaylist()?.length ?? 0);
          if (ended >= count) {
            if (last) {
              listAt = (listAt + 1) % lists.length;
              index = 0;
            }
            finish();
            return true;
          }
          if (last) {
            nextList();
            return true;
          }
          watch('video'); // the playlist moves on by itself; make sure it does
          return false;
        };

        const player: YtPlayer = new YT.Player(mount, {
          width: '100%',
          height: '100%',
          // No controls or keyboard (nobody is watching with a remote), no annotations; mute lets autoplay start.
          playerVars: { autoplay: 1, mute: 1, controls: 0, disablekb: 1, fs: 0, iv_load_policy: 3, playsinline: 1, rel: 0 },
          events: {
            onReady: (e) => {
              if (done) return;
              current = e.target;
              applyMute(e.target);
              loadList();
            },
            onStateChange: (e) => {
              if (done) return;
              const at = e.target.getPlaylistIndex();
              // Inside a playlist YouTube moves to the next video by itself with no ENDED event, only a new index
              // (seen on Chrome, 2026-10): a new index after a video played means that video ended.
              if (started && at >= 0 && at !== index && videoEnded(at)) return;
              if (e.data === PLAYING) {
                clearTimeout(timer);
                playedInList = true;
                listsWithoutPlay = 0;
                started = true;
                index = at;
              } else if (e.data === BUFFERING) {
                watch('video');
              } else if (e.data === ENDED && started) {
                videoEnded(index + 1); // the last video of the playlist
              }
            },
            onError: (e) => {
              if (done) return;
              // 100: removed or private; 101/150: its owner does not allow it outside YouTube; 2/5: cannot play here.
              report({ kind: 'youtube_error', detail: `${e.data} ${lists[listAt]} #${index}` });
              skip();
            },
          },
        });
        watch('ready');
      });
    },
  };

  function applyMute(p: YtPlayer) {
    if (muted) p.mute();
    else p.unMute();
  }
}

let apiPromise: Promise<YtNamespace> | null = null;

/** Loads YouTube's script once; a failure (no network) lets the next block try again. */
function loadIframeApi(): Promise<YtNamespace> {
  const w = window as unknown as { YT?: YtNamespace & { loaded?: number }; onYouTubeIframeAPIReady?: () => void };
  if (w.YT?.loaded) return Promise.resolve(w.YT);
  apiPromise ??= new Promise<YtNamespace>((resolve, reject) => {
    const script = document.createElement('script');
    const fail = (why: string) => {
      apiPromise = null;
      script.remove();
      reject(new Error(why));
    };
    const timer = setTimeout(() => fail('timeout'), 30_000);
    w.onYouTubeIframeAPIReady = () => {
      clearTimeout(timer);
      resolve(w.YT!);
    };
    script.src = 'https://www.youtube.com/iframe_api';
    script.onerror = () => {
      clearTimeout(timer);
      fail('script_error');
    };
    document.head.appendChild(script);
  });
  return apiPromise;
}
