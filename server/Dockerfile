# 后端镜像：Python 3.13 + uv 按 uv.lock 精确安装，带 ffmpeg/ffprobe（镜头素材能力启动时检查它们在 PATH 上）。

# 从锁文件导出第三方依赖清单（不含本项目与视频插件）。安装层只以这份清单为输入，pyproject.toml 里改了检查规则等
# 与依赖无关的配置时清单不变，安装层沿用缓存、层摘要不变，发版时不必重新上传。
FROM python:3.13-slim AS requirements
COPY --from=ghcr.io/astral-sh/uv:0.11.7 /uv /bin/uv
ENV UV_PYTHON_DOWNLOADS=never
WORKDIR /src/server
COPY server/pyproject.toml server/uv.lock ./
RUN uv export --frozen --no-dev --no-emit-local --no-header --no-annotate \
    --format requirements.txt --output-file /requirements.txt --quiet

# MCP 卡片页面：用前端的卡片配置构建出三份自包含的 HTML，写到 /app/server/src/iclip/domains/mcp_endpoint/ui/。
# 安装 pnpm 与依赖的写法同 web/Dockerfile。
FROM node:22-alpine AS mcp-cards

# 本机网络到 npm 官方源慢时可换镜像源：--build-arg NPM_CONFIG_REGISTRY=https://registry.npmmirror.com
ARG NPM_CONFIG_REGISTRY=https://registry.npmjs.org/
ENV NPM_CONFIG_REGISTRY=$NPM_CONFIG_REGISTRY \
    PNPM_CONFIG_REGISTRY=$NPM_CONFIG_REGISTRY

WORKDIR /app/web
COPY web/package.json web/pnpm-lock.yaml web/pnpm-workspace.yaml web/.npmrc ./
RUN npm install -g "pnpm@$(node -p "require('./package.json').packageManager.split('@')[1]")" \
    && pnpm install --frozen-lockfile

COPY web/ ./
RUN pnpm build:mcp-apps

FROM python:3.13-slim

COPY --from=ghcr.io/astral-sh/uv:0.11.7 /uv /bin/uv

RUN apt-get update -qq \
    && apt-get install -y -qq --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/*

# 用镜像自带的 Python，不让 uv 再下载一份；字节码预编译换启动速度；不留下载缓存。
ENV UV_PYTHON_DOWNLOADS=never \
    UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_NO_CACHE=1 \
    PATH=/app/.venv/bin:$PATH

# 构建上下文是仓库根（见 Dockerfile.dockerignore）。
# alembic.ini 与 scripts.admin 按相对路径解析，工作目录必须是 server 根；
# configs/ 不进镜像，由部署挂到 /app/configs。
WORKDIR /app

# 先建运行用户、以它的身份装依赖和拷源码，文件生来就归它所有。不要在最后 chown -R /app：
# 那会把整个虚拟环境复制成一个新层，每次改代码都要重新上传这个大层。
# 视频插件项目放在 /plugins/video，server 的路径依赖 ../plugins/video 从 /app 解析到它。
RUN useradd --system --uid 1000 --home /app iclip \
    && chown iclip:iclip /app \
    && mkdir -p /plugins/video && chown -R iclip:iclip /plugins
USER iclip

# 先装第三方依赖再拷源码，改代码不重装依赖。
COPY --from=requirements /requirements.txt /tmp/requirements.txt
RUN uv venv /app/.venv --quiet \
    && uv pip sync --python /app/.venv/bin/python --require-hashes /tmp/requirements.txt

# 最后只装 server 与视频插件两个本地项目。用 --frozen 照锁文件装、不重新解析：--locked 要读 dev 组路径依赖
# ../runtime 的项目文件，镜像里没有它；锁文件是否最新由 make lock-check 与 CI 检查。
COPY --chown=iclip:iclip plugins/video/pyproject.toml /plugins/video/
COPY --chown=iclip:iclip plugins/video/src /plugins/video/src
COPY --chown=iclip:iclip server/pyproject.toml server/uv.lock ./
COPY --chown=iclip:iclip server/alembic.ini ./
COPY --chown=iclip:iclip server/src ./src
# 卡片页面只来自上面的 Node 阶段（本机构建的由 dockerignore 挡在外面）；缺一份或为空时镜像构建失败
COPY --from=mcp-cards --chown=iclip:iclip /app/server/src/iclip/domains/mcp_endpoint/ui/ ./src/iclip/domains/mcp_endpoint/ui/
RUN for card in drafts task-list task-review; do \
        test -s "src/iclip/domains/mcp_endpoint/ui/$card.html" \
            || { echo "缺少卡片页面 $card.html" >&2; exit 1; }; \
    done
COPY --chown=iclip:iclip server/migrations ./migrations
COPY --chown=iclip:iclip server/scripts ./scripts
RUN uv sync --frozen --no-dev

EXPOSE 7788

# 默认监听 localhost，容器外访问不到，必须显式 0.0.0.0。
# 实时投影在单个进程内存里，多 worker 会漏实时事件，只跑 1 个。
CMD ["python", "-m", "iclip.main", "--host", "0.0.0.0", "--port", "7788"]
