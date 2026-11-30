// 送られた画像が JPEG の作りになっているかを、区切り（マーカー）ごとにたどって確かめ、幅・高さを読み取る。
// 画像データの中身の復元（デコード）まではしない。Workers の無料プランは1回の処理の計算時間が短く、
// 1600px の画像の復元が収まらないため。作りが正しく中身だけ壊れた画像は通るが、表示が乱れるだけで害は無い。
export type JpegInfo = { width: number; height: number };

// SOF0（基本形）・SOF1（拡張）・SOF2（段階表示形）。ブラウザが作る JPEG はこのどれか
const SOF_MARKERS = new Set([0xc0, 0xc1, 0xc2]);
const DQT = 0xdb;
const SOS = 0xda;
const EOI = 0xd9;

export const inspectJpeg = (b: Uint8Array, maxSide: number): JpegInfo | null => {
  const n = b.length;
  if (n < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  if (b[n - 2] !== 0xff || b[n - 1] !== EOI) return null;
  let i = 2;
  let hasDqt = false;
  let size: JpegInfo | null = null;
  while (i + 4 <= n) {
    if (b[i] !== 0xff) return null;
    const m = b[i + 1]!;
    // 区切りの前に詰め物の FF が続くことがある
    if (m === 0xff) {
      i++;
      continue;
    }
    // 長さを持たない区切り
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd8)) {
      i += 2;
      continue;
    }
    if (m === EOI) return null;
    const len = (b[i + 2]! << 8) | b[i + 3]!;
    if (len < 2 || i + 2 + len > n) return null;
    if (m === DQT) hasDqt = true;
    if (SOF_MARKERS.has(m)) {
      if (len < 8) return null;
      const height = (b[i + 5]! << 8) | b[i + 6]!;
      const width = (b[i + 7]! << 8) | b[i + 8]!;
      size = { width, height };
    }
    if (m === SOS) {
      // DQT と SOF の前後の順番は問わない（正常な JPEG でも DQT が先に来るものがある）
      if (!hasDqt || !size) return null;
      const ok = (v: number) => v >= 1 && v <= maxSide;
      return ok(size.width) && ok(size.height) ? size : null;
    }
    i += 2 + len;
  }
  return null;
};
