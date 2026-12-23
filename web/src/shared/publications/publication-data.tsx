import { useState } from 'react'
import { cn } from '@/shared/lib/utils'
import { ChipGroup, FilterChip } from '@/shared/ui/chip'
import { PublicationChart } from './publication-chart'
import {
  METRICS,
  RATE_METRICS,
  TREND_METRICS,
  compactFigure,
  figureText,
  momentLabel,
  type Figure,
} from './publication-format'
import { readingAt, readingText, trendSteps, type TrendMode } from './publication-trend'
import type { MetricKey, Publication } from './publications.api'

const MODES = { total: '累计', added: '每日新增' } satisfies Record<TrendMode, string>
const isMode = (value: string): value is TrendMode => value in MODES

/**
 * 一条已发布帖子的数据：上面是选中那一项的大数字和趋势，下面六项点了换着看，最后一行是两项比率和更新时间。
 * 平台还没给数据时不显示，由调用方写明。
 */
export function PublicationData({ publication }: { publication: Publication }) {
  const [picked, setPicked] = useState<MetricKey>('views')
  if (publication.metrics === null) return null
  const { capturedAt, values } = publication.metrics
  const charted = TREND_METRICS.filter((key) => values[key] !== undefined)
  // 点过的那一项没有值时看第一项有值的
  const selected = charted.find((key) => key === picked) ?? charted[0]
  return (
    <div className="@container flex min-w-0 flex-col">
      {selected === undefined ? null : <MetricTrend metric={selected} publication={publication} />}
      <div
        aria-label="发布数据"
        className="-mx-3 mt-5 grid grid-cols-3 gap-y-1 first:mt-0 @lg:grid-cols-6"
        role="group"
      >
        {TREND_METRICS.map((key) => (
          <MetricCell
            key={key}
            metric={key}
            onSelect={() => setPicked(key)}
            selected={key === selected}
            value={values[key]}
          />
        ))}
      </div>
      {/* 和上面六项用同一套列，两项比率正好落在前两列下面 */}
      <div className="-mx-3 mt-4 grid grid-cols-3 gap-y-1 text-body-sm whitespace-nowrap text-on-surface-muted tabular-nums @lg:grid-cols-6">
        <dl className="contents">
          {RATE_METRICS.map((key) => {
            const value = values[key]
            return (
              <div className="flex gap-1.5 px-3 last:col-span-2" key={key}>
                <dt>{METRICS[key].label}</dt>
                <dd className={cn(value !== undefined && 'text-on-surface')}>
                  {value === undefined ? '暂无' : figureText(METRICS[key].figure(value))}
                </dd>
              </div>
            )
          })}
        </dl>
        <p className="col-span-3 px-3 @lg:text-right">更新于 {momentLabel(capturedAt)}</p>
      </div>
    </div>
  )
}

/** 一项指标的大数字和趋势图：指着图上哪一天，大数字就读哪一天，平时读最新一份。 */
function MetricTrend({ metric, publication }: { metric: MetricKey; publication: Publication }) {
  const [mode, setMode] = useState<TrendMode>('total')
  const [pointed, setPointed] = useState<number | null>(null)
  const { label } = METRICS[metric]
  const steps = trendSteps(publication, metric)
  const reading = readingAt(steps, pointed)
  if (reading === undefined) return null
  const { figure, other, when } = readingText(metric, mode, reading)
  return (
    <div className="flex min-w-0 flex-col">
      <p className="text-body-sm text-on-surface-muted">{label}</p>
      <p className="text-display-sm font-medium whitespace-nowrap text-on-surface">
        <FigureText figure={figure} unitClass="ml-1 text-title" />
      </p>
      <div className="flex min-w-0 items-center justify-between gap-4">
        <p className="flex min-w-0 flex-wrap gap-x-3 text-body-sm whitespace-nowrap text-on-surface-muted tabular-nums">
          <span>{when}</span>
          <span>
            {other.name} <span className="text-on-surface">{figureText(other.figure)}</span>
          </span>
        </p>
        <ChipGroup
          aria-label="累计或每日新增"
          onValueChange={(value) => {
            if (isMode(value)) setMode(value)
          }}
          size="compact"
          type="single"
          value={mode}
          variant="segmented"
        >
          {Object.entries(MODES).map(([value, name]) => (
            <FilterChip key={value} value={value} variant="segmented">
              {name}
            </FilterChip>
          ))}
        </ChipGroup>
      </div>
      <div className="mt-4">
        <PublicationChart
          label={`${MODES[mode]}${label}趋势`}
          metric={metric}
          mode={mode}
          onPoint={setPointed}
          pointing={pointed !== null}
          reading={reading}
          steps={steps}
        />
      </div>
    </div>
  )
}

function FigureText({ figure, unitClass }: { figure: Figure; unitClass: string }) {
  return (
    <>
      {figure.number}
      {figure.unit === '' ? null : <span className={unitClass}>{figure.unit}</span>}
    </>
  )
}

/** 一项指标的名称和最新累计，点了在上面看它的趋势；没有值的写「暂无」，不能点。 */
function MetricCell({
  metric,
  onSelect,
  selected,
  value,
}: {
  metric: MetricKey
  onSelect: () => void
  selected: boolean
  value: number | undefined
}) {
  const { label } = METRICS[metric]
  const cell = 'flex min-w-0 flex-col items-start rounded-sm px-3 py-2 text-left'
  if (value === undefined) {
    return (
      <div className={cell}>
        <span className="text-body-sm text-on-surface-muted">{label}</span>
        <span className="text-body-sm leading-6 text-on-surface-muted">暂无</span>
      </div>
    )
  }
  return (
    <button
      aria-pressed={selected}
      className={cn(cell, 'ui-state cursor-pointer ui-focus', selected && 'bg-state-active')}
      onClick={onSelect}
      type="button"
    >
      <span className="text-body-sm text-on-surface-muted">{label}</span>
      <span className="text-title font-medium whitespace-nowrap text-on-surface tabular-nums">
        <FigureText figure={compactFigure(metric, value)} unitClass="ml-0.5 text-label" />
      </span>
    </button>
  )
}
