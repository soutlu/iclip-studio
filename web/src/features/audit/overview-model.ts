import type { Metrics, MovingAverages, Overview, OverviewBucket } from './audit.api'
import {
  EMPTY,
  durationParts,
  durationTicks,
  durationTickText,
  fmtCount,
  fmtDayRange,
  fmtDuration,
  fmtLength,
  fmtRate,
  fmtTokens,
  lengthTicks,
  lengthTickText,
  niceTicks,
  percentTickText,
  periodLabel,
  rateTicks,
  tickLabel,
  tokenTickText,
} from './overview-format'

type MovingAverage = NonNullable<MovingAverages['deliveries']>

export const SAMPLES = {
  shots: { cellMin: 3, periodMin: 30, unit: '镜', count: (m: Metrics) => m.shots },
  cycles: {
    cellMin: 2,
    periodMin: 10,
    unit: '段',
    count: (m: Metrics) => m.activeCycleSeconds?.count ?? 0,
  },
  deliveries: { cellMin: 2, periodMin: 10, unit: '件', count: (m: Metrics) => m.deliveries },
  ratedVideos: {
    cellMin: 3,
    periodMin: 30,
    unit: '条',
    count: (m: Metrics) => m.ratedVideos,
  },
  videos: {
    cellMin: 3,
    periodMin: 30,
    unit: '条',
    count: (m: Metrics) => m.upstreamSeconds?.count ?? 0,
  },
} as const

type SampleKey = keyof typeof SAMPLES

const THIN_DELIVERIES = 5

export type ChartKind = 'bar' | 'line' | 'stack' | 'stackbar'

type PartSpec = {
  name: string
  color: string
  raw: (m: Metrics) => number | null
  line: (ma: MovingAverages) => MovingAverage | null
}

type MetricSpec = {
  label: string
  unit: string
  kind: ChartKind
  sample?: SampleKey
  raw: (m: Metrics) => number | null
  line: (ma: MovingAverages) => MovingAverage | null
  format: (value: number) => string
  axis: (value: number, ticks: readonly number[]) => string
  ticks?: (high: number) => number[]
  integer?: boolean
  floor?: number
  baseline?: { value: number; label: string }
  parts?: readonly PartSpec[]
}

const perDelivery = (m: Metrics, tokens: number) =>
  m.deliveries === 0 ? null : tokens / m.deliveries

export const TOKEN_PARTS = [
  {
    name: '输入',
    color: 'var(--color-chart-1)',
    usage: (m: Metrics) => m.usage.inputTokens,
    perDelivery: (ma: MovingAverages) => ma.inputTokensPerDelivery,
  },
  {
    name: '输出',
    color: 'var(--color-chart-3)',
    usage: (m: Metrics) => m.usage.outputTokens,
    perDelivery: (ma: MovingAverages) => ma.outputTokensPerDelivery,
  },
  {
    name: '缓存写入',
    color: 'var(--color-chart-4)',
    usage: (m: Metrics) => m.usage.cacheWriteTokens,
    perDelivery: (ma: MovingAverages) => ma.cacheWriteTokensPerDelivery,
  },
  {
    name: '缓存读取',
    color: 'var(--color-chart-neutral)',
    usage: (m: Metrics) => m.usage.cacheReadTokens,
    perDelivery: (ma: MovingAverages) => ma.cacheReadTokensPerDelivery,
  },
] as const

