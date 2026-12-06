# AGENTS.md

## 结构与合同
- `server/`：视频业务 FastAPI 后端；`plugins/video/`：运行时视频工具插件包；`web/`：React 前端；`render/`：成片渲染服务；`runtime/`：由 `runtime.ref` 检出的运行时依赖。
- 改后端 HTTP 接口后在根目录跑 `make contract-sync` 同步 `contract/openapi.json` 与 `web/src/shared/api/generated/`，禁止手改生成物。
- 前端设计 Token 唯一事实源为 [base.css](web/src/app/base.css) 与 [globals.css](web/src/app/globals.css)（开发期画廊见 `web/design-system.html`），由 `cd web && pnpm lint:design` 校验。

## 本地验证与安全底线
- Python：`make lint`、`make format-check`、`make typecheck`、`make tach` 及改动相关的 `pytest`；前端：`cd web && pnpm ci:static && pnpm typecheck` 及相关 `vitest`；渲染：`cd render && pnpm lint && pnpm typecheck && pnpm test`。
- 严禁自行设置 `ALLOW_FULL_TEST=1` 或 `CI` 绕过本地测试限流锁；`TEST_DATABASE_URL` 严禁指向真实业务库；SSO / PMS 登录改动须本地走通真实回调。
- 主目录常驻 `main`，日常改动在 `.claude/worktrees/<任务名>` 进行；打 `vX.Y.Z` 发版标签须先获开发者确认。

## 静态检查覆盖不到的底线不变量
1. **可见性与客户端幂等 ID**：无权查看的私有资源及跨用户客户端 ID 冲突一律返回 `404`（绝不暴露存在性或返回他人记录，治理者创建时撞他人 ID 亦返回 `404`）；可见但无权修改返回 `403`。
2. **双主体鉴权**：请求携带 `Authorization: Bearer` 时只验 API Key，失败返回 `401`，绝不回退 Cookie；API Key 权限不随用户角色膨胀。
3. **媒体地址「提交时校验，读取时直取」**：提交类入口/工具通过 `require_media` 校验可达性与类型（`ModelRetry` 按位置报错、不回显 URL）；读取/回读已存工作区文件时不预检未改动地址。
4. **付费生成不自动重试**：上游付费任务一旦提交或状态不明（`submitting`）直接标失败，绝不自动重投。
5. **书面语与命名**：界面文案、工具 docstring 与报错使用简洁书面中文（禁用「你/您」和感叹号，`final-cut` 固定小写带连字符且与中文间留空格）。
