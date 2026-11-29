// 本地限流锁的共用判断与文案：端到端（playwright.config.ts）和单测（vitest.config.ts）的锁都从这里取。
// 上限与规则见根 AGENTS.md「本地按需验证原则」。

/** 这次运行是否受本地限流锁约束：CI 上（`CI` 有值）和开发者本人解锁时不受约束。 */
export const isTestRunLimited = (): boolean =>
  !process.env['CI'] && process.env['ALLOW_FULL_TEST'] !== '1'

/** 拦下时的后半句：该只跑哪些，附一条能照抄的命令。 */
export const narrowRunHint = (noun: string, example: string): string =>
  `只点名跑本次新写或改过的${noun}（例如 ${example}）；未涉及时跑完静态与类型检查即可推送交由 CI，勿分批循环跑全套。`

interface OverLimit {
  limit: number
  selected: number
  /** 量词，例如「个」「条」 */
  measure: string
  /** 被数的东西，例如「测试文件」「端到端用例」 */
  noun: string
  example: string
}

/** 选中的数量超过上限时的整句说明。 */
export const overLimitMessage = ({ limit, selected, measure, noun, example }: OverLimit): string =>
  `本地一次最多跑 ${limit} ${measure}${noun}，这次选中了 ${selected} ${measure}。${narrowRunHint(noun, example)}`
