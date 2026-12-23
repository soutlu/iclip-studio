import { createContext, use, useId } from 'react'
import {
  Area,
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  Tooltip,
  XAxis,
  YAxis,
  ZIndexLayer,
  useActiveTooltipLabel,
  usePlotArea,
  useXAxisScale,
  useYAxisScale,
  type BarShapeProps,
  type TooltipContentProps,
} from 'recharts'
import { useElementSize } from '@/shared/lib/use-element-size'
import { cn } from '@/shared/lib/utils'
import { tickEvery, type ChartModel, type ChartPoint } from './chart-model'
import { ChartTooltipCard } from './chart-tooltip'

const MARGIN = { top: 10, right: 8, bottom: 0, left: 0 }
const LABELLED_MARGIN = { top: 28, right: 0, bottom: 0, left: 0 }
const Y_AXIS_WIDTH = 46
const TICK = { fill: 'var(--color-on-surface-muted)', fontSize: 11 }
const CARD = 'var(--color-dashboard-card)'
// 悬停底色往上多出的高度，盖住写在最高一格上面的数值
const LABEL_SPACE = 24

const Z = { inactive: -150, hover: -120, marks: 600, crosshair: 1100 } as const

type TrendChartProps = {
  model: ChartModel
  label: string
  height?: number
  className?: string
}

/** 按时间排开的单指标图：柱、线、堆叠面积或堆叠柱，悬停整格高亮并弹出该格的悬停卡片。 */
export function TrendChart({ model, label, height, className }: TrendChartProps) {
  const [ref, size] = useElementSize<HTMLDivElement>()
  const gradientId = `overview-area-${useId().replace(/[^\w-]/g, '')}`
  const chartHeight = height ?? size.height
  const count = Math.max(model.points.length, 1)
  const labelled = model.labelled === true
  const margin = labelled ? LABELLED_MARGIN : MARGIN
  const band = (size.width - (labelled ? 0 : Y_AXIS_WIDTH) - margin.right) / count
  const barSize = Math.max(2, Math.min(labelled ? 40 : 24, band - 2, band * 0.64))
  const every = labelled ? 1 : tickEvery(band, model.hourly)
  const ticks = model.points.filter((_, index) => index % every === 0).map((point) => point.key)
  const pointOf = new Map(model.points.map((point) => [point.key, point]))
  const yMin = model.yTicks[0] ?? 0
  const yMax = model.yTicks.at(-1) ?? 1
  const mainKey = model.hasLine ? 'line' : 'value'

  return (
    <div
      aria-label={`${label}趋势`}
      className={cn('relative w-full min-w-0', height === undefined && 'min-h-35', className)}
      ref={ref}
      role="img"
      style={height === undefined ? undefined : { height }}
    >
      {size.width > 0 && chartHeight > 0 ? (
        <PointsContext value={pointOf}>
          <ComposedChart
            accessibilityLayer={false}
            barGap={0}
            data={model.points}
            height={chartHeight}
            margin={margin}
            width={size.width}
          >
            <defs>
              <linearGradient id={gradientId} x1="0" x2="0" y1="0" y2="1">
                <stop offset="0" stopColor="var(--color-chart-1)" stopOpacity={0.16} />
                <stop offset="1" stopColor="var(--color-chart-1)" stopOpacity={0} />
              </linearGradient>
            </defs>
            <InactiveBands points={model.points} />
            <HoverLayer model={model} />
            <CartesianGrid
              stroke="var(--color-chart-grid)"
              vertical={false}
              {...(labelled && { horizontalValues: [0] })}
            />
            <XAxis
              axisLine={false}
              dataKey="key"
              height={24}
              interval={0}
              scale="band"
              tick={TICK}
              tickFormatter={(key: string) => pointOf.get(key)?.tick ?? ''}
              tickLine={false}
              ticks={ticks}
            />
            <YAxis
              allowDataOverflow
              axisLine={false}
              domain={[yMin, yMax]}
              hide={labelled}
              interval={0}
              tick={TICK}
              tickFormatter={(value: number) => model.axis(value)}
              tickLine={false}
              ticks={model.yTicks}
              type="number"
              width={Y_AXIS_WIDTH}
            />
            {model.baseline === null ? null : (
              <ReferenceLine
                label={<BaselineLabel text={model.baseline.label} />}
                stroke="var(--color-on-surface-muted)"
                strokeOpacity={0.5}
                y={model.baseline.value}
              />
            )}

            {model.kind === 'line' && model.area ? (
              <Area
                activeDot={false}
                baseValue={yMin}
                dataKey={mainKey}
                fill={`url(#${gradientId})`}
                fillOpacity={1}
                isAnimationActive={false}
                stroke="none"
                type="linear"
              />
            ) : null}
            {model.kind === 'line' ? (
              <Line
                activeDot={false}
                dataKey={mainKey}
                dot={false}
                isAnimationActive={false}
                stroke="var(--color-chart-1)"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                type="linear"
              />
            ) : null}

            {model.kind === 'stack'
              ? model.partColors.map((color, part) => (
                  <Area
                    activeDot={false}
                    dataKey={(point: ChartPoint) => point.parts?.[part] ?? null}
                    fill={color}
                    fillOpacity={1}
                    isAnimationActive={false}
                    key={color}
                    stackId="parts"
                    stroke={part < model.partColors.length - 1 ? CARD : 'none'}
                    strokeWidth={1.5}
                    type="linear"
                  />
                ))
              : null}

            {model.kind === 'bar' ? (
              <Bar
                barSize={barSize}
                dataKey={(point: ChartPoint) => point.value ?? 0}
                isAnimationActive={false}
                shape={(props: BarShapeProps) => <BarMark {...props} />}
              />
            ) : null}
            {model.kind === 'stackbar'
              ? model.partColors.map((color, part) => (
                  <Bar
                    barSize={barSize}
                    dataKey={(point: ChartPoint) => point.parts?.[part] ?? 0}
                    isAnimationActive={false}
                    key={color}
                    shape={(props: BarShapeProps) => (
                      <StackSegment {...props} color={color} layer={part} />
                    )}
                    stackId="parts"
                  />
                ))
              : null}

            {(model.kind === 'bar' || model.kind === 'stackbar') && model.hasLine ? (
              <Line
                activeDot={false}
                dataKey="line"
                dot={false}
                isAnimationActive={false}
                stroke="var(--color-primary)"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                type="linear"
              />
            ) : null}
            {model.hasSlow ? (
              <Line
                activeDot={false}
                dataKey="slow"
                dot={false}
                isAnimationActive={false}
                stroke="var(--color-chart-ghost)"
                strokeDasharray="4 4"
                strokeLinecap="round"
                strokeWidth={2}
                type="linear"
              />
            ) : null}

            <DayMarks model={model} yMax={yMax} />
            {labelled ? <ValueLabels points={model.points} /> : null}
            <Tooltip
              content={(props: TooltipContentProps) => <PointTooltip {...props} />}
              cursor={false}
              filterNull={false}
              isAnimationActive={false}
              offset={16}
            />
          </ComposedChart>
        </PointsContext>
      ) : null}
    </div>
  )
}