export const METRICS = {
  deliveries: {
    label: '出片件数',
    unit: '件',
    kind: 'bar',
    raw: (m) => m.deliveries,
    line: (ma) => ma.deliveries,
    format: fmtCount,
    axis: fmtCount,
    integer: true,
  },
  attempts: {
    label: '每镜头重试次数',
    unit: '次',
    kind: 'line',
    sample: 'shots',
    raw: (m) => m.attemptsPerShot,
    line: (ma) => ma.attemptsPerShot,
    format: (v) => v.toFixed(1),
    axis: (v) => v.toFixed(1),
    floor: 1,
    baseline: { value: 1, label: '1 次成功' },
  },
  cycle: {
    label: '单任务平均时长',
    unit: '',
    kind: 'line',
    sample: 'cycles',
    raw: (m) => m.activeCycleSeconds?.avg ?? null,
    line: (ma) => ma.activeCycleSeconds,
    format: fmtDuration,
    axis: durationTickText,
    ticks: durationTicks,
  },
  effective: {
    label: '素材有效率',
    unit: '',
    kind: 'line',
    sample: 'ratedVideos',
    raw: (m) => m.effectiveRate,
    line: (ma) => ma.effectiveRate,
    format: fmtRate,
    axis: percentTickText,
    ticks: rateTicks,
  },
  perDelivery: {
    label: '每件出片 · token',
    unit: 'token',
    kind: 'stack',
    sample: 'deliveries',
    raw: (m) => m.tokensPerDelivery,
    line: (ma) => ma.tokensPerDelivery,
    format: fmtTokens,
    axis: tokenTickText,
    parts: TOKEN_PARTS.map((part) => ({
      color: part.color,
      line: part.perDelivery,
      name: part.name,
      raw: (m: Metrics) => perDelivery(m, part.usage(m)),
    })),
  },
  oneTake: {
    label: '一次通过率',
    unit: '',
    kind: 'line',
    sample: 'shots',
    raw: (m) => m.oneTakeRate,
    line: (ma) => ma.oneTakeRate,
    format: fmtRate,
    axis: percentTickText,
    ticks: rateTicks,
  },
  upstream: {
    label: '视频生成平均时长',
    unit: '',
    kind: 'line',
    sample: 'videos',
    raw: (m) => m.upstreamSeconds?.avg ?? null,
    line: (ma) => ma.upstreamSeconds,
    format: fmtDuration,
    axis: durationTickText,
    ticks: durationTicks,
  },
  producers: {
    label: '使用人次',
    unit: '人',
    kind: 'bar',
    raw: (m) => m.producers,
    line: (ma) => ma.producers,
    format: fmtCount,
    axis: fmtCount,
    integer: true,
  },
  tokens: {
    label: 'token 消耗',
    unit: 'token',
    kind: 'stackbar',
    raw: (m) => m.usage.totalTokens,
    line: (ma) => ma.totalTokens,
    format: fmtTokens,
    axis: tokenTickText,
    parts: TOKEN_PARTS.map((part) => ({
      color: part.color,
      line: () => null,
      name: part.name,
      raw: part.usage,
    })),
  },
  length: {
    label: '总视频生成秒数',
    unit: '',
    kind: 'bar',
    raw: (m) => m.lengthSeconds,
    line: (ma) => ma.lengthSeconds,
    format: fmtLength,
    axis: lengthTickText,
    ticks: lengthTicks,
    integer: true,
  },
} satisfies Record<string, MetricSpec>

export type MetricKey = keyof typeof METRICS

const isBarLike = (kind: ChartKind) => kind === 'bar' || kind === 'stackbar'

export const withUnit = (spec: MetricSpec, value: number | null): string => {
  if (value === null) return '无'
  const shown =
    spec.format === fmtCount && !Number.isInteger(value) ? value.toFixed(1) : spec.format(value)
  return spec.unit === '' || spec.unit === 'token' ? shown : `${shown} ${spec.unit}`
}

export type Delta = {
  tone: 'good' | 'bad' | 'flat'
  direction: 'up' | 'down' | null
  text: string
}

const FLAT: Delta = { direction: null, text: '持平', tone: 'flat' }

export const relativeDelta = (
  current: number | null,
  previous: number | null,
  better: 'up' | 'down',
  text?: string,
): Delta => {
  if (current === null || previous === null || previous === 0) {
    return { direction: null, text: '上期暂无数据', tone: 'flat' }
  }
  const change = (current - previous) / previous
  if (Math.abs(change) < 0.02) return FLAT
  const direction = change > 0 ? 'up' : 'down'
  return {
    direction,
    text: text ?? `${Math.abs(change * 100).toFixed(0)}%`,
    tone: direction === better ? 'good' : 'bad',
  }
}

