import { describe, expect, it } from 'vitest'
import { businessToday, taskTitlePreview } from './task-title'

const parts = {
  brandName: 'DREAM PAIRS',
  country: 'US',
  number: null,
  platform: 'TikTok',
  styleNos: ['SDFA24014W'],
}

describe('自动标题预览', () => {
  it('日期与季度按北京时间：UTC 还在去年最后一天时已是新年第一季度', () => {
    const now = new Date('2026-12-31T16:00:00Z')
    expect(businessToday(now)).toBe('2027-01-01')
    expect(taskTitlePreview(parts, now)).toBe('20270101-Q1-DREAM PAIRS-SDFA24014W-TikTok-US')
  })

  it.each([
    ['2026-03-31T12:00:00Z', '20260331-Q1'],
    ['2026-04-01T00:00:00Z', '20260401-Q2'],
    ['2026-09-30T15:59:00Z', '20260930-Q3'],
    ['2026-09-30T16:00:00Z', '20261001-Q4'],
  ])('%s 落在 %s', (at, head) => {
    expect(taskTitlePreview(parts, new Date(at))).toBe(`${head}-DREAM PAIRS-SDFA24014W-TikTok-US`)
  })

  it('空的段跳过：没有品牌、平台', () => {
    const now = new Date('2026-12-16T04:00:00Z')
    expect(taskTitlePreview({ ...parts, brandName: null, platform: '  ' }, now)).toBe(
      '20261216-Q4-SDFA24014W-US',
    )
  })

  it('有编号时编号排在平台之后、国家之前', () => {
    const now = new Date('2026-12-16T04:00:00Z')
    expect(taskTitlePreview({ ...parts, number: 10087 }, now)).toBe(
      '20261216-Q4-DREAM PAIRS-SDFA24014W-TikTok-10087-US',
    )
  })

  it('多款只用第一款；第一款款号为空时没有标题', () => {
    const now = new Date('2026-12-16T04:00:00Z')
    expect(taskTitlePreview({ ...parts, styleNos: ['SDLS26012W', 'SDKB2307W'] }, now)).toBe(
      '20261216-Q4-DREAM PAIRS-SDLS26012W-TikTok-US',
    )
    expect(taskTitlePreview({ ...parts, styleNos: ['', 'SDKB2307W'] }, now)).toBeNull()
  })
})
