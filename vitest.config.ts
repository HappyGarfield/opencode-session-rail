import { defineConfig } from "vitest/config"
import { fileURLToPath } from "node:url"
import solid from "vite-plugin-solid"

export default defineConfig({
  // client 模式：允许 jsdom 集成用例真实渲染 Solid 组件（Portal / template DOM API）。
  // 纯函数用例不依赖该模式，行为不变。
  plugins: [solid()],
  // vitest 默认解析 solid-js/web 到 node 条件的 server.js（DOM API 抛错），
  // 这里显式指向 browser 版 web.js，让组件级 jsdom 用例可用。
  resolve: {
    alias: [
      { find: /^solid-js$/, replacement: fileURLToPath(new URL("./node_modules/solid-js/dist/solid.js", import.meta.url)) },
      { find: /^solid-js\/web$/, replacement: fileURLToPath(new URL("./node_modules/solid-js/web/dist/web.js", import.meta.url)) },
    ],
  },
  test: {
    // 默认 node 环境（保留 file: 形式的 import.meta.url，源码契约用例依赖它）；
    // 需要渲染 TSX 组件的用例在文件头用 `// @vitest-environment jsdom` 单独指定。
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
})
