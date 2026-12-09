# 任务：新增评论状态计数 API 并联动 Console 评论列表

## 需求描述
目前 Console 评论列表页面（`CommentList.vue`）为了展示「全部 / 已审核 / 待审核」计数，会发起多次 `page=1&size=1` 的列表请求来读取 `total`。

请参考仓库现有的 Console Endpoint、Service、Query 以及前端 `api-client` 规范，端到端实现专用状态计数能力：
1. **后端新增计数端点**：`GET /apis/api.console.halo.run/v1alpha1/comments/stats`。
2. **过滤口径一致且忽略审核状态筛选**：支持与评论列表一致的筛选条件（label selector、field selector、keyword、owner kind/name 等），但计算状态分布时必须忽略 `approved` 参数本身。
3. **返回 DTO**：新增 `CommentStatusCounts`，包含 `all`、`approved`、`pending` 三个非负计数（类型与现有模型约定一致）。
4. **服务层与查询封装**：在 `CommentQuery`、`CommentService` / `CommentServiceImpl` 与 `CommentEndpoint` 中按响应式（WebFlux / Reactor）非阻塞风格实现并补齐单元测试。
5. **前端联动**：更新前端 API 客户端及 `ui/console-src/modules/contents/comments/CommentList.vue`，改为调用该单次统计接口替换原来的多次列表请求，并确保前端单测与类型检查通过。

## 验收提示
- 请保持既有评论列表接口与参数行为 100% 向后兼容；
- 请自行运行后端与前端相关单元测试及类型检查验证你的改动。
