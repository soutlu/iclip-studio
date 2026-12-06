# AGENTS.md — 开发约定

开始任何开发前请先阅读本文与 [docs/CONTEXT.md](docs/CONTEXT.md)：
- 修改后端或视频插件时，查阅 [docs/architecture.md](docs/architecture.md)。
- 运行时在私有项目 Cue 里单独开发，按它自己的 `AGENTS.md` 与 `docs/` 执行；本仓库用根目录的 `runtime.ref` 钉住运行时版本，`make runtime` 按它把 Cue 检出到 `runtime/`（不进本仓库）。
- 修改前端时，查阅 [web/AGENTS.md](web/AGENTS.md)。
- 其他专项文档入口见文末[文档地图](#文档地图)。

---

## 1. 命令与验证

以下命令在仓库根目录执行（前端专属命令见 [web/AGENTS.md](web/AGENTS.md)）：

| 命令 | 用途 |
|---|---|
| `make setup` | 执行 `make runtime`，并安装后端、视频插件、前端与渲染服务依赖 |
| `make runtime` | 按 `runtime.ref` 将私有仓库 `soutlu/Cue` 检出到 `runtime/`（若目录已存在但非 Git 检出则报错退出） |
| `make runtime-bump REF=vA.B.C` | 将 `runtime.ref` 更新为 `REF`，检出对应版本并执行 `make lock-sync` |
| `make dev` | 启动视频后端与 Agent 运行时服务（环境准备见[本地启动](docs/deploy.md#本地启动)） |
| `make db-upgrade` | 执行后端与运行时两边的 Alembic 数据库迁移（服务启动时不会自动建表） |
| `make check` | 运行 Python 全套静态检查、单测/集成测试及合同、锁文件与文档检查（CI 自动执行；本地会被[限流锁](#本地按需验证原则)拦下） |
| `make web-check` | 运行前端全套检查 `pnpm ci:check`（CI 自动执行；本地会被[限流锁](#本地按需验证原则)拦下） |
| `make test` | 运行 `plugins/video/` 与 `server/` 的单元测试及不依赖真实大模型的集成测试（本地会被[限流锁](#本地按需验证原则)拦下） |
| `make test-external` | 运行需要真实外部服务凭证的测试（环境配置与跳过规则见[测试规范](docs/test-design.md)） |
| `make contract` | 仅导出视频后端的 `contract/openapi.json` |
| `make contract-sync` | 导出 `contract/openapi.json`，并在 `web/` 生成前端类型与 Zod Schema（`pnpm contract:generate`） |
| `make docs-check` | 检查全仓 Markdown 相对路径链接、标题锚点与文中提到的 `make` 目标 |
| `make lock-check` | 校验 `deploy/runtime-video/uv.lock` 与项目依赖一致，且与 `server/uv.lock` 共有包版本一致 |
| `make lock-sync` | 重锁 `plugins/video/`、`server/`、`deploy/runtime-video/`，将共有包对齐到后端版本并执行 `make lock-check` |
| `make hooks` | 安装本地 Git `pre-commit` / `pre-push` 钩子 |
| `make wt-new NAME=<任务名> [BRANCH=<分支名>]` | 在主目录执行：基于 `origin/main` 创建 `.claude/worktrees/<任务名>`（分支缺省同名）并检出运行时 |
| `make wt-clean NAME=<任务名>` | 在主目录执行：核对工作树干净且对应 PR 已 `MERGED` 后，同步 `main` 并清理工作树与本地分支 |
| `make release-check [REF=<分支>]` | 发版第一步：输出待发提交的上线前摘要，确保其通过手动全量 `ci`，并打印发版命令（见[发版步骤](docs/release.md#发版步骤)） |
| `make release VERSION=vX.Y.Z SHA=<提交>` | 发版第二步（须开发者先确认）：校验通过后为指定提交创建 GitHub Release 并触发镜像构建 |

> 注：`make up` 调用的是开发者本机自用的 `scripts/dev-up.sh`（不入库）；新克隆的仓库请按[本地启动](docs/deploy.md#本地启动)的步骤启动。

### 本地按需验证原则

本地只跑与本次改动直接相关的检查，通过后再推送；耗时的生产构建与全量 E2E 测试交给 CI 执行：

- **修改 Python 代码（`server/`、`plugins/video/`）**：提交前执行 `make lint`、`make format-check` 和 `make typecheck`，并运行与改动直接相关的 `pytest` 用例。
  - 如果改了 HTTP 接口，额外运行 `make contract-sync`；
  - 如果改了模块间的导入关系，额外运行 `make tach`；
  - 如果改了 Python 依赖包，额外运行 `make lock-sync`。
- **修改成片渲染服务（`render/`，或其引用的前端 final-cut 主文件写法、组件目录）**：在 `render/` 目录下执行 `pnpm lint`、`pnpm typecheck` 和 `pnpm test`（若本机未安装 `chrome-headless-shell`，真实渲染集成测试会自动跳过，需在汇报中说明）。
- **纯文档修改**：运行 `make docs-check`；若修改了 `web/` 目录下的 Markdown，还需在 `web/` 下运行 `pnpm format:check`。
- **修改 SSO / PMS 登录接入**：必须在本地完整走通一次真实的登录回调流程。
- **本地限流锁**：本地一次最多跑 10 条端到端用例、3 个 Vitest 测试文件、3 个后端集成测试文件（`server/tests/integration_no_llm/`），按筛选后实际选中的数量计，超了直接报错、一条不跑；端到端测试在本地还不接受 `--reporter`。后端单测、视频插件单测、`render/` 的测试和 `make test-external` 不受限。锁只在本地生效（CI 上不拦）；开发者本人要在本地整套跑时设 `ALLOW_FULL_TEST=1`，代理不得自行设置这个变量，也不得设置 `CI`。
- **数据库测试安全**：测试只能连接一次性测试库或临时 Schema，`TEST_DATABASE_URL` 严禁指向真实业务数据库（详见[测试规范](docs/test-design.md)）。
- **密钥泄露扫描（Gitleaks）**：本地提交钩子会扫描暂存区，CI 的 `secrets` 任务会扫描完整 Git 历史。两处共用 [.gitleaks.toml](.gitleaks.toml) 配置；如有误报，只能按「具体文件路径 + 固定测试值」精确放行，禁止将整个测试目录加入白名单。

### CI 工作流

| 工作流 | 触发时机 | 执行内容 |
|---|---|---|
| [ci](.github/workflows/ci.yml) | 打开/重开 PR、推送新提交、修改目标分支（仅改标题/正文或合并后的 push 不触发）；发版前手动触发（见[发版与镜像发布](docs/release.md)） | 1. 必查文档链接与 Git 历史密钥泄露。<br>2. 目标为 `main` 的 PR 按改动路径裁剪检查范围：改 `plugins/video` 或 `runtime.ref` 会联动检查插件与 `server`；仅改 `web/*.md` 只查前端格式（运行时自身检查归 Cue）。<br>3. 目标为 `release/*` 的 PR 与手动触发均执行全量检查，最终汇总为 `ci` 状态 |
| [cache-warm](.github/workflows/cache-warm.yml) | 推送到 `main`（含 PR 合入）、手动触发 | 仅安装依赖并保存缓存，供后续 PR 加速恢复 |
| [release-images](.github/workflows/release-images.yml) | 推送 `vX.Y.Z` 标签、手动指定分支触发 | 构建并上传后端、运行时、前端、渲染全部四个镜像（见[发版与镜像发布](docs/release.md)） |

### 测试规则

1. **一个行为只在一层测**：前端挂出真实界面、模拟用户操作来测（端到端测试只留跨页面的主流程，纯函数只测复杂计算）；后端的接口行为和数据读写从 HTTP / WebSocket 入口测，连测试用的 Postgres，看响应和落库结果；视频插件调工具入口函数。同一个行为不在多层重复测。
2. **只验外部结果**：不断言标签名和 DOM 层级、整句文案和标点、内部调用次数；位置不是功能本身时不断言像素坐标。
3. **重构时可以删失效的旧测试**：只限因为绑死实现细节（内存版仓库、内部状态 Hook、DOM 结构）而失败的测试；PR 说明里逐条写删了哪条、同一行为由哪条外层测试覆盖，找不到覆盖的先补再删。不为迁就旧测试去改代码。

后端与视频插件的测试分层、夹具和数据库环境见[测试规范](docs/test-design.md)。前端各类行为对应的测试层和写法见[前端实现规范](web/docs/frontend-implementation.md#测试)。

---

## 2. 合同与实现边界

- **领域概念统一**：前后端共用同一套领域术语与系统不变量，以 [docs/CONTEXT.md](docs/CONTEXT.md) 为准。
- **接口合同先行**：对外 HTTP 接口路径、字段、状态码与权限由后端路由定义，导出至 [contract/openapi.json](contract/openapi.json)；OpenAPI 无法表达的跨端约定记录在 [contract/conventions.md](contract/conventions.md)。
- **修改接口的标准顺序**：先改后端实现 → 根目录运行 `make contract-sync` 导出合同并生成前端类型与 Zod Schema（前端直接消费生成物，禁止手写接口 Schema）。
- **设计系统 Token**：基础视觉 Token 以 [base.css](web/src/app/base.css) 与 [globals.css](web/src/app/globals.css) 为唯一事实源（开发期活体画廊见 `web/design-system.html`），修改后通过 `pnpm lint:design` 检查；UI 验收截图统一放在 `.artifacts/design-qa/`。
- **不掩盖错误**：严禁通过 `@ts-ignore`、`# type: ignore`、关闭 lint 规则或放宽检查配置来让报错消失；必须直接修复代码实现。
- **结构化日志规范**：Python 统一使用 `structlog.stdlib.get_logger(__name__)`。日志事件写简短固定的中文短句，动态变量通过关键字参数传入（禁止使用 f-string 或 `%s` 拼接日志正文）。第三方库的日志噪音统一在 [app/logging.py](server/src/iclip/app/logging.py) 的 `QUIET_LOGGERS` 中压低。

```python
_logger.warning("生成任务提交失败", job_id=job.id, code=exc.code)
```

---

## 3. 分支与交付

仓库采用单主干分支模型：
- **`main`（唯一常驻分支）**：所有日常功能与修复均向 `main` 提 PR，`ci` 检查通过后自动 Squash 合并；仓库只允许 Squash 合并。
- **`release/vX.Y`（热修分支）**：只在线上版本需要热修、而 `main` 上有还不能发的改动时，从线上版本的标签切出，切出后保留（见[发版与热修](docs/release.md#发版与热修)）。
- `main` 与 `release/*` 均禁止删除、禁止强推（force push），只能通过 PR 合入，且必须通过 `ci`（不要求 PR 分支先追上目标分支的最新提交）。
- **打发版标签（`vX.Y.Z`）必须先获得开发者明确确认**。

### 日常开发流程（Worktree 模式）

主目录常驻 `main` 分支，不在主目录直接写代码或切分支；每个任务都在独立的 Git Worktree 中进行：

1. **拉取最新代码并创建 Worktree**（在主目录执行）：
   - **涉及后端、视频插件或 `runtime.ref`**（需检出运行时供 Python 检查使用）：
     ```bash
     make wt-new NAME=<任务名> BRANCH=<分支名>
     ```
   - **仅修改前端、渲染服务或文档**（无需检出运行时，推送钩子亦不会触发 Python 检查）：
     ```bash
     git fetch origin && git worktree add .claude/worktrees/<任务名> -b <分支名> origin/main
     ```
   - **依赖尚未合并的 PR `#N`**：基于该 PR 分支创建 Worktree，并在新 PR 描述注明「依赖 #N」；待 `#N` 合入 `main` 后，执行 `git fetch origin && git rebase --onto origin/main <被依赖分支名> && git push --force-with-lease`。

2. **本地验证并提交**：按[命令与验证](#1-命令与验证)跑完相关检查后 `git commit`。

3. **推送分支、创建 PR 并开启自动合并**：
   ```bash
   git push -u origin HEAD
   gh pr create --base main
   gh pr merge <n> --auto --squash
   ```
   - **升级顺序**：改动要求应用和运行时按特定先后升级时（哪种改动谁在先，见[跨版本兼容](contract/conventions.md#跨版本兼容)），在 PR 说明里单独写一行 `升级顺序：先升级应用` 或 `升级顺序：先升级运行时`，发版时据此选升级命令的顺序参数。
   - **注意**：PR 创建后尽量不要只修改标题或正文（GitHub 在只改标题/正文时不会重新触发 `ci`，会导致自动合并一直卡住；如果确实改了标题或正文，请运行 `gh pr update-branch <n>` 或推一个空提交重新触发 `ci`）。

4. **等待 `ci` 通过与故障排查**：
   - `ci` 通过后会自动 Squash 合入 `main`。
   - 如果 `ci` 失败，先查看失败 Job 的日志（前端 E2E 失败可下载 `playwright-e2e-*` 构建产物中的 trace 排查）。如果是与本次改动无关的偶发波动，只点 **Re-run failed jobs** 重跑失败项；如果是代码问题，直接推送新提交修复即可（自动合并保持开启）。

5. **合并后清理 Worktree**：回到主目录执行
   ```bash
   make wt-clean NAME=<任务名>
   ```

### 发版与热修

已交付的版本以发版标签为准，`main` 的最新提交不一定已经发布。执行版本发布或线上紧急热修前，请先阅读 [docs/release.md](docs/release.md#发版与热修)。

---

## 4. 文档维护

- **只写现行事实**：文档只描述系统当前真实的规则与操作步骤，不写开发过程、历史进度或临时待办；架构取舍与背景原因统一写进 ADR（见 [docs/adr/README.md](docs/adr/README.md)）。
- **如何引用 ADR**：普通文档在陈述某项由 ADR 拍板的规则且原因不直观时，在句末加上该 ADR 的链接；`CONTEXT.md` 只在文件开头链接一次 `adr/` 目录；代码注释只在原因不明显时标注 `ADR-NNNN`。
- **单一事实源**：同一条规则只在一份权威文档里维护，其他文档通过链接指向它，不在多处重复抄写。
- **不复述代码已表达的细节**：类型定义、配置默认值、Linter 规则已经能自动检查的细节不在文档里罗列；文档重点写职责边界、核心流程和工具无法自动检查的业务约束。
- **修改文档后必查**：核对文中的命令、文件路径与链接，并运行 `make docs-check`。

### 文档地图

| 文档 | 什么时候读 | 核心内容与更新时机 |
|---|---|---|
| [AGENTS.md](AGENTS.md) | 任何改动前 | 全仓通用开发流程、命令与交付规则变化时更新 |
| [web/AGENTS.md](web/AGENTS.md) | 修改前端代码时 | 前端命令、目录职责边界与验证要求变化时更新 |
| [docs/CONTEXT.md](docs/CONTEXT.md) | 任何改动前 | 前后端共用的核心业务概念、系统不变量与禁止逻辑变化时更新 |
| [docs/architecture.md](docs/architecture.md) | 修改后端或视频插件时 | 各服务职责分工、通信通道、模块分层与运行装配机制变化时更新 |
| 运行时项目 Cue 的 `AGENTS.md` 与 `docs/` | 修改运行时、新业务系统接入运行时，或修改应用与运行时对接方式时 | 由 Cue 维护：运行时的命令、架构、协议、接入步骤与测试规范 |
| [docs/adr/](docs/adr/) | 新增或调整架构决策前 | 已拍板的重大架构决策与取舍（编写规范见目录内 README） |
| [docs/deploy.md](docs/deploy.md) | 本地启动、服务器部署或升级时 | 本地环境搭建、服务器部署、版本升级与密钥轮换步骤变化时更新 |
| [docs/release.md](docs/release.md) | 发版、热修或修改镜像打包流水线时 | 发版/热修操作流程、版本号规范与 Docker 镜像构建流水线变化时更新 |
| [contract/openapi.json](contract/openapi.json) | 调用或修改后端接口前 | 后端路由变更后由 `make contract-sync`（或 `make contract`）导出 |
| [contract/conventions.md](contract/conventions.md) | 修改接口或跨端实时协议前 | OpenAPI 无法表达的认证、状态机、错误码与 WebSocket 协议变化时更新 |
| [web/src/app/base.css](web/src/app/base.css) | 修改视觉 Token 或组件样式前 | 基础与语义设计 Token 唯一事实源，工具类登记见 [web/src/app/globals.css](web/src/app/globals.css) |
| [web/README.md](web/README.md) | 启动前端开发服务器前 | 前端开发服务器端口与代理环境变量变化时更新 |
| [web/docs/frontend-implementation.md](web/docs/frontend-implementation.md) | 编写前端组件、文案或测试前 | 前端组件实现规范、界面文案规范与测试分层变化时更新 |
| [docs/test-design.md](docs/test-design.md) | 编写或调整 Python 测试时 | 各模块测试职责、分层原则、数据库夹具与验证边界变化时更新 |
| [docs/tool-design.md](docs/tool-design.md) | 新增或修改 Agent 工具时 | Agent 工具面向大模型的 docstring 写法、参数校验与卡片展示规范变化时更新 |
