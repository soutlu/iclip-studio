import type { ProxyOptions } from 'vite'

const API_PREFIX = /^\/api/

// 对外 MCP 入口的授权端点与元数据按原路径转给后端，不去前缀；nginx.conf 里有同样的一条，两边语义必须一致。
const MCP_AUTH_PATHS =
  '^/(authorize|token|register)(\\?.*)?$|^/\\.well-known/oauth-(authorization-server|protected-resource)'

export const createSameOriginApiProxy = (
  backendProxyTarget: string,
): Record<string, ProxyOptions> => ({
  '/api': {
    // 保留原始 Host 请求头，使 WebSocket 握手的 Origin 与 Host 通过后端同源校验。
    changeOrigin: false,
    rewrite: (requestPath: string) => requestPath.replace(API_PREFIX, ''),
    target: backendProxyTarget,
    ws: true,
  },
  [MCP_AUTH_PATHS]: {
    changeOrigin: false,
    target: backendProxyTarget,
  },
})
