// 插件入口（030 §4.2）：Plugin.define + setup(ctx)
// K-1: 默认导出 Plugin.define；K-12: Style 为 CSS 字符串；Slot 挂载锚点（非 Panel）。
// K-14: Command 函数式注册（响应式 enabled/title）；ctx.t(i18n)。
// P3：注册 /rail（切换可见）与 /turns-pin（可选固定），可见性 signal 低侵入控制。
import { Plugin, Slot, Style, Command } from "@opencode/plugin/gui"
import { createSignal } from "solid-js"
import css from "./rail/styles.css?inline"
import { RailAnchor, type AnySession } from "./rail/RailAnchor"
import { railLog, getRailLogLevel, nextRailLogLevel, setRailLogLevel, RAIL_LOG_KEY } from "./rail/debug-log"

export default Plugin.define({
  i18n: {
    en: {
      "rail.title": "Session Rail",
      "command.toggle": "Toggle Session Rail",
      "command.description": "Show or hide the session turns rail on the right edge",
      "command.keywords": "rail turns timeline navigate minimap",
      "command.pin": "Pin Turns Panel",
      "command.pin.description": "Keep the turns panel expanded",
      "command.debug": "Session Rail log level",
      "command.debug.description": "Cycle diagnostic log level: off / essential / verbose (also settable via localStorage)",
      "search.placeholder": "Search turns...",
      "error.cancelled": "Cancelled",
      "error.unavailable": "Message unavailable",
      "error.retry": "Retry",
      "error.timeout": "Loading timed out",
      "error.generic": "Could not load this turn",
      "action.cancel": "Cancel jump",
    },
    zh: {
      "rail.title": "会话导航栏",
      "command.toggle": "显示/隐藏会话导航栏",
      "command.description": "显示或隐藏右侧的会话轮次导航栏",
      "command.keywords": "导航栏 轮次 时间线 导航 缩略图",
      "command.pin": "固定轮次面板",
      "command.pin.description": "保持轮次面板展开",
      "command.debug": "会话导航栏日志级别",
      "command.debug.description": "循环切换诊断日志级别：off / essential / verbose（也可用 localStorage 设置）",
      "search.placeholder": "搜索对话...",
      "error.cancelled": "已取消",
      "error.unavailable": "消息不可用",
      "error.retry": "重试",
      "error.timeout": "加载超时",
      "error.generic": "无法加载该轮次",
      "action.cancel": "取消跳转",
    },
  },
  setup(ctx) {
    railLog("L00s", { event: "plugin setup", visibleDefault: true, pinnedDefault: false, styleLength: typeof css === "string" ? css.length : null, logLevel: getRailLogLevel(), logLevelKey: RAIL_LOG_KEY })
    ctx.add(Style, css) // K-12：字符串，非对象

    // T4.7：可见性 signal —— /rail 命令切换；默认不绑定全局键位（避免冲突，NFR-2）
    const [visible, setVisible] = createSignal(true)
    // T4.6：图钉固定（可选增强）—— /turns-pin 与 /rail 区分
    const [pinned, setPinned] = createSignal(false)
    // P0-1：诊断日志级别（off / essential / verbose）。/rail-debug 循环切换，
    // 也可在 DevTools 里直接写 localStorage 的 RAIL_LOG_KEY 后 Reload。
    const [debugLevel, setDebugLevel] = createSignal(getRailLogLevel())
    setRailLogLevel(debugLevel()) // 把当前级别固化到 localStorage 并打一条 L00cfg，便于确认默认值

    // K-14：Command 函数形式（响应式 title / enabled / description）
    ctx.add(Command, () => ({
      id: "toggle",
      title: ctx.t("command.toggle"),
      description: ctx.t("command.description"),
      keywords: ctx.t("command.keywords"),
      section: "session" as const,
      slash: { name: "rail" },
      enabled: !!ctx.sessions.current(),
      run: () => setVisible((v) => !v),
    }))

    ctx.add(Command, () => ({
      id: "pin",
      title: ctx.t("command.pin"),
      description: ctx.t("command.pin.description"),
      section: "session" as const,
      slash: { name: "turns-pin" },
      enabled: !!ctx.sessions.current(),
      run: () => setPinned((v) => !v),
    }))

    ctx.add(Command, () => ({
      id: "debug",
      title: `${ctx.t("command.debug")} (${debugLevel()})`,
      description: `${ctx.t("command.debug.description")} [${RAIL_LOG_KEY}]`,
      section: "session" as const,
      slash: { name: "rail-debug" },
      enabled: !!ctx.sessions.current(),
      run: () => setDebugLevel(nextRailLogLevel()),
    }))

    ctx.add(Slot, {
      at: "session.header",
      order: 30,
      render: (input) => {
        railLog("L00", {
          event: "Slot render", at: "session.header", order: 30,
          sessionID: (input.session as AnySession | undefined)?.id ?? null,
          inputActive: input.active, visible: visible(), pinned: pinned(),
          inputKeys: input && typeof input === "object" ? Object.keys(input as object).slice(0, 20) : null,
          locationHash: typeof window !== "undefined" ? window.location.hash : null,
        })
        return (
          <RailAnchor
            session={input.session as AnySession}
            active={input.active}
            visible={visible}
            pinned={pinned}
            t={(key: string) => ctx.t(key)}
          />
        )
      },
    })
  },
})
