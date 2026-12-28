/** Turning Quarry's /api/status into text. No host services here, so it can be tested on its own. */
export type Status = {
  status: "idle" | "loading" | "ready" | "stopping" | "error"
  progress: number | null
  load?: { phase: string; progress: number | null; etaMs: number | null } | null
  error: string | null
  warning: string | null
  inFlight: number
  model: { id: string; name: string; moe: boolean | null } | null
  backend: { id: string; name: string; metrics: string[] } | null
  metrics: Record<string, any>
  system: {
    ram: { usedMiB: number; totalMiB: number }
    gpus: { name: string; usedMiB: number | null; totalMiB: number }[]
    engine: { ramMiB: number | null; vramMiB: number | null } | null
  }
}
export type Row = { label: string; value: string; known: boolean }
type T = (key: string) => string

const rate = (v: number) => `${v < 20 ? v.toFixed(1) : Math.round(v)} tok/s`
const percent = (v: number) => `${(v * 100).toFixed(1)}%`
export const gib = (mib: number) => (mib / 1024).toFixed(1)

export function rows(s: Status, t: T): Row[] {
  const row = (label: string, metric: string, value: unknown, format: (v: number) => string): Row => {
    if (typeof value === "number") return { label: t(label), value: format(value), known: true }
    const why = s.backend && s.backend.metrics.indexOf(metric) < 0 ? "unavailable" : metric.indexOf("expert") === 0 && s.model && s.model.moe === false ? "notMoe" : "waiting"
    return { label: t(label), value: t(why), known: false }
  }
  const m = s.metrics
  const live = m.live && m.live.busy && typeof m.live.decodeTps === "number" ? m.live.decodeTps : m.decodeTps
  const out = [
    row("prompt", "promptTps", m.promptTps, rate),
    row("decode", "decodeTps", live, rate),
    row("expertHit", "expertHit", m.expertHit, percent),
  ]
  // Secondary figures only when the engine measured them.
  if (typeof m.expertPcie === "number") out.push(row("expertPcie", "expertPcie", m.expertPcie, percent))
  if (typeof m.expertSsd === "number") out.push(row("expertSsd", "expertSsd", m.expertSsd, percent))
  if (typeof m.draftAccepted === "number") out.push(row("draftAccepted", "draftAccepted", m.draftAccepted, percent))
  const e = s.system.engine
  if (e && typeof e.ramMiB === "number") out.push({ label: t("engineRam"), value: `${gib(e.ramMiB)} GiB`, known: true })
  if (e && typeof e.vramMiB === "number") out.push({ label: t("engineVram"), value: `${gib(e.vramMiB)} GiB`, known: true })
  return out
}

/** Quarry's estimate of the time left, when it has one. */
export function eta(s: Status): string | null {
  if (!s.load || typeof s.load.etaMs !== "number") return null
  const sec = Math.max(1, Math.round(s.load.etaMs / 1000))
  return sec < 60 ? `${sec} s` : `${Math.floor(sec / 60)} min ${sec % 60} s`
}

export function pill(s: Status, t: T): string {
  if (s.status === "loading") {
    const left = eta(s)
    return [s.progress === null ? t("loading") : `${t("loading")} ${Math.floor(s.progress * 100)}%`, ...(left ? [`~${left}`] : [])].join(" · ")
  }
  if (s.status !== "ready") return t(s.status)
  const [, decode, hit] = rows(s, t)
  const parts = [decode, hit].filter((r) => r && r.known).map((r) => r!.value)
  return parts.length ? parts.join(" · ") : t(s.inFlight ? "busy" : "ready")
}
