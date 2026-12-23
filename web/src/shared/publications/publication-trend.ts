import { formatBusinessDate } from '@/shared/lib/date-time'
import { METRICS, type Figure } from './publication-format'
import type { MetricKey, Publication } from './publications.api'

/** 趋势图看什么：`total` 每天的累计值（曲线），`added` 每日新增（柱）。 */
export type TrendMode = 'total' | 'added'

/** 趋势图的一格：第 0 格是发布那一刻，之后一天一格。 */
export type TrendStep = {
  at: number
  /** 按 UTC+8 归日的 `YYYY-MM-DD`；第 0 格为 null。 */
  day: string | null
  /** 到这一天的累计值；这一天没有取到时为 null。 */
  total: number | null
  /** 较上一份有数的新增；这一天没有取到时为 null。 */
  added: number | null
  /** 这份新增合计了几天：前面有几天没有取到时大于 1。 */
  span: number
}

/** 有数的一格。 */
export type TrendReading = TrendStep & { day: string; total: number; added: number }

const isReading = (step: TrendStep): step is TrendReading =>
  step.day !== null && step.total !== null && step.added !== null

const shiftDay = (day: string, days: number) =>
  new Date(Date.parse(day) + days * 86_400_000).toISOString().slice(0, 10)

/**
 * 从发布排到最后一份快照，每天一格。发布时各项都是 0，新增是和前一份有数的那天相减；没有取到的日子留空，
 * 它的新增算在下一份里。
 */
export const trendSteps = (
  { daily, publishedAt }: Pick<Publication, 'daily' | 'publishedAt'>,
  metric: MetricKey,
): TrendStep[] => {
  const first = daily[0]?.day
  const last = daily.at(-1)?.day
  if (first === undefined || last === undefined) return []
  const totals = new Map(daily.map(({ day, values }) => [day, values[metric]]))
  const published = publishedAt === null ? first : formatBusinessDate(new Date(publishedAt))
  const steps: TrendStep[] = [{ added: null, at: 0, day: null, span: 0, total: 0 }]
  let before = 0
  let span = 0
  // 发布当天还没有快照时从第二天排起
  let day = published < first ? shiftDay(published, 1) : first
  while (day <= last) {
    const total = totals.get(day) ?? null
    span += 1
    steps.push({
      added: total === null ? null : Number((total - before).toFixed(4)),
      at: steps.length,
      day,
      span,
      total,
    })
    if (total !== null) {
      before = total
      span = 0
    }
    day = shiftDay(day, 1)
  }
  return steps
}

/** 指着第 `at` 格时读哪一天：没有数的格读后面最近的一份，它的新增把这一格算进去了；不指着图时读最新一份。 */
export const readingAt = (steps: readonly TrendStep[], at: number | null) => {
  const readings = steps.filter(isReading)
  return (at === null ? undefined : readings.find((step) => step.at >= at)) ?? readings.at(-1)
}

const dayParts = (day: string) => {
  const [, month = '', date = ''] = day.split('-')
  return { date: Number(date), month: Number(month) }
}

const shortDay = (day: string) => {
  const { date, month } = dayParts(day)
  return `${month}/${date}`
}

/** 图下面的日期，如 `12/17`；第 0 格写「发布」。 */
export const tickLabel = ({ day }: TrendStep) => (day === null ? '发布' : shortDay(day))

/** `12 月 14 日`；合计了几天的写成 `12/13 至 12/14`。 */
const whenLabel = ({ day, span }: TrendReading) => {
  if (span > 1) return `${shortDay(shiftDay(day, 1 - span))} 至 ${shortDay(day)}`
  const { date, month } = dayParts(day)
  return `${month} 月 ${date} 日`
}

/** 新增带正负号，没有变化时不带。 */
const addedFigure = (metric: MetricKey, added: number): Figure => {
  const { number, unit } = METRICS[metric].figure(Math.abs(added))
  return { number: `${added > 0 ? '+' : added < 0 ? '−' : ''}${number}`, unit }
}

/** 图上方写的那一天：大数字与图上画的一致，另一个数写在日期后面。 */
export const readingText = (metric: MetricKey, mode: TrendMode, reading: TrendReading) => {
  const total = METRICS[metric].figure(reading.total)
  const added = addedFigure(metric, reading.added)
  const when = whenLabel(reading)
  return mode === 'total'
    ? { figure: total, other: { figure: added, name: '新增' }, when }
    : { figure: added, other: { figure: total, name: '累计' }, when }
}
