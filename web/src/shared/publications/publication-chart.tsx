import { useEffect, useId, type PointerEvent } from 'react'
import {
  Area,
  Bar,
  ComposedChart,
  Line,
  ReferenceDot,
  ReferenceLine,
  XAxis,
  YAxis,
  type BarShapeProps,
  type XAxisTickContentProps,
} from 'recharts'
import { useElementSize } from '@/shared/lib/use-element-size'
import { compactFigure, figureText } from './publication-format'
import { tickLabel, type TrendMode, type TrendReading, type TrendStep } from './publication-trend'
import type { MetricKey } from './publications.api'

const COLOR = 'var(--color-chart-1)'
const AXIS_HEIGHT = 28
// 图往内容两侧各伸出这么多，末端圆点不被裁掉，曲线仍和文字左右对齐
const EDGE = 8
const LABEL_SPACE = 24
const TICK_SPACE = 64
const BAR_GAP = 4
// 两头各多出半个柱间距，柱子的外边正好落在左右边线上
const BAR_EDGE = EDGE - BAR_GAP / 2
const EDGE_LINE = 2

type PublicationChartProps = {
  steps: readonly TrendStep[]
  metric: MetricKey
  mode: TrendMode
  /** 图上方正写着的那一天。 */
  reading: TrendReading
  /** 指着图时才给出竖线，柱子只留这一根是实的。 */
  pointing: boolean
  /** 指到第几格；离开时为 null。 */
  onPoint: (at: number | null) => void
  label: string
}

/** 横坐标落在第几格；伸出两头的算第一格或最后一格。 */
const stepAt = (mode: TrendMode, steps: readonly TrendStep[], x: number, width: number) => {
  const last = steps.at(-1)?.at ?? 0
  return mode === 'total'
    ? Math.min(last, Math.max(0, Math.round(((x - EDGE) / (width - EDGE * 2)) * last)))
    : Math.min(last, Math.max(1, Math.ceil(((x - BAR_EDGE) / (width - BAR_EDGE * 2)) * last)))
}

/**
 * 一项指标的趋势：累计是从发布画起的曲线，每日新增是柱。不画纵轴和提示框，指到哪天由上方的大数字读出；连日期带留白
 * 整块都能指，手指可以按着横滑，抬起后读数留着，点到别处再回到最新一天。
 */
export function PublicationChart({ label, onPoint, ...plot }: PublicationChartProps) {
  const [ref, { height, width }] = useElementSize<HTMLDivElement>()
  const Plot = plot.mode === 'total' ? TotalPlot : AddedPlot
  const { pointing } = plot
  useEffect(() => {
    if (!pointing) return
    const release = () => onPoint(null)
    document.addEventListener('pointerdown', release, true)
    return () => document.removeEventListener('pointerdown', release, true)
  }, [onPoint, pointing])
  const point = ({ clientX, currentTarget }: PointerEvent<HTMLDivElement>) =>
    onPoint(
      stepAt(plot.mode, plot.steps, clientX - currentTarget.getBoundingClientRect().left, width),
    )
  return (
    <div
      aria-label={label}
      className="-mx-2 h-29 touch-pan-y @lg:h-48"
      onPointerDown={point}
      onPointerLeave={({ pointerType }) => {
        if (pointerType !== 'touch') onPoint(null)
      }}
      onPointerMove={point}
      ref={ref}
      role="img"
    >
      {width > 0 ? <Plot {...plot} height={height} width={width} /> : null}
    </div>
  )
}

type PlotProps = Omit<PublicationChartProps, 'label' | 'onPoint'> & {
  height: number
  width: number
}

/** 从最新一天往回隔几天标一个日期；离开头太近的不标。 */
const ticksOf = (steps: readonly TrendStep[], inner: number) => {
  const last = steps.at(-1)?.at ?? 0
  const slot = inner / Math.max(1, steps.length - 1)
  const every = Math.max(1, Math.ceil(TICK_SPACE / slot))
  return steps
    .filter(({ at }) => (last - at) % every === 0 || at === 0)
    .filter(({ at }) => at === 0 || steps[0]?.at !== 0 || at * slot >= TICK_SPACE)
    .map(({ at }) => at)
}

