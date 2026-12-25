# 项目命令入口。

.PHONY: runtime runtime-bump setup dev up lint format format-check typecheck tach test check contract contract-sync contract-check docs-check lock-check lock-sync db-upgrade test-external web-check hooks wt-new wt-clean release-check release

# 把运行时项目 Cue 按 runtime.ref 钉住的版本检出到 runtime/（不进本仓库），需要 Cue 的读权限。
# runtime/ 已存在却不是 Git 检出时报错退出，不替人删除。
runtime:
	@if [ ! -e runtime/.git ]; then \
		if [ -e runtime ]; then echo 'runtime/ 已存在但不是 Git 检出，先把它移走再执行 make runtime' >&2; exit 1; fi; \
		git clone git@github.com:soutlu/Cue.git runtime; \
	fi
	@git -C runtime rev-parse -q --verify "refs/tags/$$(cat runtime.ref)" >/dev/null || git -C runtime fetch --tags
	git -C runtime -c advice.detachedHead=false checkout "$$(cat runtime.ref)"

# 换运行时版本：make runtime-bump REF=vA.B.C。把 runtime.ref 改成 REF，检出新版本，再重锁三个锁文件。
runtime-bump:
	@if [ -z "$(REF)" ]; then echo '用法：make runtime-bump REF=vA.B.C' >&2; exit 1; fi
	printf '%s\n' '$(REF)' > runtime.ref
	$(MAKE) runtime
	$(MAKE) lock-sync

setup: runtime
	cd plugins/video && uv sync
	cd server && uv sync
	cd web && pnpm install && pnpm hf:registry
	cd render && pnpm install

# 启动后端（7788）与运行时（7790），Ctrl-C 一并停止。
# 两者共用后端虚拟环境（dev 依赖组已可编辑安装 runtime/ 与 plugins/video/），各自按源码目录热重载。
dev:
	@cd server && exec uv run --env-file ../.env python -m scripts.dev

up:
	bash scripts/dev-up.sh

lint:
	cd plugins/video && uv run ruff check .
	cd server && uv run ruff check .

format:
	cd plugins/video && uv run ruff format .
	cd server && uv run ruff format .

format-check:
	cd plugins/video && uv run ruff format --check .
	cd server && uv run ruff format --check .

typecheck:
	cd plugins/video && uv run pyright
	cd server && uv run pyright

tach:
	cd plugins/video && uv run tach check
	cd server && uv run tach check

test:
	cd plugins/video && uv run pytest -m "unit or integration_no_llm"
	cd server && uv run pytest -m "unit or integration_no_llm"

check: lint format-check typecheck tach test contract-check docs-check lock-check

# 核对 Markdown 相对链接与 make 目标，禁止新增说明文档，限制 AGENTS.md 的大小。
docs-check:
	python3 scripts/check-docs.py

# 核对运行时镜像的锁 deploy/runtime-video/uv.lock：与项目文件一致，且与 server/uv.lock 共有的包同一版本。
lock-check:
	cd deploy/runtime-video && uv lock --check
	python3 scripts/check-locks.py

# 重锁视频插件、后端与运行时镜像三个锁，把运行时镜像锁里与后端共有的包对齐到后端的版本，再核对。
lock-sync:
	cd plugins/video && uv lock
	cd server && uv lock
	cd deploy/runtime-video && uv lock
	python3 scripts/check-locks.py --fix
	$(MAKE) lock-check

# 导出后端的 contract/openapi.json 与 MCP 卡片的契约样例 contract/mcp-views/；要连同前端类型一起更新用 make contract-sync。
contract:
	cd server && uv run python scripts/dump_openapi.py
	cd server && uv run python scripts/dump_mcp_views.py

# 导出后端合同，再运行 web 的 pnpm contract:generate，更新前端类型与 zod schema。
contract-sync: contract
	cd web && pnpm contract:generate

contract-check:
	cd server && uv run python scripts/dump_openapi.py --check
	cd server && uv run python scripts/dump_mcp_views.py --check

