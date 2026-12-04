import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DomScreen } from '../src/dom-screen';
import type { CardData, Item } from '../src/types';

const image = (id: string): Item => ({
  campaignId: id, kind: 'commercial', name: id, frequencyLevel: 'low',
  media: { id, url: `/api/media/${id}`, mediaType: 'image', mime: 'image/png', sha256: 's', sizeBytes: 1, durationMs: null, displaySeconds: 2 },
});

beforeEach(() => {
  vi.useFakeTimers();
  Object.defineProperty(HTMLImageElement.prototype, 'decode', { configurable: true, value: () => Promise.resolve() });
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

describe('DomScreen', () => {
  it('uses exactly two reusable layers and alternates them', async () => {
    const root = document.body.appendChild(document.createElement('div'));
    const screen = new DomScreen(root);
    screen.setTransition('fade', 0);
    expect(root.querySelectorAll('video')).toHaveLength(2);
    expect(root.querySelectorAll('.layer img')).toHaveLength(2);

    expect(await screen.preload(image('a'))).toBe(true);
    const first = screen.present(image('a'));
    const layers = root.querySelectorAll('.layer');
    const onBefore = Array.from(layers).findIndex((l) => l.classList.contains('on'));
    expect(onBefore).toBeGreaterThanOrEqual(0);
    await vi.advanceTimersByTimeAsync(2000);
    expect(await first).toBe('completed');

    expect(await screen.preload(image('b'))).toBe(true);
    void screen.present(image('b'));
    await Promise.resolve();
    const onAfter = Array.from(layers).findIndex((l) => l.classList.contains('on'));
    expect(onAfter).not.toBe(onBefore);
    expect(root.querySelectorAll('video')).toHaveLength(2);
  });

  it('applies the transition type and duration to the stage', () => {
    const root = document.body.appendChild(document.createElement('div'));
    const screen = new DomScreen(root);
    screen.setTransition('slide', 1000);
    const stage = root.querySelector('.stage') as HTMLElement;
    expect(stage.classList.contains('slide')).toBe(true);
    expect(stage.style.getPropertyValue('--t')).toBe('1000ms');
    screen.setTransition('cut', 1000);
    expect(stage.classList.contains('cut')).toBe(true);
    expect(stage.classList.contains('slide')).toBe(false);
  });

  it('fails a preload that never becomes ready', async () => {
    Object.defineProperty(HTMLImageElement.prototype, 'decode', { configurable: true, value: () => new Promise(() => {}) });
    const root = document.body.appendChild(document.createElement('div'));
    const screen = new DomScreen(root, { loadTimeoutMs: 1000 });
    const ready = screen.preload(image('slow'));
    await vi.advanceTimersByTimeAsync(1000);
    expect(await ready).toBe(false);
  });

  it('mutes and unmutes both videos', () => {
    const root = document.body.appendChild(document.createElement('div'));
    const screen = new DomScreen(root);
    screen.setMuted(false);
    expect(Array.from(root.querySelectorAll('video')).every((v) => !v.muted)).toBe(true);
  });
});

const video = (id: string): Item => ({
  campaignId: id, kind: 'commercial', name: id, frequencyLevel: 'low',
  media: { id, url: `/api/media/${id}`, mediaType: 'video', mime: 'video/mp4', sha256: 's', sizeBytes: 1, durationMs: 5000, displaySeconds: null },
});

describe('DomScreen with video', () => {
  it('never reuses the visible layer while a video is starting', async () => {
    let startPlay!: () => void;
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => new Promise<void>((r) => { startPlay = r; }));
    const root = document.body.appendChild(document.createElement('div'));
    const screen = new DomScreen(root, { loadTimeoutMs: 50 });
    screen.setTransition('fade', 600);
    expect(await screen.preload(image('a'))).toBe(true);
    void screen.present(image('a'));
    const shown = root.querySelectorAll('.layer')[0]!.querySelector('img')!;
    await vi.advanceTimersByTimeAsync(2000);

    void screen.present(video('v'));
    void screen.preload(image('next'));
    await vi.advanceTimersByTimeAsync(10);
    expect(shown.getAttribute('src')).toBe('/api/media/a'); // still on screen, untouched
    startPlay();
    await vi.advanceTimersByTimeAsync(700);
    expect(shown.getAttribute('src')).toBe('/api/media/next'); // reused only after the transition
  });

  it('plays the ad on screen again when the page comes back from hidden', async () => {
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    const root = document.body.appendChild(document.createElement('div'));
    const screen = new DomScreen(root);
    screen.setTransition('fade', 0);
    void screen.present(video('v'));
    await vi.advanceTimersByTimeAsync(100);
    expect(play).toHaveBeenCalledTimes(1);
    root.querySelectorAll('video').forEach((v) => v.setAttribute('src', '/api/media/v'));
    // jsdom videos are always paused and never ended: as a video the browser paused while the window was covered.
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(play).toHaveBeenCalledTimes(2);
  });

  it('keeps the current ad on screen when a video refuses to play', async () => {
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.reject(new Error('NotAllowedError')));
    const root = document.body.appendChild(document.createElement('div'));
    const screen = new DomScreen(root);
    screen.setTransition('fade', 0);
    await screen.preload(image('a'));
    void screen.present(image('a'));
    const layers = root.querySelectorAll('.layer');
    expect(await screen.present(video('v'))).toBe('failed');
    expect(layers[0]!.classList.contains('on')).toBe(true);
    expect(await screen.preload(image('b'))).toBe(true);
    expect(layers[0]!.querySelector('img')!.getAttribute('src')).toBe('/api/media/a');
  });

  it('tries play() again when the browser interrupted it, and reports the full message when it keeps failing', async () => {
    const abort = () => Promise.reject(new DOMException('The play() request was interrupted by a call to pause().', 'AbortError'));
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementationOnce(abort).mockResolvedValue(undefined);
    const issues: { kind: string; detail?: string }[] = [];
    const root = document.body.appendChild(document.createElement('div'));
    const screen = new DomScreen(root, { onIssue: (i) => issues.push(i) });
    screen.setTransition('fade', 0);
    const first = screen.present(video('v'));
    await vi.advanceTimersByTimeAsync(400);
    expect(play).toHaveBeenCalledTimes(2);
    expect(issues).toEqual([]);
    root.querySelectorAll('video').forEach((v) => v.dispatchEvent(new Event('ended')));
    expect(await first).toBe('completed');

    play.mockImplementation(abort);
    const second = screen.present(video('w'));
    await vi.advanceTimersByTimeAsync(1000);
    expect(await second).toBe('failed');
    expect(issues).toEqual([
      { kind: 'play_rejected', mediaId: 'w', detail: 'AbortError: The play() request was interrupted by a call to pause().' },
    ]);
  });

  it('accepts canplay and a ready-enough video at timeout', async () => {
    const root = document.body.appendChild(document.createElement('div'));
    const screen = new DomScreen(root, { loadTimeoutMs: 1000 });
    const ready = screen.preload(video('v1'));
    await vi.advanceTimersByTimeAsync(0);
    root.querySelectorAll('video')[0]!.dispatchEvent(new Event('canplay'));
    expect(await ready).toBe(true);

    const screen2 = new DomScreen(document.body.appendChild(document.createElement('div')), { loadTimeoutMs: 1000 });
    vi.spyOn(HTMLMediaElement.prototype, 'readyState', 'get').mockReturnValue(3);
    const late = screen2.preload(video('v2'));
    await vi.advanceTimersByTimeAsync(1000);
    expect(await late).toBe(true);
  });

  it('falls back to load events when img.decode is missing', async () => {
    Object.defineProperty(HTMLImageElement.prototype, 'decode', { configurable: true, value: undefined });
    const root = document.body.appendChild(document.createElement('div'));
    const screen = new DomScreen(root);
    const ready = screen.preload(image('old-tv'));
    await vi.advanceTimersByTimeAsync(0);
    let settled = false;
    void ready.then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    root.querySelectorAll('.layer img')[0]!.dispatchEvent(new Event('load'));
    expect(await ready).toBe(true);
  });

  it('reports why a video could not load', async () => {
    const root = document.body.appendChild(document.createElement('div'));
    const issues: { kind: string; mediaId?: string }[] = [];
    const screen = new DomScreen(root, { loadTimeoutMs: 1000, onIssue: (e) => issues.push(e) });
    const video: Item = { ...image('v1'), media: { ...image('v1').media, mediaType: 'video', mime: 'video/mp4', durationMs: 15000, displaySeconds: null } };
    const ready = screen.preload(video);
    await vi.advanceTimersByTimeAsync(1100);
    expect(await ready).toBe(false);
    expect(issues).toEqual([expect.objectContaining({ kind: 'load_timeout', mediaId: 'v1' })]);
  });

  it('freezing the ended video frees its decoder and shows the last frame when the browser can capture it', () => {
    const root = document.body.appendChild(document.createElement('div'));
    const screen = new DomScreen(root);
    const frame = { drawImage: vi.fn() };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(frame as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,AAAA');
    const layer = root.querySelectorAll('.layer')[1]!; // active layer before the first present()
    const video = layer.querySelector('video')!;
    Object.defineProperty(video, 'videoWidth', { value: 1920 });
    Object.defineProperty(video, 'videoHeight', { value: 1080 });
    video.setAttribute('src', '/api/media/v1');
    video.classList.add('show');
    screen.freezeVideo();
    expect(frame.drawImage).toHaveBeenCalledWith(video, 0, 0);
    expect(layer.querySelector('img')!.getAttribute('src')).toBe('data:image/jpeg;base64,AAAA');
    expect(layer.querySelector('img')!.classList.contains('show')).toBe(true);
    expect(video.getAttribute('src')).toBeNull();
  });

  it('downloads the next video ahead and plays it from memory', async () => {
    const root = document.body.appendChild(document.createElement('div'));
    const screen = new DomScreen(root, { loadTimeoutMs: 1000 });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new Blob(['mp4']), { status: 200 })));
    const createObjectURL = vi.fn(() => 'blob:next-video');
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() }));
    const video: Item = { ...image('v2'), media: { ...image('v2').media, mediaType: 'video', mime: 'video/mp4', durationMs: 15000, displaySeconds: null } };
    screen.prefetch(video);
    await vi.advanceTimersByTimeAsync(0);
    const ready = screen.preload(video);
    await vi.advanceTimersByTimeAsync(1100);
    await ready;
    const target = [...root.querySelectorAll('video')].find((v) => v.getAttribute('src'));
    expect(target!.getAttribute('src')).toBe('blob:next-video');
    expect(fetch).toHaveBeenCalledWith('/api/media/v2', expect.objectContaining({ credentials: 'same-origin' }));
    vi.unstubAllGlobals();
  });

  describe('cards', () => {
    const cardData = (over: Partial<CardData> = {}): CardData => ({
      template: 'offer', hasImage: false, title: 'Cancun 7 noites', subtitle: 'Tudo incluso', lines: ['Saída de GRU', 'Aéreo + hotel'],
      price: { label: 'a partir de', value: 'R$ 4.990', installments: 'em 10x sem juros' }, badge: 'Oferta', qrUrl: 'https://example.com/o/1',
      footer: 'Valores sujeitos a alteração', ...over,
    });
    const cardItem = (card: CardData, id = 'c1'): Item => ({
      campaignId: 'net', kind: 'network', name: 'Rede', frequencyLevel: 'medium', block: 'b1',
      media: { id, url: `/api/media/${id}`, mediaType: 'card', mime: 'text/html', sha256: 's', sizeBytes: 1, durationMs: null, displaySeconds: 3, card },
    });
    const setup = () => {
      const root = document.body.appendChild(document.createElement('div'));
      const screen = new DomScreen(root, { loadTimeoutMs: 1000 });
      screen.setTransition('fade', 0);
      return { root, screen };
    };
    const shown = (root: HTMLElement) => root.querySelector('.layer.on .card') as HTMLElement;

    it('renders an offer card with texts, price and QR, and shows it for displaySeconds', async () => {
      const { root, screen } = setup();
      const item = cardItem(cardData());
      expect(await screen.preload(item)).toBe(true);
      const playing = screen.present(item);
      await vi.advanceTimersByTimeAsync(0);
      const card = shown(root);
      expect(card.classList.contains('show')).toBe(true);
      expect(card.classList.contains('card-offer')).toBe(true);
      for (const t of ['Cancun 7 noites', 'Tudo incluso', 'Saída de GRU', 'Aéreo + hotel', 'Oferta', 'a partir de', 'R$ 4.990', 'em 10x sem juros', 'Aponte a câmera', 'Valores sujeitos a alteração']) {
        expect(card.textContent).toContain(t);
      }
      expect(card.querySelector('svg.card-qr-svg path')!.getAttribute('d')).toMatch(/^M/);
      expect(card.querySelector('.card-photo')).toBeNull();
      // The video and image of the layer are hidden while the card is on.
      expect(root.querySelector('.layer.on video.show, .layer.on img.show')).toBeNull();
      let done = false;
      void playing.then(() => (done = true));
      await vi.advanceTimersByTimeAsync(2900);
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(200);
      expect(await playing).toBe('completed');
    });

    it('uses 12 seconds when the card has no displaySeconds', async () => {
      const { screen } = setup();
      const item = cardItem(cardData());
      item.media.displaySeconds = null;
      await screen.preload(item);
      let done = false;
      void screen.present(item).then(() => (done = true));
      await vi.advanceTimersByTimeAsync(11_900);
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(200);
      expect(done).toBe(true);
    });

    it('renders a contact card like the advertiser TV: logo, contact rows, site label and QR', async () => {
      const { root, screen } = setup();
      const item = cardItem(cardData({
        template: 'contact', hasImage: true, badge: null, price: null, title: 'Agência Mar', lines: [],
        contacts: [{ icon: 'whatsapp', text: '(11) 99999-0000' }, { icon: 'instagram', text: 'agenciamar' }],
        qrUrl: 'https://agenciamar.com', qrLabel: 'Acesse nosso site',
      }), 'c2');
      expect(await screen.preload(item)).toBe(true);
      void screen.present(item);
      await vi.advanceTimersByTimeAsync(0);
      const card = shown(root);
      expect(card.classList.contains('card-contact')).toBe(true);
      const rows = [...card.querySelectorAll('.card-contact-row')];
      expect(rows.map((r) => r.textContent)).toEqual(['(11) 99999-0000', 'agenciamar']);
      expect(rows[0]!.querySelector('.card-icon svg')).not.toBeNull();
      expect(card.textContent).toContain('Acesse nosso site');
      expect((card.querySelector('.card-logo') as HTMLElement).style.backgroundImage).toContain('/api/media/c2');
      expect(card.querySelector('.card-logo')!.getAttribute('aria-label')).toBe('Agência Mar');
      expect(card.querySelector('svg.card-qr-svg')).not.toBeNull();
    });

    it('renders an offer like the advertiser TV: badges, corner, highlighted rows, facts row, price and note', async () => {
      const { root, screen } = setup();
      const item = cardItem(cardData({
        hasImage: true, qrUrl: null, footer: null, subtitle: null, lines: [], badge: null,
        badges: ['Aéreo', 'Frente Mar'], corner: 'Saindo de São Paulo',
        facts: [{ icon: 'building', text: 'Porto Suites' }, { icon: 'bed', text: 'Quarto duplo' }],
        meta: [{ icon: 'moon', text: '5 noites' }, { icon: null, text: '04 abr a 09 abr' }, { icon: 'users', text: '2 viajantes' }],
        price: { label: 'A partir de', value: 'R$ 2.592,00', installments: 'ou 10x de R$ 259,20 sem juros' },
        note: 'Acumule +500 pontos XP',
      }));
      expect(await screen.preload(item)).toBe(true);
      void screen.present(item);
      await vi.advanceTimersByTimeAsync(0);
      const card = shown(root);
      expect([...card.querySelectorAll('.card-badge')].map((b) => b.textContent)).toEqual(['Aéreo', 'Frente Mar']);
      expect(card.querySelector('.card-corner')!.textContent).toBe('Saindo de São Paulo');
      expect([...card.querySelectorAll('.card-fact')].map((f) => f.textContent)).toEqual(['Porto Suites', 'Quarto duplo']);
      expect(card.querySelectorAll('.card-meta-item')).toHaveLength(3);
      expect(card.querySelectorAll('.card-meta-divider')).toHaveLength(2);
      expect(card.querySelectorAll('.card-meta-item .card-icon')).toHaveLength(2);
      expect(card.querySelector('.card-price-value')!.textContent).toBe('R$ 2.592,00');
      expect(card.querySelector('.card-note')!.textContent).toBe('Acumule +500 pontos XP');
      expect(card.querySelector('.card-qr, .card-footer')).toBeNull();
      expect(card.querySelector('.card-badges')!.classList.contains('card-badges-grid')).toBe(false);
    });

    it('lays out more than 4 badges in two balanced rows', async () => {
      const { root, screen } = setup();
      const item = cardItem(cardData({
        hasImage: true, qrUrl: null, footer: null, subtitle: null, lines: [], badge: null,
        badges: ['Aéreo', 'Cobertura Cancelamento', 'Hospedagem', 'Passeios', 'Transfer'],
      }));
      expect(await screen.preload(item)).toBe(true);
      void screen.present(item);
      await vi.advanceTimersByTimeAsync(0);
      const row = shown(root).querySelector('.card-badges') as HTMLElement;
      expect(row.classList.contains('card-badges-grid')).toBe(true);
      expect(row.style.getPropertyValue('--badge-cols')).toBe('3');
      expect(row.querySelectorAll('.card-badge')).toHaveLength(5);
    });

    it('puts the WhatsApp logo only in the middle of a WhatsApp QR', async () => {
      const { root, screen } = setup();
      const item = cardItem(cardData({ qrUrl: 'https://wa.me/5511999990000?text=Ol%C3%A1', footer: null }));
      await screen.preload(item);
      void screen.present(item);
      await vi.advanceTimersByTimeAsync(0);
      const qr = shown(root).querySelector('.card-qr')!;
      expect(qr.classList.contains('card-qr-whatsapp')).toBe(true);
      expect(qr.querySelector('.card-qr-caption')!.textContent).toBe('Aponte a câmera');
      expect(qr.querySelector('.card-qr-caption .card-icon')).toBeNull();
      expect(qr.querySelector('.card-qr-code .card-qr-logo .card-icon svg')).not.toBeNull();
    });

    it('renders a property with its heading', async () => {
      const { root, screen } = setup();
      const stay = cardItem(cardData({
        template: 'property', hasImage: true, qrUrl: null, footer: null, price: null, badge: null, subtitle: null, lines: [],
        heading: { text: 'Lugares Únicos para', strong: 'Se Hospedar' }, corner: '+1.000 XP',
        facts: [{ icon: 'location', text: 'Gramado, Brasil' }], meta: [{ icon: 'bed', text: '2 quartos' }], note: 'Acumule +1.000 pontos XP',
      }));
      await screen.preload(stay);
      void screen.present(stay);
      await vi.advanceTimersByTimeAsync(0);
      const card = shown(root);
      expect(card.classList.contains('card-property')).toBe(true);
      expect(card.querySelector('.card-heading strong')!.textContent).toBe('Se Hospedar');
      expect(card.querySelector('.card-note .card-icon')).not.toBeNull();
    });

    it('renders a slide with its caption', async () => {
      const { root, screen } = setup();
      const slide = cardItem(cardData({ template: 'slide', hasImage: true, title: 'Black Friday', subtitle: 'Só hoje', qrUrl: null, footer: null }), 'c3');
      await screen.preload(slide);
      void screen.present(slide);
      await vi.advanceTimersByTimeAsync(0);
      const card = shown(root);
      expect(card.querySelector('.card-caption .card-title')!.textContent).toBe('Black Friday');
      expect(card.querySelector('.card-caption .card-subtitle')!.textContent).toBe('Só hoje');
      expect(card.querySelector('.card-panel')).toBeNull();
    });

    it('offer with a photo shows it as the background', async () => {
      const { root, screen } = setup();
      const item = cardItem(cardData({ hasImage: true }));
      expect(await screen.preload(item)).toBe(true);
      void screen.present(item);
      await vi.advanceTimersByTimeAsync(0);
      expect((shown(root).querySelector('.card-photo') as HTMLElement).style.backgroundImage).toContain('/api/media/c1');
    });

    it('draws no QR, and leaves no empty slots, when the fields are missing', async () => {
      const { root, screen } = setup();
      const item = cardItem(cardData({ qrUrl: null, subtitle: null, lines: ['', '  '], price: null, badge: null, footer: null }));
      expect(await screen.preload(item)).toBe(true);
      void screen.present(item);
      await vi.advanceTimersByTimeAsync(0);
      const card = shown(root);
      expect(card.querySelector('svg')).toBeNull();
      expect(card.textContent).not.toContain('Aponte a câmera');
      for (const sel of ['.card-subtitle', '.card-lines', '.card-price', '.card-badge', '.card-footer', '.card-qr']) {
        expect(card.querySelector(sel)).toBeNull();
      }
      expect(card.querySelector('.card-title')!.textContent).toBe('Cancun 7 noites');
    });

    it('never turns feed text into HTML', async () => {
      const { root, screen } = setup();
      const evil = '<img src=x onerror="alert(1)"><b>oi</b>';
      const item = cardItem(cardData({ title: evil, subtitle: evil, lines: [evil], badge: evil, footer: evil, price: { label: evil, value: evil, installments: evil } }));
      await screen.preload(item);
      void screen.present(item);
      await vi.advanceTimersByTimeAsync(0);
      const card = shown(root);
      expect(card.querySelector('b')).toBeNull();
      expect(card.querySelector('img')).toBeNull();
      expect(card.querySelector('.card-title')!.textContent).toBe(evil);
    });

    it('fails a card whose photo does not load', async () => {
      Object.defineProperty(HTMLImageElement.prototype, 'decode', { configurable: true, value: () => Promise.reject(new Error('bad')) });
      const onIssue = vi.fn();
      const root = document.body.appendChild(document.createElement('div'));
      const screen = new DomScreen(root, { onIssue });
      expect(await screen.preload(cardItem(cardData({ hasImage: true })))).toBe(false);
      expect(onIssue).toHaveBeenCalledWith({ kind: 'image_error', mediaId: 'c1' });
    });

    it('clears the card when its layer is reused by an image', async () => {
      const { root, screen } = setup();
      const c = cardItem(cardData());
      await screen.preload(c);
      void screen.present(c);
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(3100);
      await screen.preload(image('x'));
      void screen.present(image('x'));
      await vi.advanceTimersByTimeAsync(100);
      await screen.preload(image('y')); // reuses the card's layer
      const layers = [...root.querySelectorAll('.layer')];
      expect(layers.some((l) => l.querySelector('.card')!.childElementCount > 0)).toBe(false);
    });
  });
});
