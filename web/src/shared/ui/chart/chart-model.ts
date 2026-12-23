/** 悬停卡片的一行：数值、名称，可带一枚与图上同色的标记；`total` 行上方加分隔线。 */
export type TipRow = {
  value: string
  name: string
  mark?: 'box' | 'dot' | 'line' | 'dash'
  color?: string
  total?: boolean
}

export type ChartKind = 'bar' | 'line' | 'stack' | 'stackbar'

/** 横轴上的一格。`value` 为 null 表示这一格没有数据。 */
export type ChartPoint = {
  key: string
  tick: string
  inactive: boolean
  value: number | null
  line: number | null
  slow: number | null
  parts: (number | null)[] | null
  /** 写在柱顶或点上的数值，图的 `labelled` 为真时才画。 */
  label?: string
  /** 悬停卡片的标题；不给就只有各行。 */
  title?: string
  /** 悬停卡片的各行；为空表示这一格只占位，不画也不能悬停。 */
  rows: TipRow[]
}

export type ChartModel = {
  kind: ChartKind
  /** 按小时分格：刻度间隔取能整除一天的小时数。 */
  hourly: boolean
  points: ChartPoint[]
  /** 数值直接写在图上，省去纵轴和网格线，只留零线；格子少时用。 */
  labelled?: boolean
  partColors: string[]
  yTicks: number[]
  axis: (value: number) => string
  baseline: { value: number; label: string } | null
  dayMarks: boolean
  area: boolean
  hasLine: boolean
  hasSlow: boolean
}

/** 每隔几格标一个横轴刻度，免得字挤在一起。 */
export const tickEvery = (bandWidth: number, hourly: boolean): number => {
  const every = Math.max(1, Math.ceil(56 / Math.max(bandWidth, 1)))
  if (!hourly) return every
  return [1, 2, 3, 4, 6, 8, 12, 24].find((step) => step >= every) ?? 24 * Math.ceil(every / 24)
}

/** `low` 到 `high` 之间约 `count` 段的整齐刻度；`integer` 时步长至少为 1。 */
export const niceTicks = (low: number, high: number, count: number, integer: boolean): number[] => {
  const top = high <= low ? low + (integer ? 4 : 1) : high
  const raw = (top - low) / count
  const magnitude = 10 ** Math.floor(Math.log10(raw))
  let step = [1, 2, 2.5, 5, 10].map((f) => f * magnitude).find((s) => s >= raw) ?? magnitude * 10
  if (integer) step = Math.max(1, Math.ceil(step))
  const start = Math.floor(low / step) * step
  const end = Math.ceil(top / step) * step
  const ticks: number[] = []
  for (let value = start; value <= end + step / 1e6; value += step) {
    ticks.push(Number(value.toFixed(6)))
  }
  return ticks
}