# 后端虚拟环境的 dev 组可编辑地装着运行时检出 runtime/，运行时的迁移也经它执行。
db-upgrade:
	cd server && uv run --env-file ../.env alembic upgrade head
	cd server && uv run --env-file ../.env python -m agent_runtime.admin migrate

test-external:
	cd server && uv run --env-file ../.env pytest -m "integration_llm or e2e_full or external" -v

web-check:
	cd web && pnpm ci:check

hooks:
	cd server && uv run pre-commit install -t pre-commit -t pre-push

# 在主目录执行：make wt-new NAME=<任务名> [BRANCH=<分支名>]。基于 origin/main 创建工作树（分支缺省同名）并检出运行时。
# 运行时的提交从主目录的 runtime/ 取，前端组件库的下载缓存链接到主目录那一份，都不重新下载。
wt-new:
	@if [ -z "$(NAME)" ]; then echo '用法：make wt-new NAME=<任务名> [BRANCH=<分支名>]' >&2; exit 1; fi
	@if [ "$$(git rev-parse --git-dir)" != .git ]; then echo 'make wt-new 要在主目录执行' >&2; exit 1; fi
	git fetch origin
	git worktree add '.claude/worktrees/$(NAME)' -b '$(or $(BRANCH),$(NAME))' origin/main
	@if [ -e runtime/.git ]; then \
		git init -q '.claude/worktrees/$(NAME)/runtime' && \
		git -C '.claude/worktrees/$(NAME)/runtime' remote add origin "$$(git -C runtime remote get-url origin)" && \
		git -C '.claude/worktrees/$(NAME)/runtime' fetch -q "$$(pwd -P)/runtime" 'refs/tags/*:refs/tags/*' 'refs/remotes/origin/*:refs/remotes/origin/*'; \
	fi
	$(MAKE) -C '.claude/worktrees/$(NAME)' runtime
	mkdir -p web/node_modules/.cache/hyperframes '.claude/worktrees/$(NAME)/web/node_modules/.cache'
	ln -s "$$(pwd -P)/web/node_modules/.cache/hyperframes" '.claude/worktrees/$(NAME)/web/node_modules/.cache/hyperframes'

# 在主目录执行：make wt-clean NAME=<任务名>。确认工作树干净且对应 PR 已 MERGED 后，同步 main 并移除工作树与本地分支。
wt-clean:
	@if [ -z "$(NAME)" ]; then echo '用法：make wt-clean NAME=<任务名>' >&2; exit 1; fi
	@if [ "$$(git rev-parse --git-dir)" != .git ]; then echo 'make wt-clean 要在主目录执行' >&2; exit 1; fi
	@dir='.claude/worktrees/$(NAME)'; \
	[ -d "$$dir" ] && [ "$$(git -C "$$dir" rev-parse --show-toplevel)" = "$$(cd "$$dir" && pwd -P)" ] \
		|| { echo "$$dir 不是 Worktree" >&2; exit 1; }; \
	branch=$$(git -C "$$dir" symbolic-ref --short HEAD) || { echo "$$dir 不在任何分支上" >&2; exit 1; }; \
	if [ -n "$$(git -C "$$dir" status --porcelain)" ]; then echo "$$dir 有未提交的改动" >&2; exit 1; fi; \
	state=$$(gh pr view "$$branch" --json state --jq .state) || { echo "查不到分支 $$branch 的 PR" >&2; exit 1; }; \
	if [ "$$state" != MERGED ]; then echo "分支 $$branch 的 PR 状态是 $$state，不是 MERGED" >&2; exit 1; fi; \
	set -ex; git pull --ff-only; git worktree remove "$$dir"; git branch -D "$$branch"

# 发版第一步：make release-check [REF=<分支>]（缺省 main）。输出待发提交的上线前摘要，确保通过手动全量 ci 并打印发版命令。
release-check:
	bash scripts/release.sh check '$(or $(REF),main)'

# 发版第二步：make release VERSION=vX.Y.Z SHA=<提交>。校验通过后创建 GitHub Release 并推送标签触发镜像构建。
release:
	bash scripts/release.sh tag '$(VERSION)' '$(SHA)'