const sampled = (key: SampleKey, current: Metrics, previous: Metrics) =>
  SAMPLES[key].count(current) >= SAMPLES[key].periodMin &&
  SAMPLES[key].count(previous) >= SAMPLES[key].periodMin

// 比率按百分点比，其余按相对变化比。
export const DELTA_SPECS = {
  attempts: { better: 'down', points: false },
  oneTake: { better: 'up', points: true },
  cycle: { better: 'down', points: false },
  effective: { better: 'up', points: true },
  perDelivery: { better: 'down', points: false },
} as const satisfies Partial<Record<MetricKey, { better: 'up' | 'down'; points: boolean }>>

type DeltaKey = keyof typeof DELTA_SPECS

/** 一项指标本期对上期的环比；任一期样本不足门槛时为空。 */
export function metricDelta(key: DeltaKey, current: Metrics, previous: Metrics): Delta | null {
  const spec = METRICS[key]
  if (!sampled(spec.sample, current, previous)) return null
  const { better, points } = DELTA_SPECS[key]
  const [value, before] = [spec.raw(current), spec.raw(previous)]
  if (!points) return relativeDelta(value, before, better)
  if (value === null || before === null) return null
  const diff = Math.round((value - before) * 100)
  return diff === 0 ? FLAT : relativeDelta(value, before, better, `${Math.abs(diff)} 个百分点`)
}

export const CARD_KEYS = ['deliveries', 'attempts', 'cycle', 'effective', 'perDelivery'] as const

export type CardKey = (typeof CARD_KEYS)[number]

export type CardHead = {
  value: string
  unit: string
  delta: Delta | null
  aside: string | null
  detail: string
}

export function cardHead(key: CardKey, overview: Overview, previousRange: string): CardHead {
  const current = overview.current.metrics
  const previous = overview.previous.metrics
  switch (key) {
    case 'deliveries': {
      const days = overview.current.activeDays
      const previousDays = overview.previous.activeDays
      const byDay = days > 0 && previousDays > 0
      const perDay = current.deliveries / days
      const previousPerDay = previous.deliveries / previousDays
      const thin = Math.max(current.deliveries, previous.deliveries) < THIN_DELIVERIES
      const delta = thin
        ? null
        : byDay
          ? relativeDelta(perDay, previousPerDay, 'up')
          : relativeDelta(current.deliveries, previous.deliveries, 'up')
      const daily = byDay
        ? `环比按活跃日日均：${perDay.toFixed(1)} 件（${previousRange} ${previousPerDay.toFixed(1)} 件，${days} 对 ${previousDays} 个活跃日）；`
        : ''
      return {
        aside: null,
        delta,
        detail: `${daily}出片 ${fmtCount(current.completedVideos)} 条 · 需求单 ${current.deliveredTasks} · 无单对话 ${current.deliveredOrphanConversations}`,
        unit: '件',
        value: fmtCount(current.deliveries),
      }
    }
    case 'attempts':
      return {
        aside: current.shots > 0 ? `一次通过 ${fmtRate(current.oneTakeRate)}` : null,
        delta: metricDelta('attempts', current, previous),
        detail: `${fmtCount(current.shots)} 镜`,
        unit: '次',
        value: current.attemptsPerShot === null ? EMPTY : current.attemptsPerShot.toFixed(1),
      }
    case 'cycle': {
      const [value, unit] = durationParts(current.activeCycleSeconds?.avg ?? null)
      return {
        aside: null,
        delta: metricDelta('cycle', current, previous),
        detail: `中位 ${fmtDuration(current.activeCycleSeconds?.median ?? null)}；含空闲时段的平均 ${fmtDuration(current.cycleSeconds?.avg ?? null)}`,
        unit,
        value,
      }
    }
    case 'effective': {
      const rate = current.effectiveRate
      return {
        aside: null,
        delta: metricDelta('effective', current, previous),
        detail: `${fmtCount(current.downloadedVideos)} / ${fmtCount(current.ratedVideos)} 条视频有人下载过`,
        unit: '%',
        value: rate === null ? EMPTY : String(Math.round(rate * 100)),
      }
    }
    case 'perDelivery': {
      const [value = EMPTY, magnitude = ''] = fmtTokens(current.tokensPerDelivery).split(' ')
      const each = (tokens: number) => fmtTokens(tokens / current.deliveries)
      return {
        aside: null,
        delta: metricDelta('perDelivery', current, previous),
        detail:
          current.deliveries === 0
            ? '所选时间范围内暂无出片'
            : `每件：输入 ${each(current.usage.inputTokens)} · 输出 ${each(current.usage.outputTokens)} · 缓存写入 ${each(current.usage.cacheWriteTokens)} · 缓存读取 ${each(current.usage.cacheReadTokens)}`,
        unit: magnitude === '' ? 'token' : `${magnitude} token`,
        value,
      }
    }
  }
}