/** 日期写在那一天的正下方，两头的收进左右边线。 */
const dateTick = (steps: readonly TrendStep[], width: number) =>
  function DateTick({ payload, x, y }: XAxisTickContentProps) {
    const step = steps.find(({ at }) => at === payload.value)
    const middle = Number(x)
    if (step === undefined) return null
    const half = TICK_SPACE / 4
    const [anchor, left] =
      middle - half < EDGE
        ? (['start', EDGE] as const)
        : middle + half > width - EDGE
          ? (['end', width - EDGE] as const)
          : (['middle', middle] as const)
    return (
      <text
        className="text-label tabular-nums"
        dominantBaseline="hanging"
        fill="var(--color-on-surface-muted)"
        textAnchor={anchor}
        x={left}
        y={Number(y) + 4}
      >
        {tickLabel(step)}
      </text>
    )
  }

/** 前后都有数、中间没有取到的几段，用两端的格号表示。 */
const gapsOf = (steps: readonly TrendStep[]) =>
  steps.flatMap(({ at, span, total }) => (total !== null && span > 1 ? [[at - span, at]] : []))

function TotalPlot({ height, pointing, reading, steps, width }: PlotProps) {
  const id = useId().replace(/[^\w-]/g, '')
  const inner = width - EDGE * 2
  const last = steps.at(-1)?.at ?? 1
  const gaps = gapsOf(steps)
  const high = Math.max(...steps.map(({ total }) => total ?? 0))
  // 没有取到的那几段换成虚线：两条线走同一条曲线，各自在对方的段里透明
  const stops = (inGap: boolean) =>
    gaps.flatMap(([from = 0, to = 0]) =>
      (
        [
          ['from-before', from, !inGap],
          ['from-after', from, inGap],
          ['to-before', to, inGap],
          ['to-after', to, !inGap],
        ] as const
      ).map(([edge, at, shown]) => (
        <stop
          key={`${from}-${edge}`}
          offset={at / last}
          stopColor={COLOR}
          stopOpacity={shown ? 1 : 0}
        />
      )),
    )
  const line = {
    activeDot: false,
    connectNulls: true,
    dataKey: 'total',
    dot: false,
    isAnimationActive: false,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    strokeWidth: 2,
    type: 'monotone',
  } as const
  return (
    <ComposedChart
      accessibilityLayer={false}
      className="pointer-events-none"
      data={steps}
      height={height}
      margin={{ bottom: 0, left: EDGE, right: EDGE, top: EDGE }}
      width={width}
    >
      <defs>
        <linearGradient id={`${id}-fill`} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor={COLOR} stopOpacity={0.14} />
          <stop offset="1" stopColor={COLOR} stopOpacity={0} />
        </linearGradient>
        {[false, true].map((inGap) => (
          <linearGradient
            gradientUnits="userSpaceOnUse"
            id={`${id}-${inGap ? 'gap' : 'line'}`}
            key={String(inGap)}
            x1={EDGE}
            x2={EDGE + inner}
            y1="0"
            y2="0"
          >
            {stops(inGap)}
          </linearGradient>
        ))}
      </defs>
      <XAxis
        axisLine={false}
        dataKey="at"
        domain={[0, last]}
        height={AXIS_HEIGHT}
        interval={0}
        tick={dateTick(steps, width)}
        tickLine={false}
        ticks={ticksOf(steps, inner)}
        type="number"
      />
      <YAxis domain={[0, high || 1]} hide type="number" />
      <Area {...line} fill={`url(#${id}-fill)`} fillOpacity={1} stroke="none" />
      <Line {...line} stroke={gaps.length === 0 ? COLOR : `url(#${id}-line)`} />
      {gaps.length === 0 ? null : (
        <Line {...line} stroke={`url(#${id}-gap)`} strokeDasharray="0.1 6" />
      )}
      {pointing ? (
        <ReferenceLine
          segment={[
            { x: reading.at, y: 0 },
            { x: reading.at, y: reading.total },
          ]}
          stroke={COLOR}
          strokeOpacity={0.4}
        />
      ) : null}
      <ReferenceDot
        fill={COLOR}
        ifOverflow="visible"
        r={4}
        stroke="none"
        x={reading.at}
        y={reading.total}
      />
    </ComposedChart>
  )
}

