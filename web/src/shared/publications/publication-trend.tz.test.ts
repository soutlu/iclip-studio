import { describe, expect, it } from 'vitest'
import { COMPUTER_ZONES, simulateComputerZone } from '@/testing/computer-zone'
import { figureText } from './publication-format'
import { readingAt, readingText, tickLabel, trendSteps, type TrendMode } from './publication-trend'
import type { MetricKey, PublicationDaily } from './publications.api'

/** 接口按 UTC+8 归日；读取时刻取在 UTC+8 凌晨 1 点，洛杉矶那时还是前一天。 */
const snapshot = (day: string, values: PublicationDaily['values']): PublicationDaily => ({
  added: {},
  capturedAt: new Date(`${day}T01:00:00+08:00`).toISOString(),
  day,
  since: null,
  values,
})

const views = (day: string, count: number) => snapshot(day, { views: count })

// UTC+8 的 12 月 16 日 00:30，洛杉矶还是 15 日
const PUBLISHED_AT = '2026-12-15T16:30:00Z'

const steps = (
  daily: PublicationDaily[],
  metric: MetricKey = 'views',
  publishedAt: string | null = PUBLISHED_AT,
) => trendSteps({ daily, publishedAt }, metric)

/** 指着第 `at` 格（不指时为 null）时，图上方写的大数字、日期和旁边那个数。 */
const read = (
  daily: PublicationDaily[],
  at: number | null,
  mode: TrendMode,
  metric: MetricKey = 'views',
) => {
  const reading = readingAt(steps(daily, metric), at)
  if (reading === undefined) throw new Error('没有可读的一天')
  const { figure, other, when } = readingText(metric, mode, reading)
  return [figureText(figure), when, `${other.name} ${figureText(other.figure)}`]
}

describe.each(COMPUTER_ZONES)('电脑时区 $zone 看发布趋势', ({ offsetMinutes, zone }) => {
  simulateComputerZone(zone, offsetMinutes)

  it('从发布那一刻的 0 排起，一天一格，按 UTC+8 归日', () => {
    const days = steps([views('2026-12-17', 62), views('2026-12-18', 69)])
    expect(days.map(tickLabel)).toEqual(['发布', '12/17', '12/18'])
    expect(days.map(({ total }) => total)).toEqual([0, 62, 69])
    expect(days.map(({ added }) => added)).toEqual([null, 62, 7])
  })

  it('发布当天就有快照时，这一天自己占一格；不知道发布时刻时从第一份快照排起', () => {
    const daily = [views('2026-12-16', 20), views('2026-12-17', 62)]
    expect(steps(daily).map(tickLabel)).toEqual(['发布', '12/16', '12/17'])
    expect(steps(daily.slice(1), 'views', null).map(tickLabel)).toEqual(['发布', '12/17'])
  })

  it('没有取到的日子留空，它的新增算进下一份，指着它时读下一份', () => {
    const daily = [views('2026-12-17', 100), views('2026-12-20', 160)]
    const days = steps(daily)
    expect(days.map(({ total }) => total)).toEqual([0, 100, null, null, 160])
    expect(days.at(-1)).toMatchObject({ added: 60, span: 3 })
    expect(read(daily, 2, 'added')).toEqual(['+60', '12/18 至 12/20', '累计 160'])
  })

  it('发布几天后才有第一份快照，缺的几天也占格', () => {
    const daily = [views('2026-12-19', 300)]
    expect(steps(daily).map(tickLabel)).toEqual(['发布', '12/17', '12/18', '12/19'])
    expect(read(daily, null, 'total')).toEqual(['300', '12/17 至 12/19', '新增 +300'])
  })

  it('不指着图时读最新一份，指着「发布」时读第一份；合计几天的写起止两天', () => {
    const daily = [views('2026-12-17', 62), views('2026-12-31', 80), views('2027-01-02', 90)]
    expect(read(daily, null, 'total')).toEqual(['90', '1/1 至 1/2', '新增 +10'])
    expect(read(daily, 0, 'total')).toEqual(['62', '12 月 17 日', '新增 +62'])
    expect(read([views('2026-12-30', 80), views('2027-01-01', 90)], null, 'total')[1]).toBe(
      '12/31 至 1/1',
    )
  })

  it('被取消的点赞写成负数，没有变化写 0', () => {
    const daily = [3, 1, 1].map((reactions, index) =>
      snapshot(`2026-12-${17 + index}`, { reactions }),
    )
    expect(read(daily, 2, 'added', 'reactions')).toEqual(['−2', '12 月 18 日', '累计 1'])
    expect(read(daily, 3, 'added', 'reactions')).toEqual(['0', '12 月 19 日', '累计 1'])
  })

  it('总观看时长不满一小时写分钟，满一小时写小时，过万写成万小时', () => {
    const daily = [8.2, 98.2, 960_000].map((totalTimeWatched, index) =>
      snapshot(`2026-12-${17 + index}`, { totalTimeWatched }),
    )
    expect(read(daily, 1, 'total', 'totalTimeWatched')[0]).toBe('8.2 分钟')
    expect(read(daily, 2, 'total', 'totalTimeWatched')).toEqual([
      '1.6 小时',
      '12 月 18 日',
      '新增 +1.5 小时',
    ])
    expect(read(daily, 3, 'total', 'totalTimeWatched')[0]).toBe('1.6 万小时')
  })

  it('平台没给这一项的那天当作没有取到', () => {
    const daily = [
      snapshot('2026-12-17', { views: 5 }),
      snapshot('2026-12-18', { reactions: 2, views: 9 }),
    ]
    expect(steps(daily, 'reactions').map(({ total }) => total)).toEqual([0, null, 2])
  })
})
