import { formatLocalDate } from '@/shared/lib/date-range'
import { niceTicks, type ChartModel, type ChartPoint } from '@/shared/ui/chart'
import { METRICS, addedText, countText, dayParts, nextDay } from './publication-format'
import type { MetricKey, PublicationDaily } from './publications.api'

/** 趋势图看什么：`added` 每日新增（柱状），`total` 每天的累计值（折线）。 */
export type TrendMode = 'added' | 'total'

const dayLabel = (day: string) => {
  const { date, month } = dayParts(day)
  return `${month}月${date}日`
}

/** 读取时刻在本机时区的日期，`YYYY-MM-DD`。 */
const localDay = (iso: string) => formatLocalDate(new Date(iso))

/**
 * 趋势图的数据：第一份到最后一份快照之间按本机日期逐日排开，没有快照的日子留空；给了 `days` 只留最后这么多天。
 * 新增是较上一份快照的增量，累计是那一天的累计值；两种的悬停卡片都写出这一天的新增与累计。
 * 日期取每份快照读取时刻的本机日期（接口的 `day` 是按北京时间归日用的）；同一本机日期有两份时只画后一份。
 */
export const trendModel = (
  daily: readonly PublicationDaily[],
  metric: MetricKey,
  { days, mode }: { mode: TrendMode; days?: number | undefined },
): ChartModel => {
  const look = METRICS[metric]
  const byDay = new Map<string, { item: PublicationDaily; since: string | null }>()
  daily.forEach((item, index) => {
    const previous = daily[index - 1]
    byDay.set(localDay(item.capturedAt), {
      item,
      since: previous === undefined ? null : localDay(previous.capturedAt),
    })
  })
  const all: ChartPoint[] = []
  const firstItem = daily[0]
  const lastItem = daily.at(-1)
  const first = firstItem === undefined ? undefined : localDay(firstItem.capturedAt)
  const last = lastItem === undefined ? undefined : localDay(lastItem.capturedAt)
  for (
    let day = first;
    day !== undefined && last !== undefined && day <= last;
    day = nextDay(day)
  ) {
    const found = byDay.get(day)
    const item = found?.item
    const added = item?.added[metric]
    const total = item?.values[metric]
    const since = found?.since ?? null
    const { date, month } = dayParts(day)
    all.push({
      inactive: false,
      key: day,
      line: null,
      parts: null,
      rows:
        item === undefined
          ? [{ name: '这一天没有数据', value: '—' }]
          : [
              {
                name: `新增${look.label}`,
                value: added === undefined ? '暂无' : addedText(metric, added),
              },
              { name: '累计', value: total === undefined ? '暂无' : look.format(total) },
            ],
      slow: null,
      tick: `${month}/${date}`,
      // 第一份快照的新增就是发布以来的累计；不是紧接前一天的新增写明从哪天算起
      title:
        item === undefined || (since !== null && nextDay(since) === day)
          ? dayLabel(day)
          : since === null
            ? `${dayLabel(day)}（发布以来）`
            : `${dayLabel(day)}（自 ${dayLabel(since)} 起）`,
      value: (mode === 'added' ? added : total) ?? null,
    })
  }
  // 先按整段算好每格的标题再截取，截掉的日子仍能写进「自某天起」
  const points = days === undefined ? all : all.slice(-days)
  const values = points.flatMap((point) => (point.value === null ? [] : [point.value]))
  const low = Math.min(0, ...values)
  const high = Math.max(0, ...values)
  const integer = metric !== 'totalTimeWatched'
  const yTicks = niceTicks(low, Math.max(high * 1.08, low + (integer ? 4 : 1)), 4, integer)
  return {
    area: false,
    axis: (value) => (metric === 'totalTimeWatched' ? look.format(value) : countText(value)),
    baseline: null,
    dayMarks: false,
    hasLine: false,
    hasSlow: false,
    hourly: false,
    kind: mode === 'added' ? 'bar' : 'line',
    partColors: [],
    points,
    yTicks,
  }
}
