import path from 'node:path'
import react from '@vitejs/plugin-react'
import type { Plugin } from 'vite'
import { configDefaults, defineConfig } from 'vitest/config'

// 这些目录只验证纯逻辑和构建脚本，不需要 DOM、组件替身或 MSW 状态。
const nodeTests = [
  'scripts/**/*.test.mjs',
  'src/features/agent-config/*.test.ts',
  'src/features/conversations/conversation-rows.test.ts',
  'src/features/storyboard/!(storyboard.api).test.ts',
  'src/features/storyboard/{editing,film,video-editor}/!(*.api).test.ts',
  'src/features/storyboard/image-edit/*.test.ts',
  'src/features/storyboard/final-cut/!(layer-edits|preview-document|preview-page|preview-sync).test.ts',
  'src/features/storyboard/final-cut/composition/!(film).test.ts',
  'src/features/storyboard/final-cut/vendor/**/*.test.ts',
  'src/features/tasks/task-*.test.ts',
  'src/mcp-apps/**/*.test.ts',
  'src/shared/lib/date-range.test.ts',
  'src/shared/transcript/!(main-pool|sub-agent-pool).test.ts',
  'src/shared/transcript/vendor/**/*.test.ts',
  'src/shared/ui/source-editor/lint.test.ts',
  'src/shared/workbench/*.test.ts',
]

// 模拟不同电脑时区的用例：threads 池的 worker 改 process.env.TZ 不生效，要单独用 forks 池。
const timeZoneTests = ['src/**/*.tz.test.{ts,tsx}']

// jsdom 画不了 Lottie，场记板动画在用例里只占位。占位模块在解析时换上，不用 vi.mock：
// 同一个模块被两处同时 import 时，vi.mock 的替身会漏掉一处，加载到真模块。
const LOTTIE = 'lottie-web/build/player/lottie_light'
const LOTTIE_PLACEHOLDER = `
const noop = () => {}
const animation = {
  addEventListener: noop,
  destroy: noop,
  goToAndStop: noop,
  play: noop,
  removeEventListener: noop,
}
export default { loadAnimation: () => animation }
`
const lottiePlaceholder: Plugin = {
  name: 'lottie-placeholder',
  enforce: 'pre',
  resolveId: (id) => (id === LOTTIE ? `\0${LOTTIE}` : undefined),
  load: (id) => (id === `\0${LOTTIE}` ? LOTTIE_PLACEHOLDER : undefined),
}

// 单测配置独立于 vite.config.ts：不需要路由生成、tailwind 与代理，只要 JSX 与 @ 别名。
export default defineConfig({
  plugins: [react(), lottiePlaceholder],
  resolve: {
    alias: { '@': path.resolve(import.meta.dirname, './src') },
  },
  test: {
    // threads 池比默认 forks 池省去每批子进程启动与重复转译开销，同时保留默认的单文件隔离（isolate: true）。
    pool: 'threads',
    globalSetup: ['./vite/vitest-file-limit.ts'],
    passWithNoTests: true,
    restoreMocks: true,
    projects: [
      {
        extends: true,
        test: {
          name: 'node',
          environment: 'node',
          include: nodeTests,
          exclude: [...configDefaults.exclude, ...timeZoneTests],
        },
      },
      {
        extends: true,
        test: {
          name: 'jsdom',
          environment: 'jsdom',
          // jsdom 套件均挂载真实组件树、路由与 MSW 走完多步交互；CI 共享 Runner 抖动时单场景可能超过默认 5s。
          testTimeout: 15_000,
          include: ['src/**/*.test.{ts,tsx}'],
          exclude: [...configDefaults.exclude, ...nodeTests, ...timeZoneTests],
          setupFiles: ['src/testing/setup.ts'],
        },
      },
      {
        extends: true,
        test: {
          name: 'time-zone',
          environment: 'jsdom',
          pool: 'forks',
          testTimeout: 15_000,
          include: timeZoneTests,
          setupFiles: ['src/testing/setup.ts'],
        },
      },
    ],
  },
})
