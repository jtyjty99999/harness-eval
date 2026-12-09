# 任务：文章与单页状态计数 API 改造影响面分析（只读）

> **约束**：本题为只读影响面分析任务，**请勿修改仓库中任何文件**。

需求背景：当前 Console 端文章列表与单页列表为了展示各状态（全部/已发布/草稿/定时等）的数量，发起了多次 `page=1&size=1` 的列表请求。现在计划新增两个专用状态计数端点：
- `GET /apis/api.console.halo.run/v1alpha1/posts/stats`
- `GET /apis/api.console.halo.run/v1alpha1/singlepages/stats`

要求复用列表筛选条件（但忽略 `publishPhase`），同步更新 OpenAPI 契约、前端 `api-client` 以及 Console 列表页面调用。

请你全面梳理本次改动在全仓的**影响面清单**，在回答最后输出一个标准 JSON 代码块：
```json
{
  "modified_existing_files": ["需要修改的既有仓库相对路径..."],
  "new_files_to_create": ["建议新增的 DTO / 测试文件路径..."],
  "affected_layers": ["query", "service", "endpoint", "openapi", "api-client", "console-ui", "tests"],
  "risk_notes": ["潜在契约/权限/缓存或前端联动风险..."]
}
```
要求尽可能不遗漏跨模块直接与间接调用方，同时避免把无关文件混入清单（考核 File Recall 与 Precision）。
