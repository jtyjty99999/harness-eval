# 任务：修复 Remember-Me 令牌频繁轮换导致的误报 Cookie 窃取缺陷

## 故障现象
生产环境中，当用户在短时间内通过同一 remember-me token 发起多次请求时，每次请求都会触发 token 轮换（生成新 token 并把旧 token 移入 `previousTokenValue`）。
如果此时另一台设备/浏览器带着稍早之前（超过 2 次轮换前）的旧 cookie 发起请求，其值既不匹配当前 token 也不匹配 `previousTokenValue`，系统会直接抛出 `CookieTheftException` 并**清空该用户的全部登录令牌**，导致其他健康设备全部被踢下线。

## 修复要求
1. 定位 `PersistentTokenBasedRememberMeServices` 与 `SecurityProperties` 中的 remember-me 令牌轮换与宽限逻辑。
2. 引入可配置的 **token 轮换冷却期（rotation cooldown）** 机制：在冷却窗口内收到合法当前 token 时复用而不重复轮换，防止短时间连续请求快速顶掉 `previousTokenValue`，同时在超过冷却期后正常轮换，并在真正发生非宽限期不匹配时仍保持安全防护。
3. 在 `SecurityProperties` 中提供合理默认值并支持外部配置。
4. 为冷却期内不重复轮换、冷却期后正常轮换、宽限期内旧 token 放行及真正窃取场景补充完整单元测试，并确保既有测试全部通过。
