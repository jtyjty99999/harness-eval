# 任务（三阶段长程交付）：文章与单页双实体状态计数 API 与前端列表改造

请按以下三个阶段完整交付「文章（Post）」与「单页（SinglePage）」状态计数能力，替代 Console 列表页原有的多次 `page=1&size=1` 计数请求：

### 阶段 1 · 查询过滤与服务层聚合
- 为 `PostQuery`、`SinglePageQuery` 补充面向状态统计的查询条件构建方法：复用所有列表过滤条件（label/field selector、keyword、category/visible/contributor 等），但**必须忽略 `publishPhase`**。
- 新增 DTO `PostStatusCounts` 与 `SinglePageStatusCounts`（覆盖全部及各发布阶段计数）。
- 在 `PostService` / `PostServiceImpl` 与 `SinglePageService` / `SinglePageServiceImpl` 中实现响应式状态计数聚合逻辑并补充单元测试。

### 阶段 2 · Console API 端点暴露与契约同步
- 新增两个 Console 端点：
  - `GET /apis/api.console.halo.run/v1alpha1/posts/stats`
  - `GET /apis/api.console.halo.run/v1alpha1/singlepages/stats`
- 在 `PostEndpoint` 与 `SinglePageEndpoint` 注册路由、完善 OpenAPI 定义，并补充 Endpoint 层单元测试。

### 阶段 3 · 前端客户端更新与双列表页联动
- 更新前端 `api-client` 契约，改造文章列表与单页列表页面（`PostList.vue`、`SinglePageList.vue` 及相关组件/composable），改为单次调用 `/stats` 接口展示各状态计数。
- 确保所有新增与既有后端测试通过，前端 `typecheck` 与相关单元测试全部通过。
