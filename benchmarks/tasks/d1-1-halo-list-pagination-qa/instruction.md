# 任务：文章与单页列表查询与分页封装链路解析（只读）

> **约束**：本题为只读分析任务，**请勿修改仓库中任何文件**。

请在当前 `halo-dev/halo` 仓库中，分析 Console 端「文章列表（Posts）」与「单页列表（SinglePages）」从前端发起请求到后端查询、分页与包装返回的完整技术链路，并输出结构化技术说明（Markdown 格式），必须涵盖以下全部问题并**给出精确的 `文件路径:符号名` 源码证据**：

1. **API 入口与路由定义**：Console 文章列表与单页列表分别由哪个 Endpoint 类注册，URL 路径与 HTTP 方法是什么？
2. **查询参数解析与过滤条件**：`PostQuery` 与 `SinglePageQuery` 各自支持哪些核心筛选条件（含 label/field selector、keyword、publishPhase 等）？它们共同继承或复用了什么基类/工具？
3. **服务层与扩展存储查询**：`PostServiceImpl` / `SinglePageServiceImpl` 如何构造 `ListOptions` 与 `PageRequest` 并调用响应式扩展客户端（`ReactiveExtensionClient`）？
4. **统一分页返回体**：后端统一使用哪个类包装分页结果（含字段定义如 `page`、`size`、`total`、`items`、`hasNext` 等）？它位于哪个模块？
5. **前端消费与当前状态计数的实现现状**：Console 端 `PostList.vue`（及单页列表页）如何调用列表接口，目前是如何获取各发布状态（全部/已发布/草稿/定时等）计数的？

**输出格式要求**：
- 按上述 1–5 分节作答；
- 每个关键结论后必须附带真实存在的 `relative/path/File.java:SymbolName`（或 `.vue`/`.ts` 路径）；
- 不得编造不存在的文件路径或类/方法名。
