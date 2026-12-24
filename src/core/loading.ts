export type LoadPhase = "starting" | "weights" | "finishing";
export interface LoadProgress {
  phase: LoadPhase;
  /** Share (0..1) of the weights the engine says it has placed; null until it says so. */
  progress: number | null;
  loadedGiB: number | null;
  elapsedMs: number;
  /** Estimated time left, or null when there is nothing to base it on. */
  etaMs: number | null;
}

/** How the last load of a model went. */
export interface LoadProfile {
  startMs: number;
  weightsMs: number;
  finishMs: number;
  /** Share of weightsMs that had passed at 0%, 10% ... 100% of the weights. */
  curve: number[];
}

const WINDOW = 4000, STEPS = 10;

export function isProfile(p: any): p is LoadProfile {
  const ok = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0;
  return ok(p?.startMs) && ok(p?.weightsMs) && ok(p?.finishMs) && Array.isArray(p.curve) && p.curve.length === STEPS + 1 && p.curve.every(ok);
}

/**
 * Turns what an engine reports into a percentage and a time left. Weights are not read at a steady pace (VRAM, then
 * RAM, then disk), so the previous load of the same model gives the shape, and this load gives the speed.
 */
export class LoadTracker {
  private readonly began: number;
  private readonly past: LoadProfile | undefined;
  private weightsAt: number | null = null;
  private finishAt: number | null = null;
  private samples: { t: number; p: number }[] = [];
  private progress: number | null = null;
  private loadedGiB: number | null = null;

  constructor(now: number, past?: LoadProfile) { this.began = now; this.past = past; }

  sample(now: number, progress: number | null | undefined, loadedGiB?: number | null) {
    if (loadedGiB != null) this.loadedGiB = loadedGiB;
    if (progress == null || !Number.isFinite(progress)) return;
    const p = Math.min(1, Math.max(this.progress ?? 0, progress)); // a bar never goes back
    this.progress = p;
    if (p <= 0) return;
    if (this.weightsAt === null) {
      // The first report already covers some reading: count from the previous poll.
      this.weightsAt = now;
      this.samples.push({ t: now, p });
    } else if (p > this.samples.at(-1)!.p) this.samples.push({ t: now, p });
    if (p >= 0.99) this.finishAt ??= now; // some engines stop at 99% until they are ready
  }

  private weightsLeft(now: number): number | null {
    const p = this.progress!, spent = now - this.weightsAt!, past = this.past;
    if (past && past.weightsMs > 0) {
      const i = Math.min(STEPS - 1, Math.floor(p * STEPS)), a = past.curve[i]!, b = past.curve[i + 1]!;
      const share = Math.min(1, a + (b - a) * (p * STEPS - i));
      const measured = share > 0 ? spent / share : past.weightsMs;
      const trust = Math.min(1, share / 0.25); // early on, a small error in the share would swing the total
      return Math.max(0, (past.weightsMs * (1 - trust) + measured * trust) * (1 - share));
    }
    // The latest seconds count most; time without progress counts too, so a stall makes the estimate grow.
    const from = this.samples.findLast((s) => now - s.t >= WINDOW) ?? this.samples[0]!;
    const span = now - from.t, moved = p - from.p;
    return span < 1500 || moved <= 0 ? null : ((1 - p) * span) / moved;
  }

  snapshot(now: number): LoadProgress {
    const phase: LoadPhase = this.finishAt !== null ? "finishing" : this.weightsAt !== null ? "weights" : "starting";
    const past = this.past;
    let eta: number | null;
    if (phase === "starting") eta = past ? past.startMs + past.weightsMs + past.finishMs - (now - this.began) : null;
    else if (past && !past.weightsMs) eta = past.startMs - (now - this.began); // only the total is known
    else if (phase === "weights") { eta = this.weightsLeft(now); if (eta !== null) eta += past?.finishMs ?? 0; }
    else eta = past ? past.finishMs - (now - this.finishAt!) : null;
    return { phase, progress: this.progress, loadedGiB: this.loadedGiB, elapsedMs: now - this.began, etaMs: eta !== null && eta > 0 ? Math.round(eta) : null };
  }

  /** The record of a finished load. An engine that says little about its progress still took a known time. */
  finish(now: number): LoadProfile {
    const end = this.finishAt ?? now, weightsMs = end - (this.weightsAt ?? end);
    if (this.weightsAt === null || this.samples.length < 5 || weightsMs <= 0)
      return { startMs: now - this.began, weightsMs: 0, finishMs: 0, curve: Array.from({ length: STEPS + 1 }, (_, i) => i / STEPS) };
    const points = [{ t: this.weightsAt, p: 0 }, ...this.samples, { t: end, p: 1 }];
    const curve = Array.from({ length: STEPS + 1 }, (_, i) => {
      const p = i / STEPS, k = Math.max(1, points.findIndex((s) => s.p >= p)), a = points[k - 1]!, b = points[k]!;
      const t = b.p > a.p ? a.t + (b.t - a.t) * Math.max(0, (p - a.p) / (b.p - a.p)) : b.t;
      return Math.min(1, (t - this.weightsAt!) / weightsMs);
    });
    curve[STEPS] = 1;
    return { startMs: this.weightsAt - this.began, weightsMs, finishMs: now - end, curve };
  }
}
