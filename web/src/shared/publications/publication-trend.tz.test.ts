import { describe, expect, it } from 'vitest'
import { COMPUTER_ZONES, simulateComputerZone } from '@/testing/computer-zone'
import { trendModel, trendSpan } from './publication-trend'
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

const ADDED = { days: 14, mode: 'added' } as const
const TOTAL = { days: 14, mode: 'total' } as const

describe.each(COMPUTER_ZONES)('电脑时区 $zone 看发布趋势', ({ offsetMinutes, zone }) => {
  simulateComputerZone(zone, offsetMinutes)

  it('按接口的日期连续排开，没有快照的日子留空，隔天的新增写明从哪天起', () => {
    const { kind, points } = trendModel(
      [snapshot('2026-12-16', null, 100, 100), snapshot('2026-12-18', '2026-12-16', 160, 60)],
      'views',
      ADDED,
    )

    expect(kind).toBe('bar')
    expect(points.map((point) => point.value).slice(0, 3)).toEqual([100, null, 60])
    expect(points.map((point) => point.tick).slice(0, 3)).toEqual(['12/16', '12/17', '12/18'])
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
    expect(points.map((point) => point.value).slice(0, 3)).toEqual([100, null, 160])
    expect(points[2]?.rows).toEqual([
      { name: '新增播放', value: '+60' },
      { name: '累计', value: '160' },
    ])
  })

  it('刚发布的帖子至少排满 7 天，数值直接写在图上，后面的日子空着', () => {
    const { points } = trendModel(
      [
        snapshot('2026-12-30', null, 12_400, 12_400),
        snapshot('2026-12-31', '2026-12-30', 12_402, 2),
      ],
      'views',
      ADDED,
    )
    expect(points.map((point) => point.tick)).toEqual([
      '12/30',
      '12/31',
      '1/1',
      '1/2',
      '1/3',
      '1/4',
      '1/5',
    ])
    expect(points.map((point) => point.label)).toEqual(['1.2万', '2', ...Array(5).fill(undefined)])
    // 还没到的日子只占位，不说「没有数据」
    expect(points[6]?.rows).toEqual([])
  })

  it('超过 7 天时只留最后几天，留下的第一格仍写明从哪天起', () => {
    // 12 月 24 日到次年 1 月 3 日，1 月 1 日没有取到
    const daily = [
      snapshot('2026-12-24', null, 500, 500),
      ...[25, 26, 27, 28, 29, 30, 31].map((date, index) =>
        snapshot(`2026-12-${date}`, `2026-12-${date - 1}`, 510 + index * 10, 10),
      ),
      snapshot('2027-01-02', '2026-12-31', 610, 40),
      snapshot('2027-01-03', '2027-01-02', 640, 30),
    ]
    expect(trendSpan(daily)).toBe(11)

    const week = trendModel(daily, 'views', { days: 7, mode: 'total' })
    expect(week.points.map((point) => point.key).at(0)).toBe('2026-12-28')
    expect(week.points.map((point) => point.value)).toEqual([540, 550, 560, 570, null, 610, 640])
    expect(week.points[5]?.title).toBe('1月2日（自 12月31日 起）')

    // 刻度只照留下的几天定，截掉的第一天的 500 不撑高纵轴
    const added = trendModel(daily, 'views', { days: 10, mode: 'added' })
    expect(added.points).toHaveLength(10)
    expect(added.yTicks.at(-1)).toBeLessThan(100)

    // 天数比数据长时照实画出全部；格子多了改看纵轴，不再逐格写数
    const all = trendModel(daily, 'views', ADDED)
    expect(all.points).toHaveLength(11)
    expect(all.points.every((point) => point.label === undefined)).toBe(true)
  })

  it('被取消的点赞写成负数，零线以下不留空', () => {
    const { points, yTicks } = trendModel(
      [snapshot('2026-12-16', null, 3, 3), snapshot('2026-12-17', '2026-12-16', 1, -2)],
      'views',
      ADDED,
    )
    expect(points.map((point) => point.label).slice(0, 2)).toEqual(['3', '−2'])
    expect(yTicks[0]).toBe(0)
  })

  it('总观看时长按图上最大的数选分钟或小时，并给出单位', () => {
    const watched = (day: string, since: string | null, total: number, added: number) => ({
      ...snapshot(day, since, 0, 0),
      added: { totalTimeWatched: added },
      values: { totalTimeWatched: total },
    })
    const chart = (daily: PublicationDaily[]) => trendModel(daily, 'totalTimeWatched', ADDED)
    const labels = (daily: PublicationDaily[]) =>
      chart(daily).points.flatMap(({ label }) => label ?? [])

    const first = [watched('2026-12-16', null, 8.2, 8.2)]
    expect(labels(first)).toEqual(['8.2'])
    expect(chart(first).unit).toBe('分钟')

    const busy = [
      watched('2026-12-16', null, 7200, 7200),
      watched('2026-12-17', '2026-12-16', 7290, 90),
      watched('2026-12-18', '2026-12-17', 7290.2, 0.2),
    ]
    expect(labels(busy)).toEqual(['120', '1.5', '<0.01'])
    expect(chart(busy).unit).toBe('小时')

    // 累计早过了一小时，近几天每天只多半分钟：刻度用分钟，读得出差别
    const quiet = [
      watched('2026-12-01', null, 120, 120),
      ...Array.from({ length: 19 }, (_, index) => {
        const date = (day: number) => `2026-12-${String(day).padStart(2, '0')}`
        return watched(date(index + 2), date(index + 1), 120.5 + index / 2, 0.5)
      }),
    ]
    const { axis, unit, yTicks } = chart(quiet)
    expect(unit).toBe('分钟')
    expect(new Set(yTicks.map(axis)).size).toBe(yTicks.length)

    const hours = trendModel(quiet, 'totalTimeWatched', TOTAL)
    expect(hours.unit).toBe('小时')
    expect(hours.yTicks.map(hours.axis).slice(0, 2)).toEqual(['0', '1'])
  })
})
