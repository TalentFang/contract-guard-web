// 文本归一化工具：用于原文摘录 quote 与页面文本的宽松匹配（忽略空白、标点、全半角差异）。
const SKIP_RE = /[\s\u3000"'“”‘’「」『』《》〈〉，。；：、！？,.;:!?()（）[\]【】—\-·]/;

// 逐字符归一化，并保留归一化后每个字符对应的原始下标，便于高亮定位。
export function normalizeWithMap(text) {
  const src = String(text || '');
  let norm = '';
  const map = [];
  for (let i = 0; i < src.length; i++) {
    const ch = src[i].normalize('NFKC').toLowerCase();
    for (const out of ch) {
      if (SKIP_RE.test(out)) continue;
      norm += out;
      map.push(i);
    }
  }
  return { norm, map };
}

export function normalizeText(text) {
  return normalizeWithMap(text).norm;
}

// 在 haystack 中查找 needle（两者都会归一化）；返回原文区间或 null。
export function findNormalized(haystack, needle) {
  const h = normalizeWithMap(haystack);
  const n = normalizeText(needle);
  if (!n) return null;
  const idx = h.norm.indexOf(n);
  if (idx < 0) return null;
  const start = h.map[idx];
  const end = h.map[idx + n.length - 1] + 1;
  return { start, end };
}
