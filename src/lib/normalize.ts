/**
 * Text normalizers shared by the catalog rules, the hygiene scanner, and the
 * client search. This module has no imports, so Node, Astro, and the browser
 * can all load it.
 */

// Invisible format characters: soft hyphen, combining grapheme joiner, Arabic
// letter mark, zero-width and bidi marks, bidi embeddings and isolates, word
// joiner, and the byte order mark.
// eslint-disable-next-line no-misleading-character-class -- each invisible character is matched on its own
const INVISIBLE_CHARS = /[\u00AD\u034F\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;

// Hyphen, non-breaking hyphen, figure dash, en dash, em dash, horizontal bar,
// and the minus sign.
const TYPOGRAPHIC_DASHES = /[\u2010-\u2015\u2212]/g;

/**
 * Comparison key for names and search terms: accents removed, whitespace
 * collapsed, lowercase. "Autoridad Marítima" and "autoridad  maritima" map to
 * the same key.
 */
export function normalizeText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/**
 * Canonical form for pattern scanning: compatibility characters folded (NFKC),
 * invisible characters removed, and typographic dashes unified to "-". Line
 * breaks are preserved, so a match offset maps back to the original line.
 */
export function normalizeForHygiene(value: string): string {
  return value.normalize('NFKC').replace(INVISIBLE_CHARS, '').replace(TYPOGRAPHIC_DASHES, '-');
}
