# AGENTS.md

## 目录与合同
- `server/`：FastAPI 业务后端；`plugins/video/`：视频工具插件包；`web/`：React 前端；`render/`：成片渲染服务；`runtime/`：按 `runtime.ref` 检出的运行时依赖。
- 修改后端 HTTP 接口后，在根目录运行 `make contract-sync` 同步 `contract/openapi.json` 与 `web/src/shared/api/generated/`，禁止手改生成物。
- 前端设计 Token 唯一事实源是 [base.css](web/src/app/base.css) 与 [globals.css](web/src/app/globals.css)，修改后运行 `cd web && pnpm lint:design` 校验。

## 验证、安全与交付
- 本地验证：Python 跑 `make lint`、`make format-check`、`make typecheck`、`make tach` 及相关 `pytest`，改动 `server/src` 时必跑 `server/tests/unit/architecture`；前端跑 `cd web && pnpm ci:static && pnpm typecheck` 及相关 `vitest`；渲染跑 `cd render && pnpm lint && pnpm typecheck && pnpm test`。
- 安全底线：禁止设置 `ALLOW_FULL_TEST=1` 或 `CI` 绕过本地测试限流锁；`TEST_DATABASE_URL` 严禁指向真实业务库；改动 SSO / PMS 登录须在本地跑通真实回调；打 `vX.Y.Z` 发版标签前须经开发者确认。
- 交付流程：主目录保持在 `main`，改动一律在 `make wt-new NAME=<任务名>` 建的工作树进行；验证通过后推送分支、创建向 `main` 的 PR 并执行 `gh pr merge --auto --squash`（PR 创建后不要只改标题或正文，否则不重触发 `ci` 会卡住自动合并），合入后回主目录执行 `make wt-clean NAME=<任务名>`。

## 核心业务底线
1. **可见性与幂等 ID**：无权查看的私有资源与跨用户客户端 ID 冲突统一返回 `404`（治理者创建时撞他人 ID 同样返回 `404`，不暴露记录存在性）；有权查看但无权修改返回 `403`。
2. **双主体鉴权**：请求带 `Authorization: Bearer` 时只校验 API Key，失败直接返回 `401`，绝不回退 Cookie；API Key 权限固定，不随用户角色放大。
3. **媒体地址校验**：提交类入口与工具统一用 `require_media` 校验可达性与类型（`ModelRetry` 按参数位置报错，不回显 URL）；回读工作区已有文件时不预检未改动的地址。
4. **付费任务不自动重投**：上游付费生成一旦发出或停在状态不明的 `submitting`，恢复时直接标为失败，绝不自动重新提交。
5. **界面与工具文案**：界面提示、报错与工具 docstring 使用简明客观的书面中文。
6. **时间与时区**：系统时间统一 UTC。用户时间跟随电脑时区。业务日期统一 UTC+8。
