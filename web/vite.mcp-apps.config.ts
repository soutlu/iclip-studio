import path from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'
import { viteSingleFile } from 'vite-plugin-singlefile'
import { MCP_CARD_DIR, MCP_CARDS, mcpCardHostPlugin } from './vite/mcp-apps-host.ts'
import { resolveMockPort } from './vite/mock-port.ts'

// MCP 卡片：三张卡片各构建成一个自包含的 HTML，写到后端读取卡片页面的目录。
// 单文件插件一次构建只能有一个 HTML 入口，所以 pnpm build:mcp-apps 用 --mode <卡片名> 逐张构建这份配置。
//
// 本地预览：先 pnpm build:mcp-apps，再 pnpm preview:mcp-apps，浏览器打开终端里的地址加
// /mcp-apps/host.html?card=drafts（或 task-list、task-review，可加 &theme=dark&width=360）。
// 这个假宿主页也是卡片端到端测试的宿主，按后端同样的 CSP 加载构建好的卡片。

const WEB_ROOT = import.meta.dirname
const CARD_ROOT = path.resolve(WEB_ROOT, 'mcp-apps')

/** 假宿主的端口：在本检出 mock 服务端口上加 1000，各检出互不冲突。 */
export const cardHostPort = (): number => resolveMockPort() + 1000

// 网页字体不进卡片：MiSans 的切片会被内联成数 MB，卡片回落到 Token 里的系统字体栈
const dropFontFaces = {
  AtRule: { 'font-face': (rule: { remove: () => void }) => rule.remove() },
  postcssPlugin: 'drop-font-faces',
}

export default defineConfig(({ command, mode }) => {
  if (command === 'serve') {
    return {
      cacheDir: 'node_modules/.vite/mcp-apps-host',
      optimizeDeps: { entries: ['mcp-apps/host.html'] },
      plugins: [mcpCardHostPlugin()],
      resolve: { alias: { '@': path.resolve(WEB_ROOT, 'src') } },
      server: {
        // 假宿主读 contract/mcp-views 的样例与工具入参 schema
        fs: { allow: [WEB_ROOT, path.resolve(WEB_ROOT, '../contract')] },
        host: '127.0.0.1',
        port: cardHostPort(),
        strictPort: true,
      },
    }
  }

  // 卡片名不对时在构建开始时报错，而不是加载配置时：knip 等工具会用默认 mode 读这份配置
  const checkCard: Plugin = {
    buildStart() {
      if (!MCP_CARDS.some((name) => name === mode)) {
        this.error(`用 --mode 指定要构建的卡片：${MCP_CARDS.join('、')}，收到：${mode}`)
      }
    },
    name: 'mcp-card-mode',
  }
  return {
    build: {
      emptyOutDir: false,
      outDir: MCP_CARD_DIR,
      rolldownOptions: { input: path.resolve(CARD_ROOT, `${mode}.html`) },
    },
    cacheDir: path.resolve(WEB_ROOT, 'node_modules/.vite/mcp-apps'),
    css: { postcss: { plugins: [dropFontFaces] } },
    plugins: [checkCard, react(), tailwindcss(), viteSingleFile()],
    publicDir: false,
    resolve: { alias: { '@': path.resolve(WEB_ROOT, 'src') } },
    // 根目录只含卡片入口页，Tailwind 的自动扫描不会扫到整个应用；要扫的目录由卡片样式里的 @source 指定
    root: CARD_ROOT,
  }
})
