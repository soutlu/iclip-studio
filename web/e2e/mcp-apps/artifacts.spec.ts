import { readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { MCP_CARD_DIR, MCP_CARDS } from '../../vite/mcp-apps-host.ts'

// 单张卡片约 700–850 KB；超过 900 KB 说明带进了不该带的东西（路由、请求客户端、编辑器等）
const MAX_BYTES = 900_000

test('三份卡片产物存在、自包含、没有网页字体，体积不超过 900 KB', () => {
  for (const card of MCP_CARDS) {
    const file = path.join(MCP_CARD_DIR, `${card}.html`)
    const html = readFileSync(file, 'utf8')
    expect.soft(statSync(file).size, card).toBeLessThanOrEqual(MAX_BYTES)
    expect.soft(html, card).not.toMatch(/<script[^>]*\ssrc=/i)
    expect.soft(html, card).not.toMatch(/<link[^>]*\shref=/i)
    const styles = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]).join('')
    expect.soft(styles, card).not.toBe('')
    expect.soft(styles, card).not.toContain('@font-face')
  }
})
