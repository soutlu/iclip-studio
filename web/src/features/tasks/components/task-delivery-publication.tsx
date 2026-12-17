import { useState } from 'react'
import {
  Bar,
  BarChart,
  CartesianGrid,
  Tooltip,
  XAxis,
  YAxis,
  type TooltipContentProps,
} from 'recharts'
import { Icon } from '@/shared/icons'
import { useElementSize } from '@/shared/lib/use-element-size'
import { cn } from '@/shared/lib/utils'
import type { MetricKey, Publication, PublicationDaily } from '../publications.api'

/** 行内四格；都是可相加的指标，点哪一格趋势图就切到哪一项。 */
const ROW_METRICS = [
  ['views', '播放'],
  ['reactions', '点赞'],
  ['comments', '评论'],
  ['shares', '分享'],
] as const satisfies readonly (readonly [MetricKey, string])[]

type RowMetric = (typeof ROW_METRICS)[number][0]

const LABELS: Record<RowMetric, string> = Object.fromEntries(ROW_METRICS) as Record<
  RowMetric,
  string
>

const count = (value: number) => Math.round(value).toLocaleString('zh-CN')

const pad = (value: number) => String(value).padStart(2, '0')

/** `12 月 16 日 17:27`，按本机时区。 */
const momentLabel = (iso: string) => {
  const at = new Date(iso)
  return `${at.getMonth() + 1} 月 ${at.getDate()} 日 ${pad(at.getHours())}:${pad(at.getMinutes())}`
}

/** `YYYY-MM-DD` 的月、日，不经本机时区换算。 */
const dayParts = (day: string) => {
  const [, month = '', date = ''] = day.split('-')
  return { date: Number(date), month: Number(month) }
}

const nextDay = (day: string) => {
  const [year = 0, month = 1, date = 1] = day.split('-').map(Number)
  return new Date(Date.UTC(year, month - 1, date + 1)).toISOString().slice(0, 10)
}

/** 「处理进度」交付物一行里的发布情况：状态、账号、四格数据与按日新增。 */
export function DeliveryPublication({ publication }: { publication: Publication }) {
  if (publication.status === 'publishing') {
    return (
      <p className="flex min-w-0 items-center gap-1.5 text-body-sm text-on-surface-variant">
        <Icon className="animate-spin" decorative name="loading" size="sm" />
        <span className="truncate">正在发布…</span>
      </p>
    )
  }
  if (publication.status === 'failed') {
    return (
      <p className="flex min-w-0 items-center gap-1.5 text-body-sm text-error">
        <Icon decorative name="alert" size="sm" />
        <span className="min-w-0 break-words">
          发布失败{publication.error === null ? '' : `：${publication.error}`}
        </span>
      </p>
    )
  }
  return <PublishedDetails publication={publication} />
}

function PublishedDetails({ publication }: { publication: Publication }) {
  const [metric, setMetric] = useState<RowMetric>('views')
  const { metrics, daily } = publication
  const latest = daily.at(-1)
  const showAdded = daily.length >= 2
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <p className="flex min-w-0 items-center gap-1.5 text-body-sm text-on-surface-variant">
        <Icon decorative name="check" size="sm" />
        <span className="truncate">
          已发布
          {publication.publishedAt === null ? '' : ` · ${momentLabel(publication.publishedAt)}`}
          {` · ${publication.account}`}
        </span>
        {publication.externalUrl === null ? null : (
          <a
            className="ml-auto inline-flex shrink-0 items-center gap-1 rounded-xs text-on-surface underline decoration-hairline underline-offset-4 ui-focus hover:decoration-on-surface"
            href={publication.externalUrl}
            rel="noreferrer"
            target="_blank"
          >
            在 TikTok 打开
            <Icon
              className="shrink-0 text-on-surface-variant"
              decorative
              name="external"
              size="sm"
            />
          </a>
        )}
      </p>
      {metrics === null ? (
        <p className="text-label text-on-surface-muted">数据将在次日更新</p>
      ) : (
        <>
          <div
            aria-label="发布数据"
            className="grid grid-cols-2 rounded-lg bg-surface-container-low p-1 sm:grid-cols-4"
            role="group"
          >
            {ROW_METRICS.map(([key, label]) => {
              const value = metrics.values[key]
              const added = latest?.added[key]
              return (
                <button
                  aria-pressed={metric === key}
                  key={key}
                  className={cn(
                    'flex w-full min-w-0 ui-state cursor-pointer flex-col items-center gap-0.5 rounded-md px-2 py-2 ui-focus',
                    metric === key && 'bg-surface shadow-1',
                  )}
                  onClick={() => setMetric(key)}
                  type="button"
                >
                  <span className="text-label text-on-surface-muted">{label}</span>
                  <span className="text-body font-semibold text-on-surface tabular-nums">
                    {value === undefined ? (
                      <span className="font-normal text-on-surface-muted">暂无</span>
                    ) : (
                      count(value)
                    )}
                  </span>
                  {showAdded && added !== undefined ? (
                    <span className="text-label text-on-surface-muted tabular-nums">
                      {added >= 0 ? '+' : ''}
                      {count(added)}
                    </span>
                  ) : null}
                </button>
              )
            })}
          </div>
          <DailyTrend daily={daily} metric={metric} />
          <p className="text-label text-on-surface-muted tabular-nums">
            数据截至 {momentLabel(metrics.capturedAt)}
          </p>
        </>
      )}
    </div>
  )
}

