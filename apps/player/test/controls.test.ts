import { afterEach, describe, expect, it, vi } from 'vitest';
import { mountControls } from '../src/controls';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  document.body.innerHTML = '';
});

describe('controls', () => {
  it('appear on a remote key press, toggle sound and hide again', async () => {
    vi.useFakeTimers();
    const setMuted = vi.fn();
    const root = document.body.appendChild(document.createElement('div'));
    mountControls(root, { setMuted, logout: vi.fn() });
    const bar = root.querySelector('.overlay') as HTMLElement;
    expect(bar.classList.contains('hidden')).toBe(true);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(bar.classList.contains('hidden')).toBe(false);
    const sound = Array.from(bar.querySelectorAll('button')).find((b) => b.textContent === 'Ativar som')!;
    sound.click();
    expect(setMuted).toHaveBeenCalledWith(false);
    expect(sound.textContent).toBe('Desativar som');
    vi.advanceTimersByTime(8000);
    expect(bar.classList.contains('hidden')).toBe(true);
  });

  it('requests a screen wake lock on first interaction when supported', async () => {
    const request = vi.fn(async () => ({ addEventListener: vi.fn() }));
    vi.stubGlobal('navigator', { ...navigator, wakeLock: { request } });
    const root = document.body.appendChild(document.createElement('div'));
    mountControls(root, { setMuted: vi.fn(), logout: vi.fn() });
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp' }));
    await vi.waitFor(() => expect(request).toHaveBeenCalledWith('screen'));
  });

  it('logs out', async () => {
    const logout = vi.fn(async () => undefined);
    const root = document.body.appendChild(document.createElement('div'));
    mountControls(root, { setMuted: vi.fn(), logout });
    Array.from(root.querySelectorAll('button')).find((b) => b.textContent === 'Sair')!.click();
    expect(logout).toHaveBeenCalled();
  });

  it('hides the mouse pointer once it stops moving, also without the Fullscreen API', () => {
    vi.useFakeTimers();
    const root = document.body.appendChild(document.createElement('div'));
    mountControls(root, { setMuted: vi.fn(), logout: vi.fn() });
    const html = document.documentElement;
    try {
      expect(document.fullscreenElement ?? null).toBeNull();
      vi.advanceTimersByTime(3000);
      expect(html.classList.contains('cursor-idle')).toBe(true);
      expect(root.querySelector('.cursor-shield')).not.toBeNull();
      document.dispatchEvent(new MouseEvent('mousemove'));
      expect(html.classList.contains('cursor-idle')).toBe(false);
      vi.advanceTimersByTime(2999);
      expect(html.classList.contains('cursor-idle')).toBe(false);
      vi.advanceTimersByTime(1);
      expect(html.classList.contains('cursor-idle')).toBe(true);
    } finally {
      html.classList.remove('cursor-idle');
    }
  });

  it('keeps the pointer hidden when the browser reports a move without moving it (content changed under it)', () => {
    vi.useFakeTimers();
    const root = document.body.appendChild(document.createElement('div'));
    mountControls(root, { setMuted: vi.fn(), logout: vi.fn() });
    const html = document.documentElement;
    const move = (x: number, y: number) => document.dispatchEvent(new MouseEvent('mousemove', { screenX: x, screenY: y }));
    try {
      move(100, 200);
      vi.advanceTimersByTime(3000);
      expect(html.classList.contains('cursor-idle')).toBe(true);
      move(100, 200);
      expect(html.classList.contains('cursor-idle')).toBe(true);
      move(101, 200);
      expect(html.classList.contains('cursor-idle')).toBe(false);
    } finally {
      html.classList.remove('cursor-idle');
    }
  });
});
