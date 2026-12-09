export interface DocumentStats {
  words: number;
  characters: number;
  readingMinutes: number;
  estimatedPages: number;
  equationCount: number;
  citationCount: number;
}

export function computeDocumentStats(body: string, abstract: string): DocumentStats {
  const combined = `${abstract}\n\n${body}`;

  const displayMathMatches = body.match(/\$\$[\s\S]*?\$\$/g) || [];
  const equationCount = displayMathMatches.length;

  const figureCount = (body.match(/!\[[^\]]*\]\([^)]+\)/g) || []).length;
  const tableBlocks = (body.match(/\n\|[^\n]+\|\n\|[\s:|-]+\|/g) || []).length;
  const citationMatches = body.match(/\[@[^\]]+\]|\\cite[pt]?\{[^}]+\}/g) || [];
  const citationCount = citationMatches.length;

  const cleaned = combined
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\$\$[\s\S]*?\$\$/g, ' EQUATION ')
    .replace(/\$[^$\n]+\$/g, ' math ')
    .replace(/:::\s*\w+[^\n]*/g, ' ')
    .replace(/^:::\s*$/gm, ' ')
    .replace(/\{#[^}]+\}/g, ' ')
    .replace(/[#*_`~>]/g, ' ');

  const words = cleaned.trim().split(/\s+/).filter(Boolean).length;
  const characters = combined.length;
  const readingMinutes = Math.max(1, Math.ceil(words / 220));
  const basePages = words / 540;
  const visualWeight = equationCount * 0.09 + figureCount * 0.38 + tableBlocks * 0.28 + 0.35;
  const estimatedPages = Math.max(0.5, Math.round((basePages + visualWeight) * 10) / 10);

  return {
    words,
    characters,
    readingMinutes,
    estimatedPages,
    equationCount,
    citationCount,
  };
}
