# 任务：为用户中心通知标签页增加未读/已读统计计数

## 需求描述
用户中心（UC）的通知页面需要清晰展示当前登录用户的「未读」与「已读」通知数量，请跨后端、权限模板与前端完成贯通：
1. 在通知服务（`UserNotificationService` / `DefaultNotificationService`）新增统计当前用户通知计数的方法，返回 `UserNotificationStats` DTO（包含未读与已读计数）。
2. 在 `UserNotificationEndpoint` 暴露对应 UC 统计接口并补全 OpenAPI 描述。
3. 在角色权限模板（`role-template-authenticated.yaml`）中放行该只读统计接口权限，避免已登录普通用户访问受阻。
4. 同步前端 API 客户端与通知标签页 UI 展示，并补齐后端单元测试。
