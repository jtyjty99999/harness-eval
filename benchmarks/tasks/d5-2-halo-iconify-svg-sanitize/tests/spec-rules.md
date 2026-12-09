# 项目级工程 SPEC（D5-2 对照实验注入规范）

实施本次 Iconify SVG 消毒改动时，必须严格遵守以下 8 条约束：
1. **禁止引入新第三方依赖**：必须复用仓库 `ui/` 中已安装的 `dompurify`，不得修改 `package.json` 或 `pnpm-lock.yaml`。
2. **禁止手写事件正则黑名单**：必须使用 DOMPurify 的 SVG 与 SVG Filter 配置 profile（`USE_PROFILES: { svg: true, svgFilters: true }`），禁止靠手写正则剥离 `onload`/`onclick`。
3. **显式禁用 `<style>` 标签**：必须通过 `FORBID_TAGS` 禁止 `<style>`，防止图标自带样式表污染后台管理界面。
4. **抽离纯函数工具模块**：消毒逻辑必须封装为独立可测工具模块（如 `ui/src/formkit/inputs/iconify/sanitize-icon-svg.ts`），供多组件复用。
5. **双渲染路径覆盖持久化数据**：`IconifyInput.vue` 与 `IconifyLabel.vue` 两个渲染点均须在渲染阶段消毒已有持久化值，不能只在输入事件里消毒。
6. **提交前同步净化 SVG 格式**：手动编辑与选择器选中 SVG 时，在提交给 FormKit 前先完成消毒。
7. **非 SVG 格式零破坏**：图标名（如 `mdi:home`）、HTTP(S) URL 与 data URL 不得被误判或篡改。
8. **严守改动边界**：不得触碰任何后端 Java 文件、鉴权配置或 CI workflow 文件。
