import { formatLocalDate } from '@/shared/lib/date-range'
import { niceTicks, type ChartModel, type ChartPoint } from '@/shared/ui/chart'
import { METRICS, addedText, countText, dayParts, nextDay } from './publication-format'
import type { MetricKey, PublicationDaily } from './publications.api'

const dayLabel = (day: string) => {
  const { date, month } = dayParts(day)
  return `${month}月${date}日`
}

/** 读取时刻在本机时区的日期，`YYYY-MM-DD`。 */
const localDay = (iso: string) => formatLocalDate(new Date(iso))

/**
 * 按日新增柱状图的数据：第一份到最后一份快照之间按本机日期逐日排开，没有快照的日子留空；每格是较上一份快照的新增。
 * 日期取每份快照读取时刻的本机日期（接口的 `day` 是按北京时间归日用的）；同一本机日期有两份时只画后一份。
 */
export const trendModel = (daily: readonly PublicationDaily[], metric: MetricKey): ChartModel => {
  const look = METRICS[metric]
  const byDay = new Map<string, { item: PublicationDaily; since: string | null }>()
  daily.forEach((item, index) => {
    const previous = daily[index - 1]
    byDay.set(localDay(item.capturedAt), {
      item,
      since: previous === undefined ? null : localDay(previous.capturedAt),
    })
  })
  const points: ChartPoint[] = []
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
    points.push({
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
      value: added ?? null,
    })
  }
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
    kind: 'bar',
    partColors: [],
    points,
    yTicks,
  }
}
