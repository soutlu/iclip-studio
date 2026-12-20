import { readFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'
import type { Plugin } from 'vite'

/** 卡片页面构建到后端读取它们的目录；后端每次读资源时现读这里的文件。 */
export const MCP_CARD_DIR = path.resolve(
  import.meta.dirname,
  '../../server/src/iclip/domains/mcp_endpoint/ui',
)

export const MCP_CARDS = ['drafts', 'task-list', 'task-review'] as const

/** 假宿主给卡片放行的媒体源：同 contract/mcp-views 样例里的假域名，对应后端资源声明的 resourceDomains。 */
export const CARD_RESOURCE_DOMAINS = ['https://images.example.test', 'https://cdn.example.test']

/**
 * 宿主按卡片资源声明的 `resourceDomains` 给出的 CSP：脚本、样式只允许内联，图片与视频只允许这些源和 data:，
 * 不允许任何网络请求。
 */
export const cardCsp = (resourceDomains: readonly string[]): string => {
  const media = [...resourceDomains, 'data:'].join(' ')
  return [
    "default-src 'none'",
    "script-src 'unsafe-inline'",
    "style-src 'unsafe-inline'",
    `img-src ${media}`,
    `media-src ${media}`,
    "connect-src 'none'",
  ].join('; ')
}

const CARD_PATH = /^\/cards\/([a-z-]+)\.html$/

const serveCard = (request: IncomingMessage, response: ServerResponse, next: () => void) => {
  const name = CARD_PATH.exec(request.url?.split('?')[0] ?? '')?.[1]
  if (name === undefined || !MCP_CARDS.some((card) => card === name)) {
    next()
    return
  }
  readFile(path.join(MCP_CARD_DIR, `${name}.html`), 'utf8').then(
    (html) => {
      response.setHeader('Content-Type', 'text/html; charset=utf-8')
      response.setHeader('Content-Security-Policy', cardCsp(CARD_RESOURCE_DOMAINS))
      response.end(html)
    },
    (error: unknown) => {
      response.statusCode = 404
      response.setHeader('Content-Type', 'text/plain; charset=utf-8')
      response.end(`卡片 ${name}.html 尚未构建，先运行 pnpm build:mcp-apps（${String(error)}）`)
    },
  )
}

/** 假宿主的开发服务：在 /cards/<名称>.html 按宿主的 CSP 提供已构建的卡片单文件。 */
export const mcpCardHostPlugin = (): Plugin => ({
  configureServer(server) {
    server.middlewares.use(serveCard)
  },
  name: 'cue-mcp-card-host',
})
