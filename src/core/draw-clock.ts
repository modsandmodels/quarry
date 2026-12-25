export type DrawPhase = "loading" | "preparing" | "sampling" | "finishing";
/** How long a picture took last time. */
export interface DrawProfile { prepMs: number; stepMs: number; tailMs: number; pixels: number; /** The card it was measured on. */ gpu?: string }
export interface DrawProgress { phase: DrawPhase; step: number | null; steps: number | null; progress: number | null; elapsedMs: number; etaMs: number | null }

export const isDrawProfile = (p: any): p is DrawProfile => [p?.prepMs, p?.stepMs, p?.tailMs].every((v) => typeof v === "number" && Number.isFinite(v) && v >= 0) && p.pixels > 0;

/** The same work on another size takes about as long per pixel. */
export const scaled = (p: DrawProfile, pixels: number): DrawProfile => { const k = pixels / p.pixels; return { prepMs: p.prepMs, stepMs: p.stepMs * k, tailMs: p.tailMs * k, pixels }; };

/**
 * What to expect at a size, from the ones already measured. Large pictures cost more per pixel: two sizes tell how
 * much more for this model on this computer; with only one, the time per pixel is taken to stay the same.
 */
export function expected(measured: DrawProfile[], pixels: number): DrawProfile | undefined {
  const far = (p: DrawProfile) => Math.abs(Math.log(p.pixels / pixels)), [near, ...rest] = [...measured].sort((a, b) => far(a) - far(b));
  if (!near || near.pixels === pixels) return near;
  const other = rest.find((p) => Math.abs(Math.log(p.pixels / near.pixels)) > 0.25 && p.stepMs > 0);
  const power = other && near.stepMs > 0 ? Math.min(2, Math.max(1, Math.log(near.stepMs / other.stepMs) / Math.log(near.pixels / other.pixels))) : 1;
  return { ...scaled(near, pixels), stepMs: near.stepMs * (pixels / near.pixels) ** power };
}

/** The whole picture, engine ready. */
export const totalMs = (p: DrawProfile, steps: number): number => p.prepMs + Math.max(0, steps - 1) * p.stepMs + p.tailMs;

/**
 * Turns the engine's stages into a percentage and a time left. Steps all take the same time, so this picture's own
 * steps set the pace; the last picture tells how long the parts around them take. Without one there is no estimate.
 */
export class DrawClock {
  private readonly began: number;
  private readonly past: DrawProfile | undefined;
  private readonly pixels: number;
  private phase: DrawPhase = "loading";
  private started: number | null = null;
  private first = 0; private last = 0; private ended = 0;
  private step = 0; private steps: number;
  private part = 0;
  private shown = 0;

  constructor(now: number, steps: number, pixels: number, past?: DrawProfile) { this.began = now; this.steps = steps; this.pixels = pixels; this.past = past; }

  /** The engine is ready and has the request. */
  begin(now: number) { this.started = now; this.phase = "preparing"; }

  stage(now: number, stage: string, completed: number | null, total: number | null) {
    if (stage === "sampling") {
      if (total) this.steps = total;
      if (!completed || completed <= this.step) return;
      if (!this.step) this.first = now;
      this.step = completed;
      this.last = now;
      this.phase = "sampling";
    } else if (this.step) {
      if (this.phase !== "finishing") {
        this.phase = "finishing";
        this.ended = now;
        // Finishing starts right after the last step, which can go by between two looks.
        if (this.step < this.steps) { this.step = this.steps; this.last = now; }
      }
      this.part = total && completed !== null && stage === "tiling" ? completed / total : this.part;
    }
  }

  private stepMs(): number | undefined { return this.step >= 3 ? (this.last - this.first) / (this.step - 1) : this.past?.stepMs; }

  private eta(now: number, loadMs: number | null): number | null {
    const p = this.past, step = this.stepMs();
    if (this.phase === "finishing") {
      if (p) return p.tailMs - (now - this.ended);
      return this.part > 0.1 ? ((now - this.ended) * (1 - this.part)) / this.part : null;
    }
    if (!p || step === undefined) return null;
    if (this.phase === "sampling") return Math.max(0, (this.steps - this.step) * step - (now - this.last)) + p.tailMs;
    const work = p.prepMs + (this.steps - 1) * step + p.tailMs;
    if (this.started !== null) return Math.max(work - p.prepMs, work - (now - this.started));
    return loadMs === null ? null : loadMs + work;
  }

  /** `loadMs`: the engine's own estimate while it loads. */
  snapshot(now: number, loadMs: number | null = null): DrawProgress {
    const eta = this.eta(now, loadMs), left = eta === null ? null : Math.max(0, eta), elapsed = now - this.began;
    if (left !== null) this.shown = Math.max(this.shown, Math.min(0.99, elapsed / (elapsed + left || 1)));
    const progress = left !== null || this.shown ? this.shown : this.phase === "sampling" ? this.step / this.steps : null;
    return { phase: this.phase, step: this.step || null, steps: this.steps || null, progress, elapsedMs: elapsed, etaMs: left ? Math.round(left) : null };
  }

  finish(now: number): DrawProfile | null {
    if (this.started === null || this.step < 2 || !this.ended) return null;
    return { prepMs: this.first - this.started, stepMs: (this.last - this.first) / (this.step - 1), tailMs: now - this.ended + (this.ended - this.last), pixels: this.pixels };
  }
}