function BaselineLabel({
  text,
  viewBox,
}: {
  text: string
  viewBox?: { x: number; y: number; width: number }
}) {
  if (viewBox === undefined) return null
  return (
    <text
      fill="var(--color-on-surface-muted)"
      fontSize={11}
      textAnchor="end"
      x={viewBox.x + viewBox.width}
      y={viewBox.y - 6}
    >
      {text}
    </text>
  )
}

const useBand = () => {
  const scale = useXAxisScale()
  return (key: string) => {
    const start = scale?.(key, { position: 'start' })
    const end = scale?.(key, { position: 'end' })
    const middle = scale?.(key, { position: 'middle' })
    return start === undefined || end === undefined || middle === undefined
      ? null
      : { end, middle, start }
  }
}

function InactiveBands({ points }: { points: readonly ChartPoint[] }) {
  const bandOf = useBand()
  const plot = usePlotArea()
  if (plot === undefined) return null
  return (
    <ZIndexLayer zIndex={Z.inactive}>
      {points.map((point) => {
        const band = point.inactive ? bandOf(point.key) : null
        return band === null ? null : (
          <rect
            fill="var(--color-chart-inactive)"
            height={plot.height}
            key={point.key}
            width={band.end - band.start}
            x={band.start}
            y={plot.y}
          />
        )
      })}
    </ZIndexLayer>
  )
}

const PointsContext = createContext<ReadonlyMap<string, ChartPoint>>(new Map())

/** 悬停着的那一格；只占位的格不算。 */
const useActivePoint = () => {
  const active = useActiveTooltipLabel()
  const point = use(PointsContext).get(String(active))
  return point === undefined || point.rows.length === 0 ? undefined : point
}

function HoverLayer({ model }: { model: ChartModel }) {
  const point = useActivePoint()
  const bandOf = useBand()
  const yScale = useYAxisScale()
  const plot = usePlotArea()
  const band = point === undefined ? null : bandOf(point.key)
  if (point === undefined || band === null || plot === undefined) return null
  const crosshair = model.kind === 'line' || model.kind === 'stack'
  const main = model.kind === 'line' ? (model.hasLine ? point.line : point.value) : null
  const mainY = main === null ? undefined : yScale?.(main)
  const above = model.labelled === true ? LABEL_SPACE : 0
  return (
    <>
      <ZIndexLayer zIndex={Z.hover}>
        <rect
          fill="var(--color-state-hover)"
          height={plot.height + above}
          rx={6}
          width={band.end - band.start}
          x={band.start}
          y={plot.y - above}
        />
      </ZIndexLayer>
      {crosshair ? (
        <ZIndexLayer zIndex={Z.crosshair}>
          <line
            stroke="var(--color-on-surface-muted)"
            strokeOpacity={0.35}
            x1={band.middle}
            x2={band.middle}
            y1={plot.y}
            y2={plot.y + plot.height}
          />
          {mainY === undefined ? null : (
            <circle
              cx={band.middle}
              cy={mainY}
              fill="var(--color-chart-1)"
              r={4.5}
              stroke={CARD}
              strokeWidth={2}
            />
          )}
        </ZIndexLayer>
      ) : null}
    </>
  )
}

