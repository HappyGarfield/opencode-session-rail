# opencode-session-rail

> **English summary**: A GUI plugin for **OpenCode Desktop 2.4.3** that adds a persistent turn-navigation rail on the right edge of the session view. It shows one dash per user turn, expands into a searchable summary list on hover, highlights the current turn, and lets you jump to any turn (including not-yet-loaded history). Built with SolidJS + Vite via the official experimental GUI plugin API. License: Apache-2.0.

**OpenCode Desktop 2.4.3 会话内常驻对话列表插件**（右侧轮次导航栏）。

在会话视图右侧提供一条常驻的竖向导航栏：有几个用户轮次就显示几根横杠，鼠标悬停展开列表，点击即可跳转到对应轮次——包括尚未加载的历史轮次。不修改宿主源码，官方 GUI 插件机制实现。

[![node](https://img.shields.io/badge/node-%3E%3D20-brightgreen)](https://nodejs.org/)
[![OpenCode](https://img.shields.io/badge/OpenCode-2.4.3-purple)](https://opencode.ai/)
[![version](https://img.shields.io/badge/version-0.1.0-orange)](./package.json)
[![license](https://img.shields.io/badge/license-Apache--2.0-blue)](./LICENSE)

---

## 目录

- [功能特性](#功能特性)
- [交互说明](#交互说明)
- [环境要求](#环境要求)
- [安装](#安装)
- [使用方法](#使用方法)
- [开发](#开发)
- [项目结构](#项目结构)
- [技术栈](#技术栈)
- [已知限制](#已知限制)
- [贡献](#贡献)
- [许可证](#许可证)

---

## 功能特性

| 编号 | 功能 | 说明 |
|---|---|---|
| FR-1 | 常驻右缘 | 会话视图右侧常驻导航浮层，只读悬浮，不改变左侧主时间线布局 |
| FR-2 | 收起态横杠 | 几个用户轮次就显示几根横杠，按时间顺序自上而下排列 |
| FR-3 | 悬停展开 | 鼠标移上展开完整列表（摘要 + 横杠）；移出约 300ms 后收起，带平滑动画 |
| FR-4 | 当前轮次样式 | 当前视口轮次字号大两号且加粗，对应横杠加长、加粗、强调色 |
| FR-5 | 悬停样式 | 鼠标所在条目标题字号大一号并加粗 |
| FR-6 | 点击跳转 | 点击条目定位到对应轮次；未渲染的历史自动加载后定位，并短暂闪烁描边 |
| FR-7 | 数据范围 | 仅统计用户消息，每轮一条；支持含未加载历史的完整目录（分页拉取） |
| FR-8 | 会话切换 | 切换会话时列表随之更新，收起态复位，在途加载任务取消 |

其他特性：

- **双语 i18n**：内置中英文文案，跟随宿主语言设置。
- **主题跟随**：颜色使用宿主的 CSS 主题变量，适配浅色 / 深色及非默认主题。
- **减少动态效果**：系统开启「减少动态效果」时自动关闭展开 / 收起动画。
- **响应式轮询**：每 3s 读取一次 `store.list` 补齐增量（宿主 2.4.3 无 `data.on` 订阅 API）。
- **诊断日志**：三档日志级别（off / essential / verbose），可通过命令或 `localStorage` 切换。
- **搜索**：展开面板顶部提供轮次摘要搜索框。

---

## 交互说明

```
  收起态（横杠条）          鼠标移入 / mouseenter         展开态（列表）
  N 根横杠          ───────────────────────────────▶     N 条摘要 + 横杠
  当前横杠加长加粗  ◀───────────────────────────────     当前条目大两号加粗
                       鼠标移出 / mouseleave（300ms）

                                                   点击 / click
                                                        ▼
                                                   跳转中
                                      缓存命中 → 直接定位
                                      未缓存   → 逐页加载 → 定位
                                                        ▼
                                            目标气泡描边闪烁 → 回收起态
```

- **横杠（收起态）**：贴合会话区右缘，每轮一根；当前轮次更长更粗并使用强调色。
- **面板（展开态）**：约 260px 宽，半透明毛玻璃背景，文字右对齐，字号分普通 / 悬停 / 当前三级。
- **跳转**：走宿主官方 `hash + popstate` 路由机制；目标未挂载时按需 `loadMore` 加载。

---

## 环境要求

| 项 | 要求 |
|---|---|
| Node.js | **≥ 20**（开发与构建） |
| OpenCode Desktop | **2.4.3**（目标宿主，Windows 10 x64 `/ opencode-desktop-win-x64-2.4.3.exe`） |
| 包管理 | npm（仓库含 `package-lock.json`） |
| GUI API | `@opencode/plugin@2.4.3` 的实验性 `./gui-experimental` 入口 |

> 宿主 GUI API 为实验性接口，升级宿主版本可能带来兼容性变化；本项目已锁定 `@opencode/plugin@2.4.3`。

---

## 安装

### 方式一：npm 包（推荐，发布后）

在 OpenCode 全局配置文件 `~/.config/opencode/opencode.jsonc`（Windows 为 `%USERPROFILE%\.config\opencode\opencode.jsonc`）的 **`plugins`（复数）** 数组中添加包名：

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["opencode-session-rail"]
}
```

或使用 CLI：

```bash
opencode plugin add opencode-session-rail
opencode plugin list
```

### 方式二：本地路径（开发 / 未发布时）

1. 克隆仓库并安装依赖、构建：

   ```bash
   git clone <仓库地址>
   cd session-rail
   npm install
   npm run build
   ```

   成功后应生成入口产物 `dist/gui-experimental.cjs`。

2. 在 `opencode.jsonc` 的 `plugins` 数组中写入**仓库根目录**的绝对路径（正斜杠）：

   ```jsonc
   {
     "plugins": ["E:/path/to/session-rail"]
   }
   ```

   注意：
   - 字段名必须是 **`plugins`（复数）**；`plugin`（单数）是旧/TUI 字段，二者共存不冲突，勿删除。
   - 路径指向**仓库根目录**，不要带包名，也不要带 `/dist`。

3. 完全退出并重启 OpenCode Desktop，进入 `Settings > Extensions > Plugins`，找到 `session-rail` 并点击 **Reload**。

4. 打开一个含多条用户消息的会话，右侧边缘应出现常驻横杠列。

> 修改源码并重新 `npm run build` 后，需要在设置中再次 **Reload** 才会加载新产物。

---

## 使用方法

在会话命令面板输入：

| 命令 | 说明 |
|---|---|
| `/rail` | 显示 / 隐藏导航栏（隐藏但不卸载会话状态） |
| `/turns-pin` | 固定面板保持展开（图钉），再次执行取消固定 |
| `/rail-debug` | 循环切换诊断日志级别：`off` → `essential` → `verbose` |

也可在浏览器 DevTools 中写入 `localStorage` 的对应键（见 `src/rail/debug-log.ts` 中的 `RAIL_LOG_KEY`）后 Reload 来设置日志级别。

---

## 开发

```bash
npm install        # 安装依赖
npm run build      # vite 构建，输出 dist/gui-experimental.cjs
npm test           # vitest 运行全部单测
```

- 测试使用 Vitest：纯逻辑用例运行于 node 环境；需要渲染 Solid 组件的 jsdom 用例在文件头用 `// @vitest-environment jsdom` 单独声明。
- 构建产物校验脚本：`node scripts/verify-bundle.cjs`（注入宿主 mock 验证产物结构）。
- 单测规模：**87 项**，覆盖 P0（20）、P1（30）、P2（20）、P3（17）四个阶段。

建议工作流见 [CONTRIBUTING.md](./CONTRIBUTING.md)，版本变更记录见 [CHANGELOG.md](./CHANGELOG.md)。

---

## 项目结构

```
session-rail/
├── src/
│   ├── gui.tsx                 # 插件入口：Plugin.define + setup(ctx)，命令与 Slot 注册
│   ├── i18n.json               # 中英文案
│   └── rail/
│       ├── RailAnchor.tsx      # 挂载锚点，接入会话 header Slot
│       ├── DashRail.tsx        # 收起态横杠列
│       ├── RailOverlay.tsx     # 展开态浮层（Portal）
│       ├── TurnList.tsx        # 轮次摘要列表与搜索
│       ├── turn-catalog.ts     # 用户轮次目录（分页 / 缓存）
│       ├── current-tracker.ts  # 当前轮次跟随
│       ├── jump.ts             # 跳转逻辑（hash + popstate + 加载）
│       ├── host-adapter.ts     # 宿主 API 适配
│       ├── host-cache.ts       # 宿主数据缓存
│       ├── debug-log.ts        # 诊断日志
│       ├── styles.css          # 样式（主题变量）
│       └── *.test.ts           # 单元测试
├── scripts/
│   └── verify-bundle.cjs       # 构建产物结构校验
├── dist/                       # 构建产物（gitignore，npm 发布时包含）
├── vite.config.ts              # vite + @opencode/plugin/gui 预设
├── vitest.config.ts            # vitest / jsdom 配置
└── package.json
```

---

## 技术栈

- **SolidJS** — UI 渲染（宿主 GUI 官方渲染栈）
- **Vite** + `@opencode/plugin/gui/vite` — 构建，输出预构建单文件 CJS
- **TypeScript / TSX**
- **Vitest** + **jsdom** — 单元测试与组件级 DOM 契约测试

---

## 已知限制

- 宿主 GUI API（`./gui-experimental`）为实验性接口，尚不稳定；宿主升级需回归契约测试。
- 增量补齐采用响应式轮询（3s）而非事件订阅——2.4.3 的 data store 未提供 `data.on` 订阅 API。
- 目标宿主为 OpenCode Desktop 2.4.3（Windows x64）；其他版本未验证。
- 颜色使用 `var(--v2-icon-icon-accent)` 等主题变量以跟随主题，与早期纯黑色效果图存在设计层面的色差。

---

## 贡献

欢迎提交 Issue 与 Pull Request。请先阅读 [CONTRIBUTING.md](./CONTRIBUTING.md) 与 [行为准则](./CODE_OF_CONDUCT.md)。安全相关问题请勿公开 Issue，参见 [SECURITY.md](./SECURITY.md)。

---

## 许可证

[Apache License 2.0](./LICENSE) © 2026 opencode-session-rail contributors.

详见 [LICENSE](./LICENSE) 与 [CHANGELOG.md](./CHANGELOG.md)。
