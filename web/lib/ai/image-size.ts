/**
 * 从图片字节头里读宽高（不引第三方库）。
 *
 * 为什么需要：豆包返回的 bbox 是「相对坐标（0~1000）」，要变成抽屉能用的像素框，
 * 必须知道原图尺寸。服务端能拿到的只有 Buffer，所以直接在字节里读。
 *
 * 覆盖 PNG / JPEG / WebP——上传通道只放这三种（其余转 JPG 再传）。
 * 读不出来就返回 null，调用方退化为「不给框」，绝不瞎猜。
 */
export function imageSize(buf: Uint8Array): { width: number; height: number } | null {
  if (buf.length < 24) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A，随后 IHDR：宽 4 字节、高 4 字节（大端）
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    const width = ((buf[16] << 24) | (buf[17] << 16) | (buf[18] << 8) | buf[19]) >>> 0;
    const height = ((buf[20] << 24) | (buf[21] << 16) | (buf[22] << 8) | buf[23]) >>> 0;
    return width && height ? { width, height } : null;
  }

  // JPEG: FF D8，随后逐段找 SOFn（C0~CF，排除 C4/C8/CC）
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) {
        i += 1;
        continue;
      }
      const marker = buf[i + 1];
      // 无长度字段的独立标记
      if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
        i += 2;
        continue;
      }
      const segLen = (buf[i + 2] << 8) | buf[i + 3];
      if (segLen < 2) return null;
      const isSOF = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
      if (isSOF) {
        const height = (buf[i + 5] << 8) | buf[i + 6];
        const width = (buf[i + 7] << 8) | buf[i + 8];
        return width && height ? { width, height } : null;
      }
      i += 2 + segLen;
    }
    return null;
  }

  // WebP: RIFF....WEBP
  const ascii = (from: number, to: number) => String.fromCharCode(...buf.slice(from, to));
  if (buf.length > 30 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') {
    const chunk = ascii(12, 16);
    if (chunk === 'VP8 ') {
      const width = ((buf[27] << 8) | buf[26]) & 0x3fff;
      const height = ((buf[29] << 8) | buf[28]) & 0x3fff;
      return width && height ? { width, height } : null;
    }
    if (chunk === 'VP8L') {
      const b = buf;
      const bits = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24);
      const width = (bits & 0x3fff) + 1;
      const height = ((bits >> 14) & 0x3fff) + 1;
      return width && height ? { width, height } : null;
    }
    if (chunk === 'VP8X') {
      const width = (buf[24] | (buf[25] << 8) | (buf[26] << 16)) + 1;
      const height = (buf[27] | (buf[28] << 8) | (buf[29] << 16)) + 1;
      return width && height ? { width, height } : null;
    }
  }

  return null;
}

/** 0~1000 相对坐标 → 像素框；越界或退化就返回 null（宁可没框，也不画错位置） */
export function toPixelBox(
  box: number[] | null | undefined,
  size: { width: number; height: number } | null
): number[] | null {
  if (!box || box.length !== 4 || !size) return null;
  const [x1, y1, x2, y2] = box.map((v) => Number(v));
  if (![x1, y1, x2, y2].every(Number.isFinite)) return null;
  const px1 = Math.max(0, Math.min(size.width, Math.round((x1 / 1000) * size.width)));
  const py1 = Math.max(0, Math.min(size.height, Math.round((y1 / 1000) * size.height)));
  const px2 = Math.max(0, Math.min(size.width, Math.round((x2 / 1000) * size.width)));
  const py2 = Math.max(0, Math.min(size.height, Math.round((y2 / 1000) * size.height)));
  // 宽或高小于 0.4% 视为没框准，直接丢
  if (px2 - px1 < size.width * 0.004 || py2 - py1 < size.height * 0.004) return null;
  return [px1, py1, px2, py2];
}
