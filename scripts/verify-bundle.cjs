// T1.1 产物结构验证：注入宿主提供的 external 模块 mock，再 require 产物，
// 验证默认导出为 Plugin.define 返回的对象（与宿主环境加载方式一致）。
const Module = require("node:module")
const path = require("node:path")

const originalLoad = Module._load
Module._load = function (request, parent, isMain) {
  if (request === "@opencode/plugin/gui") {
    return {
      Plugin: { define: (obj) => obj },
      Style: Symbol("Style"),
      Slot: Symbol("Slot"),
      Command: Symbol("Command"),
    }
  }
  if (request === "solid-js") {
    return {
      createSignal: (v) => [() => v, () => {}],
      Show: Symbol("Show"),
      For: Symbol("For"),
      createEffect: () => {},
    }
  }
  if (request === "solid-js/web") {
    return {
      template: () => ({ firstChild: { firstChild: {}, nextSibling: {} } }),
      createComponent: () => ({}),
      insert: () => {},
      effect: () => {},
      delegateEvents: () => {},
      Portal: Symbol("Portal"),
    }
  }
  return originalLoad.apply(this, arguments)
}

const bundlePath = path.resolve(__dirname, "..", "dist", "gui-experimental.cjs")
const mod = require(bundlePath)

const checks = [
  ["默认导出为对象", typeof mod.default === "object" && mod.default !== null],
  ["默认导出含 setup 函数", typeof mod.default?.setup === "function"],
  ["默认导出含 i18n 字段", typeof mod.default?.i18n === "object"],
  ["导出键集合包含 default", Object.keys(mod).includes("default")],
]

let ok = true
for (const [name, pass] of checks) {
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}`)
  if (!pass) ok = false
}
console.log(`RESULT: ${ok ? "ALL PASS" : "FAILED"}`)
process.exit(ok ? 0 : 1)
