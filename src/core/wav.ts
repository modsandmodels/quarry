import { UserError } from "./types.ts";
import { t } from "./i18n.ts";

/** 16-bit PCM, samples of all channels interleaved. */
export interface Sound { rate: number; channels: number; samples: Int16Array }

export const isWav = (b: Buffer): boolean => b.length >= 12 && b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WAVE";
export const seconds = (s: Sound): number => s.samples.length / s.channels / s.rate;

export function readWav(b: Buffer): Sound {
  const bad = () => new UserError(t`The engine did not return a 16-bit WAV recording.`, 502);
  if (!isWav(b)) throw bad();
  let rate = 0, channels = 0;
  for (let at = 12; at + 8 <= b.length;) {
    const id = b.toString("latin1", at, at + 4), size = b.readUInt32LE(at + 4), from = at + 8;
    if (id === "fmt ") {
      if (size < 16 || from + 16 > b.length || ![1, 0xfffe].includes(b.readUInt16LE(from)) || b.readUInt16LE(from + 14) !== 16) throw bad();
      channels = b.readUInt16LE(from + 2); rate = b.readUInt32LE(from + 4);
    } else if (id === "data") {
      if (!rate || !channels) throw bad();
      const bytes = Math.min(size, b.length - from), whole = bytes - (bytes % (2 * channels)), samples = new Int16Array(whole / 2);
      for (let i = 0; i < samples.length; i++) samples[i] = b.readInt16LE(from + 2 * i);
      if (!samples.length) throw bad();
      return { rate, channels, samples };
    }
    at = from + size + (size & 1);
  }
  throw bad();
}

export function writeWav({ rate, channels, samples }: Sound): Buffer {
  const bytes = samples.length * 2, b = Buffer.alloc(44 + bytes);
  b.write("RIFF", 0, "latin1"); b.writeUInt32LE(36 + bytes, 4); b.write("WAVEfmt ", 8, "latin1"); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(channels, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * channels * 2, 28); b.writeUInt16LE(channels * 2, 32); b.writeUInt16LE(16, 34); b.write("data", 36, "latin1"); b.writeUInt32LE(bytes, 40);
  for (let i = 0; i < samples.length; i++) b.writeInt16LE(samples[i]!, 44 + 2 * i);
  return b;
}

/**
 * Faster or slower at the same pitch (WSOLA): short windows are laid closer together or further apart, each taken
 * where it best continues the one before.
 */
export function stretch(s: Sound, speed: number): Sound {
  const { rate, channels: c, samples: x } = s, frames = x.length / c, hop = Math.round(rate * 0.015), size = 2 * hop, reach = Math.round(rate * 0.01);
  if (speed === 1 || frames < 2 * size) return s;
  const mono = new Float32Array(frames);
  for (let i = 0; i < frames; i++) { let v = 0; for (let k = 0; k < c; k++) v += x[i * c + k]!; mono[i] = v / c; }
  const length = Math.round(frames / speed), sum = new Float32Array((length + 2 * size) * c), weight = new Float32Array(length + 2 * size);
  const shape = Float32Array.from({ length: size }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / size));
  /** How alike the pieces at a and b are, whatever their loudness. */
  const alike = (a: number, b: number, skip: number) => {
    let ab = 0, bb = 1;
    for (let i = 0; i < size; i += skip) { const p = mono[a + i] ?? 0, q = mono[b + i] ?? 0; ab += p * q; bb += q * q; }
    return ab / Math.sqrt(bb);
  };
  let from = 0;
  for (let out = 0; out < length; out += hop) {
    if (out) {
      const next = from + hop, want = Math.round(out * speed), low = Math.max(0, want - reach), high = Math.min(frames - 1, want + reach);
      let best = want, score = -Infinity;
      for (let p = low; p <= high; p += 4) { const v = alike(next, p, 4); if (v > score) { score = v; best = p; } }
      score = -Infinity;
      for (let p = Math.max(low, best - 3), end = Math.min(high, best + 3), at = best; p <= end; p++) { const v = alike(next, p, 2); if (v > score) { score = v; at = p; } if (p === end) best = at; }
      from = best;
    }
    for (let i = 0; i < size && from + i < frames; i++) {
      const w = shape[i]!;
      weight[out + i]! += w;
      for (let k = 0; k < c; k++) sum[(out + i) * c + k]! += w * x[(from + i) * c + k]!;
    }
  }
  const y = new Int16Array(length * c);
  for (let i = 0; i < length; i++) { const w = weight[i]!; if (w > 1e-4) for (let k = 0; k < c; k++) y[i * c + k] = Math.max(-32768, Math.min(32767, Math.round(sum[i * c + k]! / w))); }
  return { rate, channels: c, samples: y };
}