type TrendPoint = {
  day: string
  tick: string
  added: number | null
  total: number | null
  since: string | null
}

/** 第一份到最后一份快照之间逐日排开，没有快照的日子留空。 */
const trendPoints = (daily: readonly PublicationDaily[], metric: RowMetric): TrendPoint[] => {
  const first = daily[0]
  const last = daily.at(-1)
  if (first === undefined || last === undefined) return []
  const byDay = new Map(daily.map((item) => [item.day, item]))
  const points: TrendPoint[] = []
  for (let day = first.day; day <= last.day; day = nextDay(day)) {
    const item = byDay.get(day)
    const { date, month } = dayParts(day)
    points.push({
      added: item?.added[metric] ?? null,
      day,
      since: item?.since ?? null,
      tick: `${month}/${date}`,
      total: item?.values[metric] ?? null,
    })
  }
  return points
}

const CHART_HEIGHT = 140
const TICK = { fill: 'var(--color-on-surface-muted)', fontSize: 11 }

function DailyTrend({ daily, metric }: { daily: readonly PublicationDaily[]; metric: RowMetric }) {
  const [ref, size] = useElementSize<HTMLDivElement>()
  const points = trendPoints(daily, metric)
  const label = `每日新增${LABELS[metric]}`
  return (
    <figure className="flex min-w-0 flex-col gap-1">
      <figcaption className="text-label text-on-surface-variant">{label}</figcaption>
      <div
        aria-label={`${label}趋势`}
        className="w-full min-w-0"
        ref={ref}
        role="img"
        style={{ height: CHART_HEIGHT }}
      >
        {size.width > 0 ? (
          <BarChart
            accessibilityLayer={false}
            data={points}
            height={CHART_HEIGHT}
            margin={{ bottom: 0, left: 0, right: 4, top: 6 }}
            width={size.width}
          >
            <CartesianGrid stroke="var(--color-chart-grid)" vertical={false} />
            <XAxis
              axisLine={{ stroke: 'var(--color-chart-grid)' }}
              dataKey="tick"
              interval="preserveStartEnd"
              tick={TICK}
              tickLine={false}
            />
            <YAxis
              allowDecimals={false}
              axisLine={false}
              tick={TICK}
              tickFormatter={(value: number) => count(value)}
              tickLine={false}
              width={44}
            />
            <Bar
              dataKey="added"
              fill="var(--color-chart-1)"
              isAnimationActive={false}
              maxBarSize={24}
              radius={[3, 3, 0, 0]}
            />
            <Tooltip
              content={(props: TooltipContentProps) => (
                <TrendTooltip {...props} metricLabel={LABELS[metric]} />
              )}
              cursor={{ fill: 'var(--color-state-hover)' }}
              isAnimationActive={false}
            />
          </BarChart>
        ) : null}
      </div>
    </figure>
  )
}

function TrendTooltip({
  active,
  payload,
  metricLabel,
}: TooltipContentProps & { metricLabel: string }) {
  const point = payload[0]?.payload as TrendPoint | undefined
  if (!active || point === undefined) return null
  const { date, month } = dayParts(point.day)
  const sinceText =
    point.since === null || nextDay(point.since) === point.day
      ? null
      : `自 ${dayParts(point.since).month}月${dayParts(point.since).date}日 起`
  return (
    <div className="min-w-36 rounded-md bg-inverse-surface px-3 py-2.5 text-label text-inverse-on-surface shadow-3">
      <p className="mb-1.5 text-inverse-on-surface/70">
        {month}月{date}日{sinceText === null ? '' : `（${sinceText}）`}
      </p>
      {point.added === null ? (
        <p>无数据</p>
      ) : (
        <>
          <p className="flex items-baseline gap-2">
            <b className="text-body font-semibold tabular-nums">
              {point.added >= 0 ? '+' : ''}
              {count(point.added)}
            </b>
            <span className="text-inverse-on-surface/70">新增{metricLabel}</span>
          </p>
          {point.total === null ? null : (
            <p className="mt-1 flex items-baseline gap-2">
              <b className="text-body font-semibold tabular-nums">{count(point.total)}</b>
              <span className="text-inverse-on-surface/70">累计</span>
            </p>
          )}
        </>
      )}
    </div>
  )
}
