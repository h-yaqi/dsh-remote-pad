/**
 * QR rendering for the pairing link (docs/03 §3.1).
 *
 * The encoder is vendored (`host/vendor/qrcode.cjs`, MIT, qrcode-generator by
 * Kazuhiko Arase) so the plugin keeps its zero-runtime-dependency promise.
 * SVG is used instead of PNG: no image encoder dependency, crisp on any DPI,
 * and small enough to inline as a data URI in the settings panel.
 *
 * @module host/adapters/qr
 */

import qrcode from '../vendor/qrcode.cjs';

/**
 * Render text as an SVG QR code.
 * @param {string} text
 * @param {{level?: 'L'|'M'|'Q'|'H', cellSize?: number, margin?: number, sizePx?: number, scalable?: boolean}} [options]
 * @returns {string} SVG markup
 */
export function qrSvgFor(text, options = {}) {
  const level = options.level ?? 'M';
  const margin = options.margin ?? 2;
  const qr = qrcode(0, level);
  qr.addData(String(text), 'Byte');
  qr.make();
  const count = qr.getModuleCount();
  const cellSize = options.sizePx
    ? Math.max(2, Math.floor(options.sizePx / (count + margin * 2)))
    : (options.cellSize ?? 4);
  return qr.createSvgTag({
    cellSize,
    margin,
    scalable: options.scalable ?? true,
  });
}

/**
 * Wrap SVG markup as a data URI usable in an `<img src>`.
 * @param {string} svg
 * @returns {string}
 */
export function svgDataUri(svg) {
  return `data:image/svg+xml;base64,${Buffer.from(String(svg), 'utf8').toString('base64')}`;
}
