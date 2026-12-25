import { defineConfig, devices } from '@playwright/test'
import { checkE2eCommand } from './vite/e2e-test-limit.ts'
import { resolveMockPort } from './vite/mock-port.ts'

checkE2eCommand()

// 全链路端到端：生产构建的前端经同源代理连真的后端、运行时与 Postgres，只有模型的回答是写定的。
// 服务端见 server/tests/helpers/full_stack.py；库用 TEST_DATABASE_URL，没有时由它起一个临时容器。
const PORT = resolveMockPort() + 5000
const BACKEND_PORT = PORT + 1000
const BASE_URL = `http://127.0.0.1:${PORT}`
const BACKEND_URL = `http://127.0.0.1:${BACKEND_PORT}`
const CI = Boolean(process.env['CI'])

export default defineConfig({
  forbidOnly: CI,
  fullyParallel: true,
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  reporter: [['./vite/e2e-test-limit.ts'], [CI ? 'github' : 'list']],
  retries: CI ? 1 : 0,
  testDir: 'e2e/full-stack',
  outputDir: 'test-results/full-stack',
  expect: { timeout: CI ? 10_000 : 5_000 },
  use: { baseURL: BASE_URL, trace: { mode: 'retain-on-failure', screenshots: false } },
  webServer: [
    {
      command: `uv run python -m tests.helpers.full_stack --port ${BACKEND_PORT} --site ${BASE_URL}`,
      cwd: '../server',
      // 正常退出才会收掉临时的 Postgres 容器
      gracefulShutdown: { signal: 'SIGINT', timeout: 10_000 },
      stdout: CI ? 'pipe' : 'ignore',
      timeout: 120_000,
      url: `${BACKEND_URL}/healthz`,
    },
    {
      command: `pnpm hf:registry && vite build && vite preview --host 127.0.0.1 --port ${PORT} --strictPort`,
      env: { VITE_BACKEND_PROXY_TARGET: BACKEND_URL },
      stdout: CI ? 'pipe' : 'ignore',
      timeout: 180_000,
      url: BASE_URL,
    },
  ],
})