function AddedPlot({ height, metric, pointing, reading, steps, width }: PlotProps) {
  const days = steps.slice(1)
  const inner = width - BAR_EDGE * 2
  const band = inner / Math.max(1, days.length)
  const labelled = band >= TICK_SPACE
  // 合计了几天的那根按日均画高，横跨这几天
  const perDay = ({ added, span }: TrendStep) => (added === null ? null : added / span)
  const values = days.map((step) => perDay(step) ?? 0)
  const low = Math.min(0, ...values)
  const high = Math.max(0, ...values)
  return (
    <ComposedChart
      accessibilityLayer={false}
      className="pointer-events-none"
      data={days}
      height={height}
      margin={{ bottom: 0, left: BAR_EDGE, right: BAR_EDGE, top: labelled ? LABEL_SPACE : EDGE }}
      width={width}
    >
      <XAxis
        axisLine={false}
        dataKey="at"
        height={AXIS_HEIGHT}
        interval={0}
        scale="band"
        tick={dateTick(steps, width)}
        tickLine={false}
        ticks={ticksOf(days, inner)}
      />
      <YAxis domain={[low, high || (low === 0 ? 1 : 0)]} hide type="number" />
      <Bar
        barSize={Math.max(2, band - BAR_GAP)}
        dataKey={perDay}
        isAnimationActive={false}
        shape={(props: BarShapeProps) => (
          <AddedBar
            {...props}
            band={band}
            dimmed={pointing && (props.payload as TrendStep).at !== reading.at}
            label={labelled ? metric : null}
          />
        )}
      />
    </ComposedChart>
  )
}

/** 一天的新增：淡底加一道实色的边，减少的往零线以下画；合计了几天的边是虚线。 */
function AddedBar({
  band,
  dimmed,
  height,
  label,
  payload,
  width,
  x,
  y,
}: BarShapeProps & { band: number; dimmed: boolean; label: MetricKey | null }) {
  const { added, span } = payload as TrendStep
  if (added === null) return null
  const wide = Number(width) + (span - 1) * band
  const left = Number(x) - (span - 1) * band
  // 数值小到不足一道边高时，边也留在零线自己这一侧
  const zero = Math.round(added < 0 ? Math.min(y, y + height) : Math.max(y, y + height))
  const tall = Math.max(EDGE_LINE, Math.round(Math.abs(height)))
  const top = added < 0 ? zero : zero - tall
  const edge = added < 0 ? zero + tall - EDGE_LINE / 2 : top + EDGE_LINE / 2
  // 虚线排成整数个点，首尾都是完整的一点
  const dots = Math.max(2, Math.round((wide + 4) / 6))
  return (
    <g opacity={dimmed ? 0.4 : 1}>
      {added === 0 ? null : (
        <rect
          fill={COLOR}
          fillOpacity={span > 1 ? 0.06 : 0.1}
          height={tall}
          width={wide}
          x={left}
          y={top}
        />
      )}
      <line
        stroke={added === 0 ? 'var(--color-hairline)' : COLOR}
        strokeWidth={EDGE_LINE}
        x1={left}
        x2={left + wide}
        y1={edge}
        y2={edge}
        {...(span > 1 && {
          strokeDasharray: `${EDGE_LINE} ${(wide - dots * EDGE_LINE) / (dots - 1)}`,
        })}
      />
      {label === null ? null : (
        <text
          className="text-label tabular-nums"
          fill="var(--color-on-surface-variant)"
          textAnchor="middle"
          x={left + wide / 2}
          y={top - 8}
        >
          {added < 0 ? '−' : ''}
          {figureText(compactFigure(label, Math.abs(added)))}
        </text>
      )}
    </g>
  )
}
