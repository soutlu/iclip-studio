import { useState, type ReactNode } from 'react'
import { Icon } from '@/shared/icons'
import { formatLocalDate } from '@/shared/lib/date-range'
import { cn } from '@/shared/lib/utils'
import { niceTicks, TrendChart, type ChartModel, type ChartPoint } from '@/shared/ui/chart'
import { UserAvatar } from '@/shared/ui/user-avatar'
import {
  ALL_METRICS,
  METRICS,
  ROW_METRICS,
  addedText,
  countText,
  dayParts,
  momentLabel,
  nextDay,
  platformLabel,
} from './publication-format'
import type { MetricKey, Publication, PublicationDaily } from './publications.api'

const NO_DATA = '已发布，暂无数据'
const TREND_HEIGHT = 140

/** 需求详情交付物一行里的发布情况：状态与打开链接，已发布的再接四项数据和按日新增。 */
export function PublicationRowDetails({ publication }: { publication: Publication }) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <PublicationStatusLine
        publication={publication}
        trailing={<PublicationLink className="ml-auto" publication={publication} />}
        withAccount
      />
      {publication.status === 'published' ? (
        <PublishedData metrics={ROW_METRICS} publication={publication} variant="row" />
      ) : null}
    </div>
  )
}

/** 成片查看层里的发布情况：账号、状态、文案，已发布的再接八项数据和按日新增。 */
export function PublicationPanel({ publication }: { publication: Publication }) {
  return (
    <div aria-label="发布情况" className="flex min-w-0 flex-col gap-4" role="group">
      <div className="flex flex-col gap-2">
        <p className="flex min-w-0 items-center gap-2">
          <UserAvatar avatarUrl="" className="size-6 text-caption" name={publication.account} />
          <span className="truncate text-body font-medium text-on-surface">
            {publication.account}
          </span>
          <span className="shrink-0 text-body-sm text-on-surface-muted">
            {platformLabel(publication)}
          </span>
        </p>
        <PublicationStatusLine publication={publication} />
      </div>
      {publication.caption.trim() === '' ? null : (
        <p className="text-body-sm break-words whitespace-pre-line text-on-surface-variant">
          {publication.caption}
        </p>
      )}
      {publication.status === 'published' ? (
        <PublishedData metrics={ALL_METRICS} publication={publication} variant="panel" />
      ) : null}
    </div>
  )
}

/** 「在 TikTok 打开」文字链接；没有帖子地址时不显示。 */
function PublicationLink({
  className,
  publication,
}: {
  className?: string
  publication: Publication
}) {
  if (publication.status !== 'published' || publication.externalUrl === null) return null
  return (
    <a
      className={cn(
        'inline-flex min-w-0 shrink-0 items-center gap-1 rounded-xs text-body-sm text-on-surface underline decoration-hairline underline-offset-4 ui-focus hover:decoration-on-surface',
        className,
      )}
      href={publication.externalUrl}
      rel="noreferrer"
      target="_blank"
    >
      在 {platformLabel(publication)} 打开
      <Icon className="shrink-0 text-on-surface-variant" decorative name="external" size="sm" />
    </a>
  )
}

const STATUS_LOOKS = {
  publishing: { icon: 'loading', tone: 'text-on-surface-variant' },
  published: { icon: 'check', tone: 'text-on-surface-variant' },
  failed: { icon: 'alert', tone: 'text-error' },
} as const

const statusText = (publication: Publication, withAccount: boolean): string => {
  switch (publication.status) {
    case 'publishing':
      return `正在发布到 ${platformLabel(publication)}…`
    case 'failed':
      return publication.error === null ? '发布失败' : `发布失败：${publication.error}`
    case 'published': {
      const parts = ['已发布']
      if (publication.publishedAt !== null) parts.push(momentLabel(publication.publishedAt))
      if (withAccount) parts.push(publication.account)
      return parts.join(' · ')
    }
  }
}

/** 发布状态一行：图标加文字，三种状态同一种写法；失败时写出原因。 */
function PublicationStatusLine({
  publication,
  trailing,
  withAccount = false,
}: {
  publication: Publication
  trailing?: ReactNode
  withAccount?: boolean
}) {
  const look = STATUS_LOOKS[publication.status]
  const failed = publication.status === 'failed'
  return (
    <p className={cn('flex min-w-0 items-start gap-1.5 text-body-sm', look.tone)}>
      <Icon
        className={cn('mt-0.5 shrink-0', publication.status === 'publishing' && 'animate-spin')}
        decorative
        name={look.icon}
        size="sm"
      />
      <span className={cn('min-w-0', failed ? 'break-words' : 'truncate')}>
        {statusText(publication, withAccount)}
      </span>
      {trailing}
    </p>
  )
}

function PublishedData({
  metrics,
  publication,
  variant,
}: {
  metrics: readonly MetricKey[]
  publication: Publication
  variant: 'row' | 'panel'
}) {
  const [selected, setSelected] = useState<MetricKey>('views')
  if (publication.metrics === null) {
    return <p className="text-label text-on-surface-muted">{NO_DATA}</p>
  }
  const { daily } = publication
  const added = daily.length >= 2 ? daily.at(-1)?.added : undefined
  return (
    <>
      <div
        aria-label="发布数据"
        className={cn(
          'grid rounded-lg bg-surface-container-low p-1',
          variant === 'row' ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-2 gap-y-1',
        )}
        role="group"
      >
        {metrics.map((key) => (
          <MetricCell
            added={added?.[key]}
            key={key}
            metric={key}
            onSelect={METRICS[key].additive ? () => setSelected(key) : undefined}
            selected={selected === key}
            value={publication.metrics?.values[key]}
          />
        ))}
      </div>
      <PublicationTrend daily={daily} metric={selected} />
      <p className="text-label text-on-surface-muted tabular-nums">
        数据截至 {momentLabel(publication.metrics.capturedAt)}
      </p>
    </>
  )
}

