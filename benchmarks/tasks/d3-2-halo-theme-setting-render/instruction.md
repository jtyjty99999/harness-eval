# 任务：修复主题尚未保存过配置时设置表单无法渲染的缺陷

## 故障现象
当用户打开一个全新安装、尚未保存过 `ConfigMap` 配置记录的主题设置页面（或预览弹窗）时，由于配置数据初始为空/未创建，主题设置表单区域不会正常渲染出来，用户无法填写并保存首次配置。

## 修复要求
1. 排查 `ui/console-src/modules/interface/themes/` 下主题设置与预览相关组件（`ThemeSetting.vue`、`ThemePreviewModal.vue` 等）对配置数据的空值判断与表单渲染条件。
2. 修复在没有已保存配置数据时表单仍能基于主题 setting schema 正常渲染并允许保存。
3. 补充/更新相关 Vitest 单元测试并保证 `pnpm -C ui typecheck` 通过。