function DayMarks({ model, yMax }: { model: ChartModel; yMax: number }) {
  const bandOf = useBand()
  const yScale = useYAxisScale()
  const plot = usePlotArea()
  if (yScale === undefined || plot === undefined) return null
  const weekly = model.kind === 'line' && !model.hasLine && model.points.length <= 45
  if (!model.dayMarks && !weekly) return null
  const color =
    model.kind === 'stack' ? 'var(--color-on-surface-variant)' : 'var(--color-chart-ord-4)'
  return (
    <ZIndexLayer zIndex={Z.marks}>
      {model.points.map((point) => {
        const band = point.value === null ? null : bandOf(point.key)
        if (band === null || point.value === null) return null
        if (weekly) {
          const cy = yScale(point.value)
          return cy === undefined ? null : (
            <circle
              cx={band.middle}
              cy={cy}
              fill="var(--color-chart-1)"
              key={point.key}
              r={3.5}
              stroke={CARD}
              strokeWidth={2}
            />
          )
        }
        if (point.value > yMax) {
          const x = band.middle
          const top = plot.y
          return (
            <path
              d={`M${x - 4},${top + 6}L${x},${top}L${x + 4},${top + 6}Z`}
              fill={color}
              key={point.key}
            />
          )
        }
        const cy = yScale(point.value)
        return cy === undefined ? null : (
          <circle cx={band.middle} cy={cy} fill={color} key={point.key} r={3} />
        )
      })}
    </ZIndexLayer>
  )
}

// 数值描一圈底色，折线很陡时从字后面穿过也读得清
function ValueLabels({ points }: { points: readonly ChartPoint[] }) {
  const active = useActivePoint()
  const bandOf = useBand()
  const yScale = useYAxisScale()
  return (
    <ZIndexLayer zIndex={Z.marks}>
      {points.map(({ key, label, value }) => {
        const band = bandOf(key)
        const top = value === null ? undefined : yScale?.(Math.max(value, 0))
        if (label === undefined || band === null || top === undefined) return null
        return (
          <text
            className="text-label font-medium tabular-nums"
            fill="var(--color-on-surface)"
            key={key}
            opacity={active === undefined || active.key === key ? 1 : 0.45}
            paintOrder="stroke"
            stroke={CARD}
            strokeLinejoin="round"
            strokeWidth={3}
            textAnchor="middle"
            x={band.middle}
            y={top - 8}
          >
            {label}
          </text>
        )
      })}
    </ZIndexLayer>
  )
}

const roundedTop = (x: number, y: number, width: number, height: number, radius: number) => {
  const r = Math.min(radius, width / 2, height)
  return `M${x},${y + height}V${y + r}Q${x},${y} ${x + r},${y}H${x + width - r}Q${x + width},${y} ${x + width},${y + r}V${y + height}Z`
}

function Nub({ x, width, base }: { x: number; width: number; base: number }) {
  return <rect fill="var(--color-hairline)" height={2} rx={1} width={width} x={x} y={base - 2} />
}

const useDimmed = (key: string) => {
  const active = useActivePoint()
  return active !== undefined && active.key !== key
}

function BarMark({ x, y, width, height, payload }: BarShapeProps) {
  const point = payload as ChartPoint
  const dimmed = useDimmed(point.key)
  const base = y + height
  if (point.rows.length === 0) return null
  if (point.value === null || point.value === 0 || height <= 0) {
    return <Nub base={base} width={width} x={x} />
  }
  const drawn = Math.max(3, height)
  return (
    <path
      d={roundedTop(x, base - drawn, width, drawn, 4)}
      fill="var(--color-chart-1)"
      fillOpacity={point.inactive ? 0.5 : 1}
      opacity={dimmed ? 0.45 : 1}
    />
  )
}

function StackSegment({
  x,
  y,
  width,
  height,
  payload,
  color,
  layer,
}: BarShapeProps & { color: string; layer: number }) {
  const point = payload as ChartPoint
  const dimmed = useDimmed(point.key)
  const parts = point.parts ?? []
  const value = parts[layer] ?? 0
  const positive = (item: number | null) => (item ?? 0) > 0
  if (!parts.some(positive))
    return layer === 0 ? <Nub base={y + height} width={width} x={x} /> : null
  if (value <= 0) return null
  const below = parts.slice(0, layer).some(positive)
  const above = parts.slice(layer + 1).some(positive)
  const drawn = Math.max(1, below ? height - 2 : height)
  const common = {
    fill: color,
    fillOpacity: point.inactive ? 0.5 : 1,
    opacity: dimmed ? 0.45 : 1,
  }
  return above ? (
    <rect {...common} height={drawn} width={width} x={x} y={y} />
  ) : (
    <path {...common} d={roundedTop(x, y, width, drawn, 4)} />
  )
}

function PointTooltip({ active, payload }: TooltipContentProps) {
  const point = payload[0]?.payload as ChartPoint | undefined
  if (!active || point === undefined || point.rows.length === 0) return null
  return <ChartTooltipCard rows={point.rows} title={point.title} />
}
