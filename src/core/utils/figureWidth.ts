/**
 * Parse and clamp figure width specifications shared across the editor,
 * typeset preview, and LaTeX exporter.
 *
 * Accepts percentage strings (e.g. `80%`) and LaTeX fractional widths
 * (e.g. `0.8\linewidth`, `.75\textwidth`, `0.8linewidth`).
 */

const POSITIVE_NUM = '(?:\\d+(?:\\.\\d+)?|\\.\\d+)';

export const FIGURE_WIDTH_ATTR_REGEX = new RegExp(
  `width\\s*=\\s*(${POSITIVE_NUM}%|${POSITIVE_NUM}\\\\?(?:linewidth|textwidth))`,
);

const PCT_REGEX = new RegExp(`^(${POSITIVE_NUM})%$`);
const TEX_FRAC_REGEX = new RegExp(`^(${POSITIVE_NUM})\\\\?(linewidth|textwidth)$`);

function clampFraction(frac: number): number | undefined {
  if (!Number.isFinite(frac)) return undefined;
  return Math.min(1, Math.max(0.1, frac));
}

export function resolveFigureWidthCss(width?: string): string | undefined {
  if (!width) return undefined;
  const trimmed = width.trim();

  const pct = trimmed.match(PCT_REGEX);
  if (pct) {
    const frac = clampFraction(Number(pct[1]) / 100);
    if (frac === undefined) return undefined;
    const pctVal = Math.round(frac * 10000) / 100;
    return `${pctVal}%`;
  }

  const texFrac = trimmed.match(TEX_FRAC_REGEX);
  if (texFrac) {
    const frac = clampFraction(Number(texFrac[1]));
    if (frac === undefined) return undefined;
    const pctVal = Math.round(frac * 10000) / 100;
    return `${pctVal}%`;
  }

  return undefined;
}

export function resolveFigureWidthLatex(width?: string, columns: 1 | 2 = 1): string {
  const fallback = '0.85\\linewidth';
  if (!width) return fallback;
  const trimmed = width.trim();

  const pct = trimmed.match(PCT_REGEX);
  if (pct) {
    const frac = clampFraction(Number(pct[1]) / 100);
    return frac === undefined ? fallback : `${frac.toFixed(2)}\\linewidth`;
  }

  const texFrac = trimmed.match(TEX_FRAC_REGEX);
  if (texFrac) {
    const frac = clampFraction(Number(texFrac[1]));
    if (frac === undefined) return fallback;
    // In single-column \begin{figure} under twocolumn mode, \textwidth overflows
    // the column; normalize to \linewidth so LaTeX output matches preview.
    const unit = columns === 2 ? 'linewidth' : texFrac[2];
    return `${frac.toFixed(2)}\\${unit}`;
  }

  return fallback;
}
