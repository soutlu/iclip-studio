import type { TestProject } from 'vitest/node'
import { isTestRunLimited, overLimitMessage } from './test-run-limit.ts'

const MAX_FILES = 3

// 挂成 globalSetup 而不是 reporter：命令行的 --reporter 会整个替换配置里的 reporter，globalSetup 不受影响。
// 它在主进程里、选中的文件已经登记之后、开跑之前执行；每个参与的项目各执行一次，所以数的是全局登记的文件。
// 打印后直接退出，不抛错：抛出的错误会被当成「未处理错误」连同整段调用栈打出来。
export const setup = (project: TestProject): void => {
  if (!isTestRunLimited()) return
  const selected = project.vitest.state.getPaths().length
  if (selected <= MAX_FILES) return
  console.error(
    overLimitMessage({
      limit: MAX_FILES,
      selected,
      measure: '个',
      noun: '测试文件',
      example: 'pnpm test src/shared/ui/switch/switch.test.tsx',
    }),
  )
  process.exit(1)
}
