/// <reference lib="dom" />

import { readFileSync } from 'node:fs'
import path from 'node:path'
import { test as base, expect, type FrameLocator, type Page } from '@playwright/test'
import type { HostLog, HostScenario, ToolResultJson } from '../../src/testing/mcp-host/scenario'

// 卡片端到端：假宿主页（mcp-apps/host.html）按后端同样的 CSP 嵌入构建好的单文件卡片，工具应答默认取自
// contract/mcp-views 的样例；用例按需改场景、改某次应答，再从 window.hostLog 读卡片对宿主做了什么。

const WEB = path.resolve(import.meta.dirname, '../..')
const CONTRACT = path.resolve(WEB, '../contract/mcp-views')

/** 读一份后端产出的视图样例（`drafts`、`task-list`、`task-detail`、`style`）。 */
export const sample = <T = Record<string, unknown>>(name: string): T =>
  JSON.parse(readFileSync(path.join(CONTRACT, `${name}.json`), 'utf8')) as T

export const textResult = (data: Record<string, unknown>, meta?: Record<string, unknown>) =>
  ({
    content: [{ text: JSON.stringify(data), type: 'text' }],
    structuredContent: data,
    ...(meta === undefined ? {} : { _meta: meta }),
  }) satisfies ToolResultJson

export const errorResult = (text: string) =>
  ({ content: [{ text, type: 'text' }], isError: true }) satisfies ToolResultJson

/** 整批被拒的报错，同后端：文字逐张列出，`_meta.error.problems` 带逐张的编号、错误码与那句话。 */
export const refusedResult = (
  text: string,
  problems: { number: number; code: string; message: string }[],
) =>
  ({
    ...errorResult(text),
    _meta: { error: { code: 'task_batch_refused', problems } },
  }) satisfies ToolResultJson

const IMAGE = readFileSync(path.join(WEB, 'src/testing/mocks/assets/loafers.webp'))
const VIDEO = readFileSync(path.join(WEB, 'src/testing/fixtures/sample-video.mp4'))

type Responder = (
  name: string,
  args: Record<string, unknown>,
) => ToolResultJson | null | Promise<ToolResultJson | null>

type CardOptions = Partial<HostScenario> & { respond?: Responder }

/** 打开假宿主并嵌入一张卡片，返回卡片所在的 iframe。 */
export const openCard = async (page: Page, { respond, ...scenario }: CardOptions) => {
  await page.addInitScript((given) => {
    window.cardScenario = given
  }, scenario)
  if (respond !== undefined) {
    await page.exposeFunction('respondFromTest', respond)
    await page.addInitScript(() => {
      const fromTest = (window as unknown as { respondFromTest: Responder }).respondFromTest
      window.respondToCard = (name, args) => fromTest(name, args)
    })
  }
  await page.goto('/mcp-apps/host.html')
  const card = page.frameLocator('iframe')
  await expect(card.locator('section').first()).toBeVisible()
  return card
}

export const hostLog = async (page: Page): Promise<HostLog> => {
  const log = await page.evaluate(() => window.hostLog)
  if (log === undefined) throw new Error('假宿主没有加载')
  return log
}

/** 宿主收到的工具调用，只取名字与参数。 */
export const callsOf = async (page: Page) => (await hostLog(page)).calls

/** 卡片文档的横向溢出像素。 */
export const horizontalOverflow = (page: Page) => {
  const frame = page.frames().find((each) => each.url().includes('/cards/'))
  if (frame === undefined) throw new Error('找不到卡片 iframe')
  return frame.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  )
}

export type Card = FrameLocator

type HostOptions = {
  /** 用例故意让假宿主拒绝调用或应答时设为真，收尾不再因此判失败。 */
  expectRejections: boolean
}

/**
 * 每个用例：样例里的假域名媒体由本地素材应答；页面（含卡片）出现任何 CSP 违规或未捕获的异常，
 * 或假宿主拒绝了卡片的工具调用或给卡片的应答（见 `HostLog.rejected`），即判失败。
 */
export const test = base.extend<HostOptions>({
  expectRejections: [false, { option: true }],
  page: async ({ expectRejections, page }, provide) => {
    const problems: string[] = []
    page.on('console', (message) => {
      if (/Content Security Policy|Refused to/i.test(message.text())) problems.push(message.text())
    })
    page.on('pageerror', (error) => problems.push(error.message))
    await page.route('https://images.example.test/**', (route) =>
      route.fulfill({ body: IMAGE, contentType: 'image/webp' }),
    )
    await page.route('https://cdn.example.test/**', (route) =>
      /\.mp4(?:$|\?)/.test(route.request().url())
        ? route.fulfill({ body: VIDEO, contentType: 'video/mp4' })
        : route.fulfill({ body: IMAGE, contentType: 'image/webp' }),
    )
    await provide(page)
    expect(problems, '卡片页出现 CSP 违规或未捕获的异常').toEqual([])
    if (!expectRejections) {
      const rejected = await page.evaluate(() => window.hostLog?.rejected ?? [])
      expect(rejected, '假宿主拒绝了卡片的工具调用或给卡片的应答').toEqual([])
    }
  },
})

export { expect }
