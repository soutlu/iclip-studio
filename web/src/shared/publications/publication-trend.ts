import { niceTicks, type ChartModel, type ChartPoint } from '@/shared/ui/chart'
import {
  METRICS,
  addedText,
  compactCount,
  dayParts,
  durationFigure,
  nextDay,
} from './publication-format'
import type { MetricKey, PublicationDaily } from './publications.api'

/** 趋势图看什么：`added` 每日新增（柱状），`total` 每天的累计值（折线）。 */
export type TrendMode = 'added' | 'total'

/** `unit` 是图上各数的单位，图上不写，由调用方标明；计数没有单位。 */
type TrendModel = ChartModel & { unit: string | null }

const DAY_MS = 86_400_000

const dayLabel = (day: string) => {
  const { date, month } = dayParts(day)
  return `${month}月${date}日`
}

/** 趋势图至少排这么多天，刚发布的帖子后面几天先空着；不超过这么多天时数值直接写在图上。 */
export const SHORT_TREND_DAYS = 7

/** 第一份到最后一份快照跨了多少天。 */
export const trendSpan = (daily: readonly PublicationDaily[]): number => {
  const first = daily[0]?.day
  const last = daily.at(-1)?.day
  return first === undefined || last === undefined
    ? 0
    : Math.round((Date.parse(last) - Date.parse(first)) / DAY_MS) + 1
}

// 刻度栏只放得下五位数，上万的写成「15万」
const axisText = (value: number) =>
  Math.abs(value) >= 1e4 ? `${value / 1e4}万` : value.toLocaleString('zh-CN')

/**
 * 趋势图的数据：从第一份快照起按接口的 `day`（UTC+8 归日）逐日排开，至少排满 {@link SHORT_TREND_DAYS} 天，没有快照的
 * 日子留空、最后一份快照之后的只占位；再长的只留最后 `days` 天。新增是较上一份快照（`since` 那天）的增量，累计是那一天的累计值；两种的悬停卡片都写出
 * 这一天的新增与累计。
 */
export const trendModel = (
  daily: readonly PublicationDaily[],
  metric: MetricKey,
  { days, mode }: { mode: TrendMode; days: number },
): TrendModel => {
  const look = METRICS[metric]
  const byDay = new Map(daily.map((item) => [item.day, item]))
  const all: ChartPoint[] = []
  const first = daily[0]?.day
  const last = daily.at(-1)?.day
  for (
    let day = first;
    day !== undefined && last !== undefined && (day <= last || all.length < SHORT_TREND_DAYS);
    day = nextDay(day)
  ) {
    const item = byDay.get(day)
    const added = item?.added[metric]
    const total = item?.values[metric]
    const since = item?.since ?? null
    const { date, month } = dayParts(day)
    all.push({
      inactive: false,
      key: day,
      line: null,
      parts: null,
      rows:
        item === undefined
          ? day > last
            ? []
            : [{ name: '这一天没有数据', value: '—' }]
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
  const points = all.slice(-days)
  const labelled = points.length <= SHORT_TREND_DAYS
  const values = points.flatMap((point) => (point.value === null ? [] : [point.value]))
  const low = Math.min(0, ...values)
  const high = Math.max(0, ...values)

  const timed = metric === 'totalTimeWatched'
  const inHours = timed && high >= 60
  const unit = inHours ? 60 : 1
  const labelText = (value: number) => {
    const size = Math.abs(value) / unit
    return `${value < 0 ? '−' : ''}${timed ? durationFigure(size) : compactCount(size)}`
  }
  // 减少的那天不往下画柱，数值写在图上时不给零线以下留地方；最高的一格也不顶满，免得线贴着边被裁掉
  const yTicks = labelled
    ? [0, high > 0 ? high * 1.04 : 1]
    : niceTicks(
        low / unit,
        Math.max((high / unit) * 1.08, low / unit + (timed ? 1 : 4)),
        4,
        !timed,
      ).map((tick) => tick * unit)
  return {
    area: mode === 'total',
    axis: (value) => axisText(value / unit),
    baseline: null,
    dayMarks: false,
    hasLine: false,
    hasSlow: false,
    hourly: false,
    kind: mode === 'added' ? 'bar' : 'line',
    labelled,
    partColors: [],
    points: labelled
      ? points.map((point) =>
          point.value === null ? point : { ...point, label: labelText(point.value) },
        )
      : points,
    unit: timed ? (inHours ? '小时' : '分钟') : null,
    yTicks,
  }
}
