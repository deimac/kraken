import type { CardData, CardIcon, CardIconText } from '../types';
import { ICONS, SCREEN_ICON } from './icons';
import { qrSvg } from './qr';
import './cards.css';

/*
 * The card layouts follow the advertiser's own TV (Xplore's store TV): a full-screen photo with an info panel at the
 * bottom left (offer, property), a photo with a caption (slide) and a contact screen with logo, contact rows and QR.
 */

function node(tag: string, cls: string, text?: string | null): HTMLElement {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  // The feed's texts come from outside: always textContent, never HTML.
  if (text) el.textContent = text;
  return el;
}

const filled = (s: string | null | undefined): s is string => !!s && s.trim() !== '';

/** Icons are Kraken's own fixed SVGs; feed text never reaches innerHTML. */
function icon(name: CardIcon | null | undefined): HTMLElement | null {
  if (!name || !ICONS[name]) return null;
  const span = node('span', 'card-icon');
  span.setAttribute('aria-hidden', 'true');
  span.innerHTML = ICONS[name];
  return span;
}

function iconRow(cls: string, item: CardIconText): HTMLElement {
  const row = node('div', cls);
  const i = icon(item.icon);
  if (i) row.append(i);
  row.append(node('span', '', item.text));
  return row;
}

function append(parent: HTMLElement, ...children: (HTMLElement | null)[]): void {
  for (const c of children) if (c) parent.append(c);
}

function photo(imageUrl: string | null): HTMLElement[] {
  if (!imageUrl) return [];
  const bg = node('div', 'card-photo');
  bg.style.backgroundImage = `url(${JSON.stringify(imageUrl)})`;
  return [bg, node('div', 'card-shade')];
}

/** Up to this many badges stay in one row. */
const MAX_BADGES_ONE_ROW = 4;

function badges(card: CardData): HTMLElement | null {
  const list = (card.badges?.length ? card.badges : [card.badge]).filter(filled);
  if (!list.length) return null;
  const row = node('div', 'card-badges');
  // More than 4: two balanced rows in aligned columns (5 → 3 + 2, 6 → 3 + 3), instead of a ragged wrap.
  if (list.length > MAX_BADGES_ONE_ROW) {
    row.classList.add('card-badges-grid');
    row.style.setProperty('--badge-cols', String(Math.ceil(list.length / 2)));
  }
  for (const b of list) row.append(node('span', 'card-badge', b));
  return row;
}

/** Highlighted rows; cards without them show their plain lines the same way. */
function facts(card: CardData): HTMLElement[] {
  const list: CardIconText[] = card.facts?.length ? card.facts : card.lines.filter(filled).map((text) => ({ icon: null, text }));
  return list.filter((f) => filled(f.text)).map((f) => iconRow('card-fact', f));
}

function meta(card: CardData): HTMLElement | null {
  const list = (card.meta ?? []).filter((m) => filled(m.text));
  if (!list.length) return filled(card.subtitle) ? node('p', 'card-subtitle', card.subtitle) : null;
  const row = node('div', 'card-meta');
  list.forEach((m, i) => {
    if (i > 0) row.append(node('span', 'card-meta-divider', '·'));
    row.append(iconRow('card-meta-item', m));
  });
  return row;
}

function price(card: CardData): HTMLElement | null {
  if (!card.price || !filled(card.price.value)) return null;
  const box = node('div', 'card-price');
  if (filled(card.price.label)) box.append(node('div', 'card-price-label', card.price.label));
  box.append(node('div', 'card-price-value', card.price.value));
  if (filled(card.price.installments)) box.append(node('div', 'card-price-installments', card.price.installments));
  return box;
}

