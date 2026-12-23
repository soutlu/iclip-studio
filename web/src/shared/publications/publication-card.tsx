import { cn } from '@/shared/lib/utils'
import {
  METRICS,
  NO_DATA,
  RATE_METRICS,
  TREND_METRICS,
  compactText,
  exactText,
  momentLabel,
} from './publication-format'
import { PublicationTrend } from './publication-trend-view'
import type { MetricKey, Publication } from './publications.api'
import { useTrendMetric } from './use-trend-metric'

/**
 * 发布数据卡：能看趋势的六项排成一行页签，选中的那一项连着下面的趋势图，底栏是两项比率和更新时间；平台还没给数据时只写一句。
 * 按所在容器的宽度，页签排六列或三列；最后一项带单位、数字最长，六列时放不下就把那一列撑宽。
 */
export function PublicationCard({ publication }: { publication: Publication }) {
  const values = publication.metrics?.values
  const { charted, select, selected } = useTrendMetric(TREND_METRICS, values)
  if (publication.metrics === null || values === undefined) {
    return (
      <p className="rounded-lg border border-hairline px-4 py-10 text-center text-body-sm text-on-surface-muted">
        {NO_DATA}
      </p>
    )
  }
  return (
    <div className="@container min-w-0 rounded-lg border border-hairline">
      <div
        aria-label="发布数据"
        className="grid grid-cols-3 @xl:grid-cols-[repeat(5,minmax(0,1fr))_minmax(max-content,1fr)]"
        role="group"
      >
        {TREND_METRICS.map((key) => (
          <MetricTab
            key={key}
            metric={key}
            onSelect={charted.includes(key) ? () => select(key) : undefined}
            selected={selected === key}
            value={values[key]}
          />
        ))}
      </div>
      {selected === undefined ? null : (
        <div className="border-b border-hairline p-4 pb-2">
          <PublicationTrend daily={publication.daily} metric={selected} />
        </div>
      )}
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 px-4 py-3 text-label text-on-surface-muted">
        <dl className="flex flex-wrap items-baseline gap-x-6 gap-y-1">
          {RATE_METRICS.map((key) => {
            const value = values[key]
            return (
              <div className="flex items-baseline gap-1.5" key={key}>
                <dt>{METRICS[key].label}</dt>
                <dd
                  className={cn(
                    'tabular-nums',
                    value !== undefined && 'text-body font-medium text-on-surface',
                  )}
                >
                  {value === undefined ? '暂无' : METRICS[key].format(value)}
                </dd>
              </div>
            )
          })}
        </dl>
        <p className="tabular-nums">更新于 {momentLabel(publication.metrics.capturedAt)}</p>
      </div>
    </div>
  )
}

/** 一格页签：名称和累计值，单位写小一号；上万的数写成「1.2万」，悬停看全数。没有值的写「暂无」，不能点。 */
function MetricTab({
  metric,
  onSelect,
  selected,
  value,
}: {
  metric: MetricKey
  onSelect: (() => void) | undefined
  selected: boolean
  value: number | undefined
}) {
  const { label } = METRICS[metric]
  // 四角跟着外框的圆角走，焦点环才是完整的一圈
  const cell = cn(
    'flex min-w-0 flex-col items-start gap-0.5 border-r border-b border-hairline pt-3 pr-2 pb-3.5 pl-4 text-left',
    'last:border-r-0 @max-xl:nth-[3n]:border-r-0',
    'first:rounded-tl-lg @max-xl:nth-3:rounded-tr-lg @xl:last:rounded-tr-lg',
  )
  if (value === undefined || onSelect === undefined) {
    return (
      <div className={cell}>
        <span className="text-label text-on-surface-muted">{label}</span>
        <span className="text-title-lg text-on-surface-muted">
          <span className="text-body">暂无</span>
        </span>
      </div>
    )
  }
  const [, figure = '', unit = ''] = /^([-\d.,]+)(.*)$/.exec(compactText(metric, value)) ?? []
  return (
    <button
      aria-pressed={selected}
      className={cn(
        cell,
        'group relative ui-state cursor-pointer ui-focus ui-focus-inline',
        selected &&
          'after:absolute after:inset-x-0 after:-bottom-px after:h-0.5 after:bg-on-surface',
      )}
      onClick={onSelect}
      title={exactText(metric, value)}
      type="button"
    >
      <span className="text-label text-on-surface-muted group-aria-pressed:font-medium group-aria-pressed:text-on-surface">
        {label}
      </span>
      <span className="text-title-lg font-semibold whitespace-nowrap text-on-surface-variant tabular-nums group-aria-pressed:text-on-surface">
        {figure}
        <span className="text-label font-medium">{unit}</span>
      </span>
    </button>
  )
}
