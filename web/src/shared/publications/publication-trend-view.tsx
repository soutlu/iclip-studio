import { useState } from 'react'
import { TrendChart } from '@/shared/ui/chart'
import { ChipGroup, FilterChip } from '@/shared/ui/chip'
import { METRICS } from './publication-format'
import { SHORT_TREND_DAYS, trendModel, trendSpan, type TrendMode } from './publication-trend'
import type { MetricKey, PublicationDaily } from './publications.api'

const TREND_HEIGHT = 140

const MODES = { added: '新增', total: '累计' } satisfies Record<TrendMode, string>
const isMode = (value: string): value is TrendMode => value in MODES

const RANGE_DAYS = [SHORT_TREND_DAYS, 14] as const
type RangeDays = (typeof RANGE_DAYS)[number]

/** 一项指标的趋势图，上面一行切换新增或累计；数据超过 7 天时还能切换看最近 7 天或 14 天，默认 14 天。 */
export function PublicationTrend({
  daily,
  metric,
  title,
}: {
  daily: readonly PublicationDaily[]
  metric: MetricKey
  /** 写在切换左边的标题；图和指标连在一起、看得出是哪一项时不用给。 */
  title?: string
}) {
  const [mode, setMode] = useState<TrendMode>('added')
  const [days, setDays] = useState<RangeDays>(14)
  const name = METRICS[metric].label
  const { unit, ...model } = trendModel(daily, metric, { days, mode })
  const modes = (
    <ChipGroup
      aria-label="新增或累计"
      onValueChange={(value) => {
        if (isMode(value)) setMode(value)
      }}
      size="compact"
      type="single"
      value={mode}
      variant="segmented"
    >
      {Object.entries(MODES).map(([value, label]) => (
        <FilterChip key={value} value={value} variant="segmented">
          {label}
        </FilterChip>
      ))}
    </ChipGroup>
  )
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <div className="mr-auto flex min-w-0 items-center gap-2">
          {title === undefined ? (
            modes
          ) : (
            <p className="text-body-sm font-medium text-on-surface">{title}</p>
          )}
          {unit === null ? null : (
            <span className="text-label text-on-surface-muted">单位：{unit}</span>
          )}
        </div>
        {title === undefined ? null : modes}
        {trendSpan(daily) <= SHORT_TREND_DAYS ? null : (
          <ChipGroup
            aria-label="趋势天数"
            onValueChange={(value) => {
              const next = RANGE_DAYS.find((each) => String(each) === value)
              if (next !== undefined) setDays(next)
            }}
            size="compact"
            type="single"
            value={String(days)}
            variant="segmented"
          >
            {RANGE_DAYS.map((each) => (
              <FilterChip key={each} value={String(each)} variant="segmented">
                {each} 天
              </FilterChip>
            ))}
          </ChipGroup>
        )}
      </div>
      <TrendChart
        height={TREND_HEIGHT}
        label={mode === 'added' ? `每日新增${name}` : `累计${name}`}
        model={model}
      />
    </div>
  )
}
