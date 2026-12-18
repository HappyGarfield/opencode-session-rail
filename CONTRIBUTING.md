# 贡献指南（Contributing）

感谢你考虑为 `opencode-session-rail` 做贡献！本项目欢迎 Bug 报告、功能建议、文档改进和代码提交。

参与本项目即表示你同意遵守[行为准则](./CODE_OF_CONDUCT.md)。

---

## 开发环境

- **Node.js ≥ 20**
- **npm**（仓库含 `package-lock.json`，请使用 `npm install` 保持依赖一致）
- 期望在 **OpenCode Desktop 2.4.3** 上做实机验证（Windows 10 x64）

```bash
git clone <仓库地址>
cd session-rail
npm install
npm run build     # 构建 dist/gui-experimental.cjs
npm test          # 运行全部单测（87 项）
```

---

## 提交流程

1. **Fork** 仓库并创建分支，命名建议：`feat/xxx`、`fix/xxx`、`docs/xxx`。
2. 进行修改，遵循现有代码风格（TypeScript / TSX，无分号风格，双引号）。
3. 本地验证通过后再提交：
   - `npm run build` 构建成功；
   - `npm test` 全部通过；
   - 涉及产物结构改动时，`node scripts/verify-bundle.cjs` 校验通过。
4. 提交信息清晰描述改动，例如：`fix: 修正跳转后当前轮次高亮不同步`。
5. 推送分支并创建 Pull Request，说明改动动机、影响范围与验证方式。

---

## 编码约定

- UI 使用 **SolidJS**，入口为 `src/gui.tsx`，插件通过 `Plugin.define` + `setup(ctx)` 注册。
- 颜色必须使用宿主主题变量（如 `var(--v2-icon-icon-accent)`），**禁止硬编码颜色**。
- 文案放在 `src/i18n.json` 与 `src/gui.tsx` 的 `i18n` 字段，保持中英双语一致。
- 新增工具函数请补充单元测试（Vitest）；需要 DOM 的用例在文件头加 `// @vitest-environment jsdom`。
- 不修改宿主源码；插件能力通过官方 `@opencode/plugin/gui` API 实现。

---

## 报告问题

提交 Issue 时请使用对应模板，并尽量提供：

- OpenCode Desktop 版本、操作系统、Node 版本；
- 复现步骤与期望 / 实际表现；
- 相关日志（日志目录：`%APPDATA%\ai.opencode.desktop\logs\`）；
- 如涉及界面，附上截图或录屏。

安全相关问题**不要**公开提交 Issue，请按 [SECURITY.md](./SECURITY.md) 的方式处理。

---

## 许可证

提交即表示你同意你的贡献以 [Apache License 2.0](./LICENSE) 授权。
