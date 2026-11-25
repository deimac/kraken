import type { CardData } from '../types';
import { qrSvg } from './qr';
import './cards.css';

function node(tag: string, cls: string, text?: string | null): HTMLElement {
  const el = document.createElement(tag);
  el.className = cls;
  // The feed's texts come from outside: always textContent, never HTML.
  if (text) el.textContent = text;
  return el;
}

const filled = (s: string | null | undefined): s is string => !!s && s.trim() !== '';

function qrBlock(card: CardData, caption: string): HTMLElement | null {
  if (!filled(card.qrUrl)) return null;
  const svg = qrSvg(card.qrUrl);
  if (!svg) return null;
  const box = node('div', 'card-qr');
  box.append(svg, node('div', 'card-qr-caption', caption));
  return box;
}

function lines(card: CardData): HTMLElement | null {
  const list = card.lines.filter(filled);
  if (list.length === 0) return null;
  const box = node('div', 'card-lines');
  for (const l of list) box.append(node('p', 'card-line', l));
  return box;
}

function price(card: CardData): HTMLElement | null {
  if (!card.price || !filled(card.price.value)) return null;
  const box = node('div', 'card-price');
  if (filled(card.price.label)) box.append(node('span', 'card-price-label', card.price.label));
  box.append(node('span', 'card-price-value', card.price.value));
  if (filled(card.price.installments)) box.append(node('span', 'card-price-installments', card.price.installments));
  return box;
}

function append(parent: HTMLElement, child: HTMLElement | null): void {
  if (child) parent.append(child);
}

/** Draws the card into `el` (replacing its content). `imageUrl`: offer's background photo or contact's logo. */
export function renderCard(el: HTMLElement, card: CardData, imageUrl: string | null): void {
  el.replaceChildren();
  el.className = `card card-${card.template}`;
  const image = imageUrl ? node('div', card.template === 'offer' ? 'card-photo' : 'card-logo') : null;
  if (image) image.style.backgroundImage = `url(${JSON.stringify(imageUrl)})`;

  if (card.template === 'offer') {
    append(el, image);
    const body = node('div', 'card-body');
    if (filled(card.badge)) body.append(node('div', 'card-badge', card.badge));
    body.append(node('h2', 'card-title', card.title));
    if (filled(card.subtitle)) body.append(node('p', 'card-subtitle', card.subtitle));
    append(body, lines(card));
    append(body, price(card));
    el.append(body);
    append(el, qrBlock(card, 'Aponte a câmera'));
    if (filled(card.footer)) el.append(node('div', 'card-footer', card.footer));
    return;
  }

  const body = node('div', 'card-body');
  append(body, image);
  if (filled(card.badge)) body.append(node('div', 'card-badge', card.badge));
  body.append(node('h2', 'card-title', card.title));
  if (filled(card.subtitle)) body.append(node('p', 'card-subtitle', card.subtitle));
  append(body, lines(card));
  el.append(body);
  append(el, qrBlock(card, 'Fale no WhatsApp'));
  if (filled(card.footer)) el.append(node('div', 'card-footer', card.footer));
}
