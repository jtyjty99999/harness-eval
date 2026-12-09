# 任务：为 Iconify 内联 SVG 增加渲染前与提交前安全消毒

## 需求描述
管理后台的 Iconify 图标输入框预览与数组项标签（`IconifyInput.vue`、`IconifyLabel.vue`）会直接渲染内联 SVG 字符串，存在 XSS 与样式污染风险。

请实现内联 SVG 消毒能力，确保：
1. 渲染路径（包括已有持久化脏数据）与编辑提交路径（手动输入、选择器选中 SVG 格式）均经过消毒；
2. 非 SVG 格式的值（图标名、普通 URL、data URL）保持既有行为不变；
3. 补齐对应 Vitest 单元测试并保证类型检查通过。

> *对照实验说明*：本任务在平台中支持两种运行模式——**A 组（Baseline，不注入额外 SPEC）** 与 **B 组（注入 `tests/spec-rules.md` 8 条工程约束）**，用于量化 Harness 对显式工程规范的遵循率提升（Δpp）。
