import { ApiError, api } from './api';
import { mountControls } from './controls';
import { DomScreen } from './dom-screen';
import { codeError, codeFromHash, loginOpen, loginWithCode, renderLogin, slugFromPath } from './login';
import { createManifestClient } from './manifest';
import { runPlayer } from './player';
import { createPlayQueue, playEvent } from './queue';
import { isTvSession } from './session';
import './style.css';
import type { Manifest } from './types';
import { watchVersion } from './version';
import { createWatchdog } from './watchdog';
import { keepScreenOn } from './wake-lock';
import { createYoutubeProgram } from './youtube';

const root = document.getElementById('app')!;

async function start() {
  root.innerHTML = '';
  keepScreenOn();
  // Problems on this TV go to the panel (Conta da TV → Diagnóstico), in small batches.
  let issues: { kind: string; mediaId?: string; detail?: string; at: string }[] = [];
  const screen = new DomScreen(root, {
    onIssue: (issue) => {
      issues.push({ ...issue, at: new Date().toISOString() });
      issues = issues.slice(-50);
    },
  });
  const sendIssues = () => {
    if (!issues.length) return;
    const batch = issues;
    issues = [];
    void api('/api/player/events', { method: 'POST', body: { events: batch } }).catch(() => undefined);
  };
  const program = createYoutubeProgram({
    root,
    onIssue: (issue) => {
      issues.push({ ...issue, at: new Date().toISOString() });
      issues = issues.slice(-50);
    },
  });
  const seenVersion = watchVersion(() => location.reload());
  const fetchManifest = async () => {
    const m = await api<Manifest>('/api/player/manifest');
    seenVersion(m.version);
    return m;
  };
  const manifest = createManifestClient(fetchManifest, {
    onUnauthorized: () => location.reload(),
  });
  mountControls(root, {
    setMuted: (m) => {
      screen.setMuted(m);
      program.setMuted(m);
    },
    logout: async () => {
      await api('/api/player/logout', { method: 'POST' }).catch(() => undefined);
      location.reload();
    },
  });
  const plays = createPlayQueue({
    send: (batch, sentAt) =>
      api<{ accepted: string[]; rejected: string[] }>('/api/player/plays', { method: 'POST', body: { plays: batch, sentAt } }),
  });
  const flush = () => {
    void plays.flush();
    sendIssues();
  };
  setInterval(flush, 30_000);
  window.addEventListener('online', flush);
  flush(); // plays left over from before a restart

  const watchdog = createWatchdog({
    now: Date.now,
    hasAds: () => (manifest.current()?.items.length ?? 0) > 0,
    programOn: () => (manifest.current()?.youtube?.playlists.length ?? 0) > 0,
    reachable: () => fetch('/api/player/manifest', { credentials: 'same-origin', cache: 'no-store' }).then((r) => r.ok, () => false),
    reload: () => location.reload(),
  });
  setInterval(() => void watchdog.check(), 30_000);
  const showWaiting = screen.showWaiting.bind(screen);
  screen.showWaiting = (on) => {
    watchdog.waiting(on);
    showWaiting(on);
  };
  screen.showWaiting(true);

  await manifest.start();
  await runPlayer({
    screen,
    manifest: () => manifest.current(),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    running: () => true,
    program,
    // Only ads shown to the end count as insertions (spec §9).
    onPlayed: (item, result) => {
      if (result !== 'completed') return;
      watchdog.played();
      plays.add(playEvent(item));
      if (plays.size() >= 50) flush();
    },
  });
}

async function boot() {
  // Opened from the panel's link: sign in with the code and drop it from the address bar.
  const code = codeFromHash(location.hash);
  let refused: { code: string; error: string } | undefined;
  if (code) {
    history.replaceState(null, '', location.pathname + location.search);
    if (!(await isTvSession())) await loginWithCode(code).catch((err) => (refused = { code, error: codeError(err) }));
  }
  // Direct address /player/<slug>: no code to type when the partner turned direct access on.
  const slug = slugFromPath(location.pathname);
  if (!(await isTvSession())) {
    await loginOpen(slug).catch((err) => {
      // Bare /player/ without direct access: just show the code form.
      if (!slug && err instanceof ApiError && err.status === 403) return;
      refused ??= {
        code: '',
        error: err instanceof ApiError && err.status === 403
          ? 'O acesso direto está desligado. Ligue em Conta da TV no painel ou digite o código.'
          : codeError(err),
      };
    });
  }
  if (!(await isTvSession())) await renderLogin(root, refused);
  await start();
}

void boot();
