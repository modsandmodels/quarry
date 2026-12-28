import plugin from "@opencode/plugin"
import ui from "@opencode/ui"
import { eta, gib, pill, rows, type Status } from "./format"

const PROVIDER = "quarry"

export default plugin.defineWindow((ctx) => {
  const Http = ctx.GetService("Http")
  const Composer = ctx.GetService("Composer")
  const Layout = ctx.GetService("Layout")
  const I18n = ctx.GetService("I18n")
  const changed = ctx.CreateSignal()
  const t = (key: string) => I18n.T(key)
  const port = typeof ctx.options.port === "number" ? ctx.options.port : 7411
  const url = `http://127.0.0.1:${port}/api/status`

  let status: Status | null = null
  let seen = ""

  task.spawn(async () => {
    for (;;) {
      let next: Status | null = null
      try {
        const res = await Http.FetchAsync<Status>({ url, timeout: 3 })
        if (res.ok && res.json && (res.json as any).version === 1) next = res.json
      } catch (_) {
        next = null
      }
      const text = JSON.stringify(next)
      if (text !== seen) {
        seen = text
        status = next
        changed.Fire()
      }
      // Quick while the model works, quiet otherwise.
      await task.wait(next && (next.inFlight > 0 || next.status === "loading") ? 0.7 : 3)
    }
  })

  const meter = (label: string, used: number, total: number) =>
    ui.col({ gap: 4, w: "full" }, [
      ui.row({ w: "full" }, [ui.text(label, { size: 12, color: "text-weak" }), ui.spacer(), ui.text(`${gib(used)} / ${gib(total)} GiB`, { size: 12, tabular: true })]),
      ui.progressBar({ value: used, max: total, height: 4, tone: used / total > 0.9 ? "warning" : "neutral", label }),
    ])

  function content() {
    const s = status
    if (!s) return ui.col({ gap: 4, pad: 12 }, [ui.text(t("offline"), { weight: "semibold" }), ui.text(t("offlineHint"), { size: 12, color: "text-weak", wrap: true })])
    const meters = [
      ...s.system.gpus.flatMap((g, i) => (g.usedMiB === null ? [] : [meter(s.system.gpus.length > 1 ? `${t("vram")} ${i + 1}` : t("vram"), g.usedMiB, g.totalMiB)])),
      meter(t("ram"), s.system.ram.usedMiB, s.system.ram.totalMiB),
    ]
    if (s.status === "idle" || !s.model)
      return ui.col({ gap: 12, pad: 12, w: "full" }, [ui.text(t("idle"), { weight: "semibold" }), ui.text(t("idleHint"), { size: 12, color: "text-weak", wrap: true }), ...meters])
    const state = s.status === "ready" && s.inFlight > 0 ? "busy" : s.status
    return ui.col({ gap: 12, pad: 12, w: "full" }, [
      ui.col({ gap: 2, w: "full" }, [
        ui.text(s.model.name, { weight: "semibold", truncate: true }),
        ui.text(`${t(state)}${s.status === "loading" && s.progress !== null ? ` ${Math.floor(s.progress * 100)}%` : ""}${eta(s) ? ` · ~${eta(s)}` : ""}${s.backend ? ` · ${s.backend.name}` : ""}`, { size: 12, color: "text-weak" }),
      ]),
      s.status === "loading" ? ui.progressBar({ value: s.progress ?? undefined, max: 1, indeterminate: s.progress === null, height: 4, label: t("loading") }) : null,
      s.error ? ui.text(s.error, { size: 12, color: "status-danger", wrap: true, selectable: true }) : null,
      s.warning ? ui.text(s.warning, { size: 12, color: "status-warning", wrap: true }) : null,
      ...(s.status === "ready"
        ? rows(s, t).map((r) => ui.row({ w: "full" }, [ui.text(r.label, { size: 12, color: "text-weak" }), ui.spacer(), ui.text(r.value, { size: 12, tabular: true, color: r.known ? "text-base" : "text-weak" })]))
        : []),
      ui.divider(),
      ...meters,
    ])
  }

  ctx.AddPanel({
    id: "metrics",
    title: "Quarry",
    icon: "quarry-metrics:quarry",
    width: 320,
    render: (view) => view.Memo("panel", changed.Version(), content),
  })

  ctx.AddComposerPill({
    id: "speed",
    show: () => {
      changed.Version()
      const model = Composer.Model()
      if (!status || !model || model.providerId !== PROVIDER) return null
      return { label: pill(status, t), icon: "quarry-metrics:quarry", title: "Quarry" }
    },
    renderMenu: (view) => view.Memo("menu", changed.Version(), content),
  })

  ctx.AddCommand({ id: "toggle", title: t("toggle"), slash: { name: "quarry" }, run: () => Layout.TogglePanel("metrics") })
})
