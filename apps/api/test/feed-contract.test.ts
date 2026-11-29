import { describe, expect, it } from 'vitest';
import { parseFeed } from '../src/feeds/contract';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

const card = {
  template: 'offer', image: 'https://x.test/capa.png', title: 'Natal te espera', subtitle: 'Natal · 04/04 a 09/04/2027 · 5 noites',
  lines: ['Saindo de São Paulo'],
  price: { label: 'Total para 2 pessoas', value: 'R$ 2.592,00', installments: 'ou 10x de R$ 259,20 sem juros' },
  badge: 'Aéreo', qrUrl: 'https://site.test/pacote/26?utm_source=kraken', footer: 'Código #26',
};
const contact = {
  template: 'contact', image: null, title: 'Xplore', subtitle: 'Fale com a gente', lines: ['(11) 99213-8303'],
  price: null, badge: null, qrUrl: 'https://wa.me/5511992138303', footer: null,
};
const T = '2026-11-24T10:00:00Z';
const feed = () => ({
  version: 1,
  blocks: [
    { id: 'b1', updatedAt: T, pieces: [
      { id: 'p1', updatedAt: T, type: 'card', seconds: 8, card },
      { id: 'p2', updatedAt: T, type: 'card', card: contact },
    ] },
    { id: 'b2', updatedAt: T, pieces: [{ id: 'p3', updatedAt: T, type: 'video', url: 'https://x.test/v.mp4' }] },
  ],
});

describe('parseFeed', () => {
  it('accepts the xplore360 format', () => {
    const r = parseFeed(feed());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.feed.blocks.map((b) => b.pieces.map((p) => p.id))).toEqual([['p1', 'p2'], ['p3']]);
    const [p1, p2] = r.feed.blocks[0]!.pieces;
    expect(p1).toMatchObject({ type: 'card', seconds: 8, card: { template: 'offer', image: 'https://x.test/capa.png', badge: 'Aéreo' } });
    expect(p1!.card!.price).toEqual({ label: 'Total para 2 pessoas', value: 'R$ 2.592,00', installments: 'ou 10x de R$ 259,20 sem juros' });
    expect(p2!.card).toMatchObject({ image: null, price: null, badge: null, footer: null, qrUrl: 'https://wa.me/5511992138303' });
  });

  it('ignores extra fields', () => {
    const f = feed() as Json;
    f.generatedAt = 'x';
    f.blocks[0].extra = 1;
    f.blocks[0].pieces[0].extra = { a: 1 };
    f.blocks[0].pieces[0].card.future = true;
    expect(parseFeed(f).ok).toBe(true);
  });

  it('refuses a version other than 1', () => {
    expect(parseFeed({ ...feed(), version: 2 }).ok).toBe(false);
    expect(parseFeed({ blocks: feed().blocks }).ok).toBe(false);
  });

  it('refuses garbage', () => {
    expect(parseFeed(null).ok).toBe(false);
    expect(parseFeed('x').ok).toBe(false);
    expect(parseFeed({ version: 1 }).ok).toBe(false);
  });

  it('refuses a card without card data', () => {
    const f = feed() as Json;
    delete f.blocks[0].pieces[0].card;
    expect(parseFeed(f).ok).toBe(false);
  });

  it('refuses image and video without url', () => {
    for (const type of ['image', 'video']) {
      const f = feed() as Json;
      f.blocks[1].pieces[0] = { id: 'x', updatedAt: T, type };
      expect(parseFeed(f).ok, type).toBe(false);
    }
  });

  it('refuses repeated piece ids, even across blocks', () => {
    const f = feed() as Json;
    f.blocks[1].pieces[0].id = 'p1';
    expect(parseFeed(f).ok).toBe(false);
  });

  it('refuses non-http urls and empty blocks', () => {
    const f = feed() as Json;
    f.blocks[1].pieces[0].url = 'file:///etc/passwd';
    expect(parseFeed(f).ok).toBe(false);
    const g = feed() as Json;
    g.blocks[1].pieces = [];
    expect(parseFeed(g).ok).toBe(false);
  });

  it('reports why in the error', () => {
    const r = parseFeed({ ...feed(), version: 2 });
    expect(r.ok === false && r.error).toContain('version');
  });
});

describe('card layout details', () => {
  const base = { version: 1, blocks: [{ id: 'b', updatedAt: '1', pieces: [{ id: 'p', updatedAt: '1', type: 'card', card: {} as Record<string, unknown> }] }] };
  const parse = (card: Record<string, unknown>) => {
    const r = parseFeed({ ...base, blocks: [{ ...base.blocks[0]!, pieces: [{ ...base.blocks[0]!.pieces[0]!, card }] }] });
    if (!r.ok) throw new Error(r.error);
    return r.feed.blocks[0]!.pieces[0]!.card!;
  };

  it('accepts the new templates and fields, and defaults them on old cards', () => {
    const card = parse({
      template: 'property', title: 'Casa', badges: ['A', ''], corner: '+1.000 XP', heading: { text: 'Lugares Únicos para', strong: 'Se Hospedar' },
      facts: [{ icon: 'location', text: 'Gramado' }], meta: [{ icon: null, text: '2 quartos' }], note: 'Acumule', qrLabel: 'Acesse',
      contacts: [{ icon: 'whatsapp', text: '(11) 9' }],
    });
    expect(card).toMatchObject({ template: 'property', badges: ['A'], corner: '+1.000 XP', facts: [{ icon: 'location', text: 'Gramado' }], meta: [{ icon: null, text: '2 quartos' }] });
    expect(parse({ template: 'offer', title: 'Velho' })).toMatchObject({ badges: [], facts: [], meta: [], contacts: [], corner: null, heading: null, note: null, qrLabel: null });
    expect(parse({ template: 'slide', title: 'S' }).template).toBe('slide');
  });

  it('drops an unknown icon instead of failing the feed', () => {
    expect(parse({ template: 'offer', title: 'X', facts: [{ icon: 'rocket', text: 'Y' }] }).facts).toEqual([{ icon: null, text: 'Y' }]);
  });
});
