export interface Grapheme { s: string; i: number }

const segmenter =
  typeof Intl !== 'undefined' && 'Segmenter' in Intl
    ? new Intl.Segmenter('ja', { granularity: 'grapheme' })
    : null;

export function graphemes(text: string): Grapheme[] {
  if (segmenter) return [...segmenter.segment(text)].map((x) => ({ s: x.segment, i: x.index }));
  const out: Grapheme[] = [];
  let i = 0;
  for (const s of Array.from(text)) {
    out.push({ s, i });
    i += s.length;
  }
  return out;
}

export const visibleChars = (text: string): string[] =>
  graphemes(text).map((g) => g.s).filter((s) => s.trim() !== '');