function qr(card: CardData, caption: string | null): HTMLElement | null {
  if (!filled(card.qrUrl)) return null;
  // A WhatsApp QR gets the WhatsApp logo in the middle (high error correction).
  const whatsapp = /^https:\/\/(wa\.me|api\.whatsapp\.com)\//i.test(card.qrUrl);
  const svg = qrSvg(card.qrUrl, whatsapp ? 'H' : 'M');
  if (!svg) return null;
  const box = node('div', whatsapp ? 'card-qr card-qr-whatsapp' : 'card-qr');
  if (whatsapp) {
    const code = node('div', 'card-qr-code');
    const logo = node('span', 'card-qr-logo');
    append(logo, icon('whatsapp'));
    code.append(svg, logo);
    box.append(code);
  } else {
    box.append(svg);
  }
  if (filled(caption)) box.append(node('div', 'card-qr-caption', caption));
  return box;
}

function panelCard(el: HTMLElement, card: CardData, imageUrl: string | null, top: (HTMLElement | null)[], note: HTMLElement | null): void {
  append(el, ...photo(imageUrl), ...top);
  if (filled(card.corner)) el.append(node('div', 'card-corner', card.corner));
  const panel = node('div', 'card-panel');
  panel.append(node('h2', 'card-title', card.title));
  append(panel, ...facts(card), meta(card), price(card), note);
  el.append(panel);
  append(el, qr(card, card.qrLabel ?? 'Aponte a câmera'));
  if (filled(card.footer)) el.append(node('div', 'card-footer', card.footer));
}

function heading(card: CardData): HTMLElement | null {
  if (!card.heading) return null;
  const h = node('div', 'card-heading');
  if (filled(card.heading.text)) h.append(document.createTextNode(`${card.heading.text} `));
  if (filled(card.heading.strong)) h.append(node('strong', '', card.heading.strong));
  return h;
}

function slide(el: HTMLElement, card: CardData, imageUrl: string | null): void {
  append(el, ...photo(imageUrl));
  const caption = node('div', 'card-caption');
  caption.append(node('h2', 'card-title', card.title));
  if (filled(card.subtitle)) caption.append(node('p', 'card-subtitle', card.subtitle));
  el.append(caption);
}

function contact(el: HTMLElement, card: CardData, imageUrl: string | null): void {
  if (imageUrl) {
    const logo = node('div', 'card-logo');
    logo.style.backgroundImage = `url(${JSON.stringify(imageUrl)})`;
    logo.setAttribute('role', 'img');
    logo.setAttribute('aria-label', card.title);
    el.append(logo);
  } else {
    el.append(node('h2', 'card-title', card.title));
  }
  const columns = node('div', 'card-columns');
  const left = node('div', 'card-col');
  const rows: CardIconText[] = card.contacts?.length ? card.contacts : card.lines.filter(filled).map((text) => ({ icon: null, text }));
  for (const r of rows.filter((x) => filled(x.text))) left.append(iconRow('card-contact-row', r));
  columns.append(left);
  const code = qr(card, null);
  if (code) {
    columns.append(node('div', 'card-col-divider'));
    const right = node('div', 'card-col');
    const label = card.qrLabel ?? 'Acesse nosso site';
    if (filled(label)) {
      const l = node('div', 'card-qr-label');
      const i = node('span', 'card-icon');
      i.setAttribute('aria-hidden', 'true');
      i.innerHTML = SCREEN_ICON;
      l.append(i, node('span', '', label));
      right.append(l);
    }
    right.append(code);
    columns.append(right);
  }
  el.append(columns);
}

/** Draws the card into `el` (replacing its content). `imageUrl`: the card's photo, or the contact's logo. */
export function renderCard(el: HTMLElement, card: CardData, imageUrl: string | null): void {
  el.replaceChildren();
  el.className = `card card-${card.template}`;
  if (card.template === 'contact') contact(el, card, imageUrl);
  else if (card.template === 'slide') slide(el, card, imageUrl);
  else if (card.template === 'property') {
    panelCard(el, card, imageUrl, [heading(card)], filled(card.note) ? iconRow('card-note', { icon: 'star', text: card.note }) : null);
  } else panelCard(el, card, imageUrl, [badges(card)], filled(card.note) ? node('div', 'card-note', card.note) : null);
}
