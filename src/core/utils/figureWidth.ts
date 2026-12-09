/**
 * Parse and clamp figure width specifications shared across the editor,
 * typeset preview, and LaTeX exporter.
 *
 * Accepts percentage strings (e.g. `80%`) and LaTeX fractional widths
 * (e.g. `0.8\linewidth`, `0.75\textwidth`, `0.8linewidth`).
 */

export const FIGURE_WIDTH_ATTR_REGEX =
  /width\s*=\s*([0-9.]+%|[0-9.]+\\?(?:linewidth|textwidth))/;

function clampFraction(frac: number): number {
  if (!Number.isFinite(frac)) return 1;
  return Math.min(1, Math.max(0.1, frac));
}

export function resolveFigureWidthCss(width?: string): string | undefined {
  if (!width) return undefined;
  const trimmed = width.trim();

  const pct = trimmed.match(/^([0-9.]+)%$/);
  if (pct) {
    const val = Math.min(100, Math.max(10, Number(pct[1])));
    if (!Number.isFinite(val)) return undefined;
    return `${val}%`;
  }

  const texFrac = trimmed.match(/^([0-9.]+)\\?(?:linewidth|textwidth)$/);
  if (texFrac) {
    const frac = clampFraction(Number(texFrac[1]));
    const pctVal = Math.round(frac * 10000) / 100;
    return `${pctVal}%`;
  }

  return undefined;
}

export function resolveFigureWidthLatex(width?: string): string {
  if (!width) return '0.85\\linewidth';
  const trimmed = width.trim();

  const pct = trimmed.match(/^([0-9.]+)%$/);
  if (pct) {
    const frac = clampFraction(Number(pct[1]) / 100);
    return `${frac.toFixed(2)}\\linewidth`;
  }

  const texFrac = trimmed.match(/^([0-9.]+)\\?(linewidth|textwidth)$/);
  if (texFrac) {
    const frac = clampFraction(Number(texFrac[1]));
    return `${frac.toFixed(2)}\\${texFrac[2]}`;
  }

  return trimmed.startsWith('\\') || trimmed.includes('\\')
    ? trimmed
    : `${trimmed}\\linewidth`;
}