export type TipRow = {
  value: string
  name: string
  mark?: 'box' | 'dot' | 'line' | 'dash'
  color?: string
  total?: boolean
}

export type ChartPoint = {
  key: string
  tick: string
  inactive: boolean
  value: number | null
  line: number | null
  slow: number | null
  parts: (number | null)[] | null
  rows: TipRow[]
}

export type ChartModel = {
  kind: ChartKind
  bucket: OverviewBucket
  points: ChartPoint[]
  partColors: string[]
  yTicks: number[]
  axis: (value: number) => string
  baseline: { value: number; label: string } | null
  dayMarks: boolean
  area: boolean
  hasLine: boolean
  hasSlow: boolean
}

const nonNull = (values: readonly (number | null)[]) =>
  values.filter((value): value is number => value !== null)

const windowOf = (average: MovingAverage | null | undefined) =>
  average === null || average === undefined
    ? null
    : { since: new Date(average.since), until: new Date(average.until) }

const sumOf = (values: readonly (number | null)[] | null) =>
  values === null || values.every((value) => value === null)
    ? null
    : values.reduce<number>((sum, value) => sum + (value ?? 0), 0)

export function chartModel(overview: Overview, key: MetricKey): ChartModel {
  const spec: MetricSpec = METRICS[key]
  const { bucket } = overview.window
  const window = { since: new Date(overview.window.since), until: new Date(overview.window.until) }
  const sample = spec.sample === undefined ? null : SAMPLES[spec.sample]
  const barLike = isBarLike(spec.kind)
  const averageWord = barLike ? ' 平均' : ''
  const windowLabel = (range: { since: Date; until: Date } | null) =>
    range === null ? '' : `${fmtDayRange(range.since, range.until)}${averageWord}`
  const hasLine = overview.series.some(
    (point) => point.ma7 !== null && spec.line(point.ma7) !== null,
  )
  const hasSlow = overview.series.some(
    (point) => point.ma30 !== null && spec.line(point.ma30) !== null,
  )
  const areaIsLevel = spec.kind === 'stack' && hasLine

  const points = overview.series.map((point, index): ChartPoint => {
    const start = new Date(point.periodStart)
    const raw = spec.raw(point.metrics)
    const count = sample === null ? null : sample.count(point.metrics)
    const low = sample !== null && count !== null && count < sample.cellMin
    const fast = point.ma7 === null ? null : spec.line(point.ma7)
    const slow = point.ma30 === null ? null : spec.line(point.ma30)
    const parts =
      spec.parts?.map((part) =>
        areaIsLevel
          ? point.ma7 === null
            ? null
            : (part.line(point.ma7)?.value ?? null)
          : part.raw(point.metrics),
      ) ?? null
    const lowNote = low && raw !== null && sample !== null ? `（${count} ${sample.unit}）` : ''
    const rawLabel = `${periodLabel(start, bucket, window)}${point.inactive ? ' · 非活跃日' : ''}${lowNote}`
    const slowRow: TipRow[] =
      slow === null
        ? []
        : [
            {
              color: 'var(--color-chart-ghost)',
              mark: 'dash',
              name: windowLabel(windowOf(slow)),
              value: withUnit(spec, slow.value),
            },
          ]

    let rows: TipRow[]
    if (spec.parts !== undefined && parts !== null) {
      const partRows = spec.parts
        .map((part, partIndex): TipRow => ({
          color: part.color,
          mark: 'box',
          name: part.name,
          value: withUnit(spec, parts[partIndex] ?? null),
        }))
        .reverse()
      const totalRow: TipRow = {
        name: `合计 · ${areaIsLevel ? windowLabel(windowOf(fast)) : rawLabel}`,
        total: true,
        value: withUnit(spec, sumOf(parts)),
      }
      const dayRow: TipRow[] = areaIsLevel
        ? [
            {
              color: 'var(--color-on-surface-muted)',
              mark: 'dot',
              name: rawLabel,
              value: withUnit(spec, raw),
            },
          ]
        : []
      const fastRow: TipRow[] =
        spec.kind === 'stackbar' && fast !== null
          ? [
              {
                color: 'var(--color-primary)',
                mark: 'line',
                name: windowLabel(windowOf(fast)),
                value: withUnit(spec, fast.value),
              },
            ]
          : []
      rows = [...partRows, totalRow, ...dayRow, ...fastRow, ...slowRow]
    } else {
      const rawMark: TipRow['mark'] = barLike ? 'box' : fast !== null ? 'dot' : 'line'
      rows = [
        {
          color: 'var(--color-chart-1)',
          mark: rawMark,
          name: rawLabel,
          value: withUnit(spec, raw),
        },
        ...(fast === null
          ? []
          : [
              {
                color: barLike ? 'var(--color-primary)' : 'var(--color-chart-1)',
                mark: 'line' as const,
                name: windowLabel(windowOf(fast)),
                value: withUnit(spec, fast.value),
              },
            ]),
        ...slowRow,
      ]
    }

    return {
      inactive: point.inactive,
      key: point.periodStart,
      line: fast?.value ?? null,
      parts,
      rows,
      slow: slow?.value ?? null,
      tick: tickLabel(start, bucket, index === 0),
      value: low ? null : raw,
    }
  })

  const values = points.map((point) => point.value)
  const lines = points.map((point) => point.line)
  const totals = points.map((point) => sumOf(point.parts))
  const own = nonNull(
    spec.kind === 'line' && hasLine
      ? lines
      : spec.parts !== undefined
        ? totals
        : [...values, ...lines],
  )
  const ownMax = own.length === 0 ? 0 : Math.max(...own)
  const slows = nonNull(points.map((point) => point.slow))
  const slowFits = ownMax === 0 || slows.length === 0 || Math.max(...slows) <= ownMax * 2
  let known = [...own, ...(slowFits ? slows : [])]
  if (known.length === 0) known = nonNull(values)
  const high = known.length === 0 ? 1 : Math.max(...known)
  const low = spec.floor ?? 0
  const yTicks =
    spec.ticks?.(high * 1.05) ??
    niceTicks(
      low,
      Math.max(high * 1.08, low + (spec.integer === true ? 4 : 0.5)),
      4,
      spec.integer === true,
    )

  return {
    area: bucket !== 'hour',
    axis: (value) => spec.axis(value, yTicks),
    baseline: spec.baseline ?? null,
    bucket,
    dayMarks: (spec.kind === 'line' || spec.kind === 'stack') && hasLine,
    hasLine,
    hasSlow,
    kind: spec.kind,
    partColors: spec.parts?.map((part) => part.color) ?? [],
    points,
    yTicks,
  }
}
