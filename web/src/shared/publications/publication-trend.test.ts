import { describe, expect, it } from 'vitest'
import { formatLocalDate } from '@/shared/lib/date-range'
import { trendModel } from './publication-trend'
import type { PublicationDaily } from './publications.api'

// 期望值都按本机时区从读取时刻推出，不写死某个时区的结果
const local = (iso: string) => formatLocalDate(new Date(iso))
const label = (iso: string) => {
  const date = new Date(iso)
  return `${date.getMonth() + 1}月${date.getDate()}日`
}
const tick = (iso: string) => {
  const date = new Date(iso)
  return `${date.getMonth() + 1}/${date.getDate()}`
}

/** `day` 故意给一个与读取时刻对不上的归日日期，图上的日期只能来自 `capturedAt`。 */
const snapshot = (capturedAt: string, views: number, added: number): PublicationDaily => ({
  added: { views: added },
  capturedAt,
  day: '2026-01-01',
  since: null,
  values: { views },
})

describe('trendModel', () => {
  const FIRST = '2026-12-16T12:00:00Z'
  const THIRD = '2026-12-18T12:00:00Z'

  it('按读取时刻的本机日期连续排开，没有快照的日子留空，隔天的新增写明从哪天起', () => {
    const { points } = trendModel([snapshot(FIRST, 100, 100), snapshot(THIRD, 160, 60)], 'views')

    expect(points.map((point) => point.key)).toEqual([
      local(FIRST),
      local(new Date(Date.parse(FIRST) + 86_400_000).toISOString()),
      local(THIRD),
    ])
    expect(points.map((point) => point.value)).toEqual([100, null, 60])
    expect(points[0]?.tick).toBe(tick(FIRST))
    expect(points[0]?.title).toBe(`${label(FIRST)}（发布以来）`)
    expect(points[1]?.rows).toEqual([{ name: '这一天没有数据', value: '—' }])
    expect(points[2]?.title).toBe(`${label(THIRD)}（自 ${label(FIRST)} 起）`)
    expect(points[2]?.rows).toEqual([
      { name: '新增播放', value: '+60' },
      { name: '累计', value: '160' },
    ])
  })

  it('紧接前一天的新增只写日期；同一本机日期的两份只画后一份', () => {
    const SECOND = '2026-12-17T12:00:00Z'
    const LATER = '2026-12-17T12:05:00Z'
    const next = trendModel([snapshot(FIRST, 100, 100), snapshot(SECOND, 130, 30)], 'views')
    expect(next.points[1]?.title).toBe(label(SECOND))

    const { points } = trendModel(
      [snapshot(FIRST, 100, 100), snapshot(SECOND, 130, 30), snapshot(LATER, 131, 1)],
      'views',
    )
    expect(points.map((point) => point.key)).toEqual([local(FIRST), local(SECOND)])
    expect(points.map((point) => point.value)).toEqual([100, 1])
  })

  it('只有一份快照时也画一格', () => {
    const { points } = trendModel([snapshot(THIRD, 100, 100)], 'views')
    expect(points.map((point) => [point.key, point.value])).toEqual([[local(THIRD), 100]])
  })
})
