import path from 'node:path'
import type { Reporter, Suite } from '@playwright/test/reporter'
import { isTestRunLimited, narrowRunHint, overLimitMessage } from './test-run-limit.ts'

const MAX_TESTS = 10
const NOUN = '端到端用例'
const BARE_EXAMPLE = 'pnpm test:e2e e2e/audit.spec.ts'
const FILTER_EXAMPLE = 'pnpm test:e2e e2e/final-cut-editor.spec.ts -g "关键词"'

const stop = (message: string): never => {
  console.error(message)
  process.exit(1)
}

// 只认 `playwright test` 的主进程：worker 进程、knip 等别的工具也会执行配置文件，
// 它们的 argv[1] 不是 Playwright 的 cli.js，或者子命令不是 test。
const mainTestArgs = (): string[] | undefined => {
  const [, script = '', command, ...args] = process.argv
  const isCli = path.basename(script) === 'cli.js' && script.includes('playwright')
  return isCli && command === 'test' && !process.env['TEST_WORKER_INDEX'] ? args : undefined
}

const optionName = (arg: string): string => arg.split('=', 1)[0] ?? arg

const FILTER_OPTIONS = new Set([
  '-g',
  '--grep',
  '-G',
  '--grep-invert',
  '--last-failed',
  '--only-changed',
  '--test-list',
])

/**
 * 主进程里、启动测试服务之前的前置检查，由 playwright.config.ts 在加载时调用。
 * 拦两种情况：传了 `--reporter`（会替换掉配置里数用例的 reporter）；不带任何筛选的裸跑。
 * 不满足时打印说明并退出进程。
 */
export const checkE2eCommand = (): void => {
  const args = mainTestArgs()
  if (!args || !isTestRunLimited()) return
  // 这几种不是直接开跑：列用例、看帮助、打开 UI 模式由人挑着跑。
  if (args.some((arg) => ['--list', '--help', '-h', '--ui'].includes(arg))) return
  if (args.some((arg) => optionName(arg) === '--reporter')) {
    stop('本地跑端到端测试不接受 --reporter（会覆盖用例计数门禁），去掉它再跑。')
  }
  // 宁可放过：带了任何不以 - 开头的词（文件、行号或某个选项的取值）或筛选选项都不算裸跑，
  // 漏掉的由下面的 reporter 按实际条数兜住，只是多启动一次测试服务。
  const bare = args.every((arg) => arg.startsWith('-') && !FILTER_OPTIONS.has(optionName(arg)))
  if (bare) stop(`本地不整套跑端到端测试。${narrowRunHint(NOUN, BARE_EXAMPLE)}`)
}

/** 用例加载完后按实际选中的条数拦；CI 上、解锁时不拦，`--list` 也会走到这里，同样不拦。 */
export default class E2eTestLimitReporter implements Reporter {
  onBegin(_config: unknown, suite: Suite): void {
    if (!isTestRunLimited() || process.argv.includes('--list')) return
    const selected = suite.allTests().length
    if (selected <= MAX_TESTS) return
    stop(
      overLimitMessage({
        limit: MAX_TESTS,
        selected,
        measure: '条',
        noun: NOUN,
        example: FILTER_EXAMPLE,
      }),
    )
  }
}
