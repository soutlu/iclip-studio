import { describe, expect, it } from 'vitest'
import { COMPUTER_ZONES, simulateComputerZone } from '@/testing/computer-zone'
import { trendModel } from './publication-trend'
import type { PublicationDaily } from './publications.api'

/** 接口按 UTC+8 归日；读取时刻取在 UTC+8 凌晨 1 点，洛杉矶那时还是前一天。 */
const snapshot = (
  day: string,
  since: string | null,
  views: number,
  added: number,
): PublicationDaily => ({
  added: { views: added },
  capturedAt: new Date(`${day}T01:00:00+08:00`).toISOString(),
  day,
  since,
  values: { views },
})

const ADDED = { mode: 'added' } as const
const TOTAL = { mode: 'total' } as const

describe.each(COMPUTER_ZONES)('电脑时区 $zone 看发布趋势', ({ offsetMinutes, zone }) => {
  simulateComputerZone(zone, offsetMinutes)

  it('按接口的日期连续排开，没有快照的日子留空，隔天的新增写明从哪天起', () => {
    const { kind, points } = trendModel(
      [snapshot('2026-12-16', null, 100, 100), snapshot('2026-12-18', '2026-12-16', 160, 60)],
      'views',
      ADDED,
    )

    expect(kind).toBe('bar')
    expect(points.map((point) => point.key)).toEqual(['2026-12-16', '2026-12-17', '2026-12-18'])
    expect(points.map((point) => point.value)).toEqual([100, null, 60])
    expect(points.map((point) => point.tick)).toEqual(['12/16', '12/17', '12/18'])
    expect(points[0]?.title).toBe('12月16日（发布以来）')
    expect(points[1]?.rows).toEqual([{ name: '这一天没有数据', value: '—' }])
    expect(points[2]?.title).toBe('12月18日（自 12月16日 起）')
    expect(points[2]?.rows).toEqual([
      { name: '新增播放', value: '+60' },
      { name: '累计', value: '160' },
    ])
  })

  it('紧接前一天的新增只写日期', () => {
    const { points } = trendModel(
      [snapshot('2026-12-16', null, 100, 100), snapshot('2026-12-17', '2026-12-16', 130, 30)],
      'views',
      ADDED,
    )
    expect(points[1]?.title).toBe('12月17日')
  })

  it('累计画成折线，每格是当天的累计值，缺的日子留空', () => {
    const { kind, points } = trendModel(
      [snapshot('2026-12-16', null, 100, 100), snapshot('2026-12-18', '2026-12-16', 160, 60)],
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
    const daily = [
      snapshot('2026-12-30', null, 500, 500),
      snapshot('2026-12-31', '2026-12-30', 520, 20),
      snapshot('2027-01-02', '2026-12-31', 560, 40),
      snapshot('2027-01-03', '2027-01-02', 590, 30),
    ]

    const { points } = trendModel(daily, 'views', { days: 3, mode: 'total' })
    expect(points.map((point) => point.key)).toEqual(['2027-01-01', '2027-01-02', '2027-01-03'])
    expect(points.map((point) => point.value)).toEqual([null, 560, 590])
    expect(points[1]?.title).toBe('1月2日（自 12月31日 起）')

    // 刻度只照留下的几天定，截掉的第一天的 500 不撑高纵轴
    const added = trendModel(daily, 'views', { days: 3, mode: 'added' })
    expect(added.points.map((point) => point.value)).toEqual([null, 40, 30])
    expect(added.yTicks.at(-1)).toBeLessThan(100)

    // 天数比数据长时照实画出全部
    expect(trendModel(daily, 'views', { days: 14, mode: 'added' }).points).toHaveLength(5)
  })

  it.each([ADDED, TOTAL])('只有一份快照时也画一格（%o）', (options) => {
    const { points } = trendModel([snapshot('2026-12-18', null, 100, 100)], 'views', options)
    expect(points.map((point) => [point.key, point.value])).toEqual([['2026-12-18', 100]])
  })
})
