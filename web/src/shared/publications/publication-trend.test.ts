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

const ADDED = { mode: 'added' } as const
const TOTAL = { mode: 'total' } as const
const DAY_MS = 86_400_000

describe('trendModel', () => {
  const FIRST = '2026-12-16T12:00:00Z'
  const THIRD = '2026-12-18T12:00:00Z'

  it('按读取时刻的本机日期连续排开，没有快照的日子留空，隔天的新增写明从哪天起', () => {
    const { kind, points } = trendModel(
      [snapshot(FIRST, 100, 100), snapshot(THIRD, 160, 60)],
      'views',
      ADDED,
    )

    expect(kind).toBe('bar')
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
    const next = trendModel([snapshot(FIRST, 100, 100), snapshot(SECOND, 130, 30)], 'views', ADDED)
    expect(next.points[1]?.title).toBe(label(SECOND))

    const { points } = trendModel(
      [snapshot(FIRST, 100, 100), snapshot(SECOND, 130, 30), snapshot(LATER, 131, 1)],
      'views',
      ADDED,
    )
    expect(points.map((point) => point.key)).toEqual([local(FIRST), local(SECOND)])
    expect(points.map((point) => point.value)).toEqual([100, 1])
  })

  it('累计画成折线，每格是当天的累计值，缺的日子留空', () => {
    const { kind, points } = trendModel(
      [snapshot(FIRST, 100, 100), snapshot(THIRD, 160, 60)],
      'views',
      TOTAL,
    )
    expect(kind).toBe('line')
    expect(points.map((point) => point.value)).toEqual([100, null, 160])
    expect(points[2]?.rows).toEqual([
      { name: '新增播放', value: '+60' },
      { name: '累计', value: '160' },
    ])
  })

  it('给了天数只留最后这么多天，留下的第一格仍写明从哪天起', () => {
    const at = (offset: number) => new Date(Date.parse(FIRST) + offset * DAY_MS).toISOString()
    const daily = [
      snapshot(at(0), 500, 500),
      snapshot(at(1), 520, 20),
      snapshot(at(3), 560, 40),
      snapshot(at(4), 590, 30),
    ]

    const { points } = trendModel(daily, 'views', { days: 3, mode: 'total' })
    expect(points.map((point) => point.key)).toEqual([local(at(2)), local(at(3)), local(at(4))])
    expect(points.map((point) => point.value)).toEqual([null, 560, 590])
    expect(points[1]?.title).toBe(`${label(at(3))}（自 ${label(at(1))} 起）`)

    // 刻度只照留下的几天定，截掉的第一天的 500 不撑高纵轴
    const added = trendModel(daily, 'views', { days: 3, mode: 'added' })
    expect(added.points.map((point) => point.value)).toEqual([null, 40, 30])
    expect(added.yTicks.at(-1)).toBeLessThan(100)

    // 天数比数据长时照实画出全部
    expect(trendModel(daily, 'views', { days: 14, mode: 'added' }).points).toHaveLength(5)
  })

  it.each([ADDED, TOTAL])('只有一份快照时也画一格（%o）', (options) => {
    const { points } = trendModel([snapshot(THIRD, 100, 100)], 'views', options)
    expect(points.map((point) => [point.key, point.value])).toEqual([[local(THIRD), 100]])
  })
})
