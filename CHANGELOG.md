# 变更日志（Changelog）

本项目所有重要变更记录于此。格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循[语义化版本](https://semver.org/lang/zh-CN/)。

## [未发布]

### 计划中
- 实机证据补采与验证（GUI 交互、跳转、主题、性能等）。
- 宿主 GUI API 升级后的兼容性回归。

## [0.1.0] - 2026-12-09

首个版本，完成 P0 → P1 → P2 → P3 四阶段开发。

### Added（新增）
- 会话视图右侧常驻轮次导航栏：收起态横杠列（一轮一杠），当前轮次加长加粗高亮。
- 悬停展开摘要面板（约 260px），支持摘要文字右对齐与三级字号；移出 300ms 后收起。
- 轮次摘要搜索框。
- 点击跳转：缓存命中直接定位；未渲染历史逐页加载后定位，并对目标气泡短暂描边闪烁。
- 当前轮次随视口滚动高亮更新。
- 会话切换时列表更新、收起态复位、在途加载取消。
- 中英文双语 i18n，跟随宿主语言。
- 主题变量适配（浅色 / 深色 / 非默认主题）与「减少动态效果」支持。
- 命令：`/rail`（显示 / 隐藏）、`/turns-pin`（固定面板）、`/rail-debug`（日志级别循环）。
- 诊断日志三档（off / essential / verbose），支持命令与 `localStorage` 两种设置方式。
- 单元测试 87 项（P0 20 + P1 30 + P2 20 + P3 17），产物结构校验脚本 `scripts/verify-bundle.cjs`。

### Changed（变更）
- 增量补齐采用响应式轮询（3s）读取 `store.list`（宿主无 `data.on` 订阅 API）。
- 颜色使用 `var(--v2-icon-icon-accent)` 等主题变量以跟随主题，非硬编码。

### Notes（说明）
- 依赖锁定 `@opencode/plugin@2.4.3`；宿主 GUI API 为实验性接口。
- 目标宿主：OpenCode Desktop 2.4.3（Windows 10 x64）。

[未发布]: https://github.com/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/releases/tag/v0.1.0
