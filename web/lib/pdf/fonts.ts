import fontkit from '@pdf-lib/fontkit';
import { getCardFontBytes } from './font-data';

let cmapCache: Set<number> | null = null;

function cmap(): Set<number> {
  if (!cmapCache) {
    const font = fontkit.create(getCardFontBytes());
    cmapCache = new Set(font.characterSet);
  }
  return cmapCache;
}

/** 返回文本中字体没有字形的字符（空格/制表/换行等空白不计） */
export function missingChars(text: string): string[] {
  const set = cmap();
  const out = new Map<string, number>();
  for (const ch of text) {
    if (ch === ' ' || ch === '\n' || ch === '\t' || ch === '\r') continue;
    const cp = ch.codePointAt(0) ?? 0;
    if (!set.has(cp) && !out.has(ch)) out.set(ch, cp);
  }
  return [...out.keys()];
}

/** 缺字清单格式化：中文 + Unicode 码位 */
export function formatMissing(chars: string[]): string {
  return chars
    .map((c) => `${c}(U+${(c.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')})`)
    .join('、');
}
