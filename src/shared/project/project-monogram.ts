export interface ProjectMonogram {
  text: string;
  isSingleGlyph: boolean;
}

const TOKEN_PATTERN = /[\p{L}\p{N}]+/gu;
const CJK_START_PATTERN =
  /^[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Hangul}]/u;
const DIGIT_PATTERN = /\p{N}/u;

function splitGlyphs(value: string): string[] {
  return [...value];
}

function toUpperSingleGlyph(glyph: string): string {
  return splitGlyphs(glyph.toUpperCase())[0] ?? "";
}

/**
 * 从项目名称生成 15x15 Monogram（CJK 取首字单字形，英文/数字取 2 字符缩写）。
 */
export function deriveProjectMonogram(projectName: string): ProjectMonogram {
  const normalized = projectName.normalize("NFKC").trim();
  const tokens = normalized.match(TOKEN_PATTERN);
  if (!tokens || tokens.length === 0) {
    return { text: "PR", isSingleGlyph: false };
  }

  const firstTokenGlyphs = splitGlyphs(tokens[0]);
  const firstGlyph = firstTokenGlyphs[0];
  if (!firstGlyph) {
    return { text: "PR", isSingleGlyph: false };
  }

  if (CJK_START_PATTERN.test(firstGlyph)) {
    return { text: firstGlyph, isSingleGlyph: true };
  }

  const firstChar = toUpperSingleGlyph(firstGlyph);
  const firstTokenDigit = firstTokenGlyphs
    .slice(1)
    .find((glyph) => DIGIT_PATTERN.test(glyph));

  let secondGlyph: string;
  if (firstTokenDigit) {
    secondGlyph = firstTokenDigit;
  } else if (tokens.length > 1) {
    const lastTokenGlyphs = splitGlyphs(tokens[tokens.length - 1]);
    secondGlyph = lastTokenGlyphs[0] ?? firstGlyph;
  } else {
    secondGlyph = firstTokenGlyphs[firstTokenGlyphs.length - 1] ?? firstGlyph;
  }

  const secondChar = toUpperSingleGlyph(secondGlyph);
  return {
    text: `${firstChar}${secondChar}`,
    isSingleGlyph: false,
  };
}
