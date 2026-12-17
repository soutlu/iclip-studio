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
  it('日期按北京时间：UTC 还在去年最后一天时已是新年第一天', () => {
    const now = new Date('2026-12-31T16:00:00Z')
    expect(businessToday(now)).toBe('2027-01-01')
    expect(taskTitlePreview(parts, now)).toBe('20270101_DREAM PAIRS_SDFA24014W_TikTok_US')
  })

  it.each([
    ['2026-03-31T12:00:00Z', '20260331'],
    ['2026-03-31T16:00:00Z', '20260401'],
    ['2026-09-30T15:59:00Z', '20260930'],
    ['2026-09-30T16:00:00Z', '20261001'],
  ])('%s 落在 %s', (at, head) => {
    expect(taskTitlePreview(parts, new Date(at))).toBe(`${head}_DREAM PAIRS_SDFA24014W_TikTok_US`)
  })

  it('空的段跳过：没有品牌、平台', () => {
    const now = new Date('2026-12-16T04:00:00Z')
    expect(taskTitlePreview({ ...parts, brandName: null, platform: '  ' }, now)).toBe(
      '20261216_SDFA24014W_US',
    )
  })

  it('有编号时编号排在平台之后、国家之前', () => {
    const now = new Date('2026-12-16T04:00:00Z')
    expect(taskTitlePreview({ ...parts, number: 10087 }, now)).toBe(
      '20261216_DREAM PAIRS_SDFA24014W_TikTok_10087_US',
    )
  })

  it('多款只用第一款；第一款款号为空时没有标题', () => {
    const now = new Date('2026-12-16T04:00:00Z')
    expect(taskTitlePreview({ ...parts, styleNos: ['SDLS26012W', 'SDKB2307W'] }, now)).toBe(
      '20261216_DREAM PAIRS_SDLS26012W_TikTok_US',
    )
    expect(taskTitlePreview({ ...parts, styleNos: ['', 'SDKB2307W'] }, now)).toBeNull()
  })
})
