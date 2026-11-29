import { encode } from 'uqr';

const SVG_NS = 'http://www.w3.org/2000/svg';
const MARGIN = 2;

/**
 * A QR Code for `text` as an SVG: black modules on white with a quiet margin, so any camera reads it.
 * `ecc: 'H'` survives about 30% of the code covered, for a logo in the middle.
 */
export function qrSvg(text: string, ecc: 'M' | 'H' = 'M'): SVGSVGElement | null {
  let data: boolean[][];
  try {
    data = encode(text, { ecc, border: 0 }).data;
  } catch {
    return null; // too long to encode
  }
  const size = data.length + MARGIN * 2;
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${size} ${size}`);
  svg.setAttribute('shape-rendering', 'crispEdges');
  svg.setAttribute('class', 'card-qr-svg');
  const bg = document.createElementNS(SVG_NS, 'rect');
  bg.setAttribute('width', String(size));
  bg.setAttribute('height', String(size));
  bg.setAttribute('fill', '#fff');
  const path = document.createElementNS(SVG_NS, 'path');
  let d = '';
  data.forEach((row, y) =>
    row.forEach((dark, x) => {
      if (dark) d += `M${x + MARGIN} ${y + MARGIN}h1v1h-1z`;
    }),
  );
  path.setAttribute('d', d);
  path.setAttribute('fill', '#000');
  svg.append(bg, path);
  return svg;
}