/** 一项数据：名称、累计值（缺的写「暂无」），有上一份快照时再写新增；能在趋势图里看的可以点。 */
function MetricCell({
  added,
  metric,
  onSelect,
  selected,
  value,
}: {
  added: number | undefined
  metric: MetricKey
  onSelect: (() => void) | undefined
  selected: boolean
  value: number | undefined
}) {
  const look = METRICS[metric]
  const body = (
    <>
      <span className="text-label text-on-surface-muted">{look.label}</span>
      <span className="text-body font-semibold text-on-surface tabular-nums">
        {value === undefined ? (
          <span className="font-normal text-on-surface-muted">暂无</span>
        ) : (
          look.format(value)
        )}
      </span>
      {added === undefined ? null : (
        <span className="text-label text-on-surface-muted tabular-nums">
          {addedText(metric, added)}
        </span>
      )}
    </>
  )
  const cell = 'flex min-w-0 flex-col items-center gap-0.5 rounded-md px-2 py-2 text-center'
  if (onSelect === undefined) return <div className={cell}>{body}</div>
  return (
    <button
      aria-pressed={selected}
      className={cn(cell, 'ui-state cursor-pointer ui-focus', selected && 'bg-state-active')}
      onClick={onSelect}
      title={`查看每日新增${look.label}`}
      type="button"
    >
      {body}
    </button>
  )
}

const dayLabel = (day: string) => {
  const { date, month } = dayParts(day)
  return `${month}月${date}日`
}

/** 读取时刻在本机时区的日期，`YYYY-MM-DD`。 */
const localDay = (iso: string) => formatLocalDate(new Date(iso))

/**
 * 第一份到最后一份快照之间按本机日期逐日排开，没有快照的日子留空；每格是较上一份快照的新增。
 * 日期取每份快照读取时刻的本机日期（接口的 `day` 是按北京时间归日用的）；同一本机日期有两份时只画后一份。
 */
const trendModel = (daily: readonly PublicationDaily[], metric: MetricKey): ChartModel => {
  const look = METRICS[metric]
  const byDay = new Map<string, { item: PublicationDaily; since: string | null }>()
  daily.forEach((item, index) => {
    const previous = daily[index - 1]
    byDay.set(localDay(item.capturedAt), {
      item,
      since: previous === undefined ? null : localDay(previous.capturedAt),
    })
  })
  const points: ChartPoint[] = []
  const firstItem = daily[0]
  const lastItem = daily.at(-1)
  const first = firstItem === undefined ? undefined : localDay(firstItem.capturedAt)
  const last = lastItem === undefined ? undefined : localDay(lastItem.capturedAt)
  for (
    let day = first;
    day !== undefined && last !== undefined && day <= last;
    day = nextDay(day)
  ) {
    const found = byDay.get(day)
    const item = found?.item
    const added = item?.added[metric]
    const total = item?.values[metric]
    const since = found?.since ?? null
    const { date, month } = dayParts(day)
    points.push({
      inactive: false,
      key: day,
      line: null,
      parts: null,
      rows:
        item === undefined
          ? [{ name: '这一天没有数据', value: '—' }]
          : [
              {
                name: `新增${look.label}`,
                value: added === undefined ? '暂无' : addedText(metric, added),
              },
              { name: '累计', value: total === undefined ? '暂无' : look.format(total) },
            ],
      slow: null,
      tick: `${month}/${date}`,
      // 第一份快照的新增就是发布以来的累计；隔了几天的新增写明从哪天算起
      title:
        item === undefined || (since !== null && nextDay(since) === day)
          ? dayLabel(day)
          : since === null
            ? `${dayLabel(day)}（发布以来）`
            : `${dayLabel(day)}（自 ${dayLabel(since)} 起）`,
      value: added ?? null,
    })
  }
  const values = points.flatMap((point) => (point.value === null ? [] : [point.value]))
  const low = Math.min(0, ...values)
  const high = Math.max(0, ...values)
  const integer = metric !== 'totalTimeWatched'
  const yTicks = niceTicks(low, Math.max(high * 1.08, low + (integer ? 4 : 1)), 4, integer)
  return {
    area: false,
    axis: (value) => (metric === 'totalTimeWatched' ? look.format(value) : countText(value)),
    baseline: null,
    dayMarks: false,
    hasLine: false,
    hasSlow: false,
    hourly: false,
    kind: 'bar',
    partColors: [],
    points,
    yTicks,
  }
}

/** 按日新增的柱状图，图上方写当前看的是哪一项。 */
function PublicationTrend({
  daily,
  metric,
}: {
  daily: readonly PublicationDaily[]
  metric: MetricKey
}) {
  const label = `每日新增${METRICS[metric].label}`
  return (
    <figure className="flex min-w-0 flex-col gap-1">
      <figcaption className="text-label text-on-surface-variant">{label}</figcaption>
      <TrendChart height={TREND_HEIGHT} label={label} model={trendModel(daily, metric)} />
    </figure>
  )
}
