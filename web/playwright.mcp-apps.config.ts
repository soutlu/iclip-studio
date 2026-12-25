import { defineConfig, devices } from '@playwright/test'
import { checkE2eCommand } from './vite/e2e-test-limit.ts'
import { cardHostPort } from './vite.mcp-apps.config.ts'

checkE2eCommand()

// MCP 卡片的端到端：测的是 pnpm build:mcp-apps 产出的单文件（先构建再跑），由假宿主页按后端的 CSP 嵌入。
const PORT = cardHostPort()
const BASE_URL = `http://127.0.0.1:${PORT}`
const CI = Boolean(process.env['CI'])

export default defineConfig({
  forbidOnly: CI,
  fullyParallel: true,
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  reporter: [['./vite/e2e-test-limit.ts'], [CI ? 'github' : 'list']],
  retries: CI ? 1 : 0,
  workers: CI ? 4 : undefined,
  testDir: 'e2e/mcp-apps',
  // 与应用的端到端各用自己的输出目录，不清掉对方留下的 trace
  outputDir: 'test-results/mcp-apps',
  expect: { timeout: CI ? 10_000 : 5_000 },
  use: { baseURL: BASE_URL, trace: { mode: 'retain-on-failure', screenshots: false } },
  webServer: {
    command: 'pnpm preview:mcp-apps',
    reuseExistingServer: !CI,
    stdout: CI ? 'pipe' : 'ignore',
    timeout: 60_000,
    url: `${BASE_URL}/mcp-apps/host.html`,
  },
})
