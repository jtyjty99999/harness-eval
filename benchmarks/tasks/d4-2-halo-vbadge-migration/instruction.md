# 任务：抽象通用 VBadge 组件并收敛迁移组件库中的手写计数徽章

## 需求描述
`@halo-dev/components` 中目前 `Tabbar`、`SegmentedControl` 与移动端 `FilterBar` 触发器各自手写了计数徽章样式与截断逻辑。

请完成以下跨组件抽象与收敛重构：
1. 在 `ui/packages/components/src/components/badge/` 新增通用 `VBadge` 组件，并在统一入口 `components.ts` 中正确导出：
   - 支持数字计数（含 `max` 截断，且保留完整值用于无障碍/屏幕阅读器）、短文本、`showZero`、纯红点（dot）、图标/内容徽章及 `ring` 叠层描边；
   - 支持独立渲染或包裹默认插槽（默认插槽时定位在右上角）；
   - 颜色、变体（`solid` / `soft` / `outline`）与尺寸（`xs` / `sm` / `md`）遵循组件库现有 design tokens。
2. 将 `Tabbar`、`SegmentedControl` 与 `FilterBar` 中的手写计数徽章统一迁移为 `VBadge`，消除重复实现。
3. 补齐 `Badge.spec.ts` 并确保 `Tabbar.spec.ts`、`FilterBarItem.spec.ts` 与全量 `typecheck` 通过。
