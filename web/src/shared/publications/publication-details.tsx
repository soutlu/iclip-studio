import { Icon } from '@/shared/icons'
import { cn } from '@/shared/lib/utils'
import { UserAvatar } from '@/shared/ui/user-avatar'
import {
  ALL_METRICS,
  METRICS,
  NO_DATA,
  ROW_METRICS,
  compactCount,
  compactText,
  exactText,
  momentLabel,
  platformLabel,
} from './publication-format'
import { PublicationTrend } from './publication-trend-view'
import type { MetricKey, Publication } from './publications.api'
import { useTrendMetric } from './use-trend-metric'

type PublicationPanelProps = {
  publication: Publication
  /** 跟在状态后面的一句，如播放是账号平时的多少倍。 */
  note?: string | undefined
}

/** 成片详情里的发布情况：账号、状态、文案，已发布的再接八项数据和趋势。 */
export function PublicationPanel({ publication, note }: PublicationPanelProps) {
  const lead = (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-col gap-2">
        <p className="flex min-w-0 items-center gap-2">
          <UserAvatar
            avatarUrl=""
            className="size-6 bg-surface-container-highest text-caption"
            name={publication.account}
          />
          <span className="truncate text-body font-medium text-on-surface">
            {publication.account}
          </span>
          <span className="shrink-0 text-body-sm text-on-surface-muted">
            {platformLabel(publication)}
          </span>
        </p>
        <PublicationStatusLine publication={publication} />
        {note === undefined ? null : (
          <p className="flex items-center gap-1.5 text-body-sm font-medium text-on-surface">
            <Icon className="shrink-0" decorative name="chart" size="sm" />
            {note}
          </p>
        )}
      </div>
      {publication.caption.trim() === '' ? null : (
        <p className="text-body-sm break-words whitespace-pre-line text-on-surface-variant">
          {publication.caption}
        </p>
      )}
    </div>
  )
  return (
    <div aria-label="发布情况" className="min-w-0" role="group">
      {publication.status === 'published' ? (
        <div className="flex min-w-0 flex-col gap-4">
          {lead}
          <PublicationData publication={publication} />
        </div>
      ) : (
        lead
      )}
    </div>
  )
}

/** 「在 TikTok 打开」文字链接；没有帖子地址时不显示。 */
export function PublicationLink({ publication }: { publication: Publication }) {
  if (publication.status !== 'published' || publication.externalUrl === null) return null
  return (
    <a
      className="inline-flex min-w-0 shrink-0 items-center gap-1 rounded-xs text-body-sm text-on-surface underline decoration-hairline underline-offset-4 ui-focus hover:decoration-on-surface"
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
  scheduled: { icon: 'calendar', tone: 'text-on-surface-variant' },
  published: { icon: 'check', tone: 'text-on-surface-variant' },
  failed: { icon: 'alert', tone: 'text-error' },
} as const

const statusText = (publication: Publication, withAccount: boolean): string => {
  switch (publication.status) {
    case 'publishing': {
      if (publication.scheduledAt === null) return `正在发布到 ${platformLabel(publication)}…`
      // 定时发布在视频传完、帖子建好之前也是发布中，写成正在排期，免得看成马上就发
      const parts = ['正在排期', momentLabel(publication.scheduledAt)]
      if (withAccount) parts.push(publication.account)
      return parts.join(' · ')
    }
    case 'scheduled': {
      const parts = ['已排期']
      if (publication.scheduledAt !== null) parts.push(momentLabel(publication.scheduledAt))
      if (withAccount) parts.push(publication.account)
      return parts.join(' · ')
    }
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

/** 发布状态一行：图标加文字，各状态同一种写法；失败时写出原因。`withAccount` 时在时间后写账号。 */
export function PublicationStatusLine({
  publication,
  withAccount = false,
}: {
  publication: Publication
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
    </p>
  )
}

/** 四项数据（播放、点赞、评论、分享）排成一行；平台还没给数据时只写一句，缺的那几项不写。 */
export function PublicationDataLine({ publication }: { publication: Publication }) {
  const values = publication.metrics?.values
  const shown = ROW_METRICS.flatMap((key) => {
    const value = values?.[key]
    return value === undefined ? [] : [{ key, value }]
  })
  if (shown.length === 0) {
    return <p className="text-label text-on-surface-muted">{NO_DATA}</p>
  }
  return (
    <dl aria-label="发布数据" className="flex shrink-0 flex-wrap gap-x-8 gap-y-2" role="group">
      {shown.map(({ key, value }) => (
        <div className="flex flex-col-reverse" key={key}>
          <dt className="text-label text-on-surface-muted">{METRICS[key].label}</dt>
          <dd className="text-title font-semibold text-on-surface tabular-nums">
            {compactCount(value)}
          </dd>
        </div>
      ))}
    </dl>
  )
}

/** 八项数据一排四个，下面是选中那一项的趋势和更新时间；平台还没给数据时只写一句。能累加、有值的格子可以点，在趋势图里看。 */
function PublicationData({ publication }: { publication: Publication }) {
  const { charted, select, selected } = useTrendMetric(ALL_METRICS, publication.metrics?.values)
  if (publication.metrics === null) {
    return (
      <p className="flex items-center gap-1.5 text-body-sm text-on-surface-muted">
        <Icon className="shrink-0" decorative name="chart" size="sm" />
        {NO_DATA}
      </p>
    )
  }
  const { capturedAt, values } = publication.metrics
  return (
    <>
      <div aria-label="发布数据" className="-mx-2 grid grid-cols-4 gap-1" role="group">
        {ALL_METRICS.map((key) => (
          <MetricCell
            key={key}
            metric={key}
            onSelect={charted.includes(key) ? () => select(key) : undefined}
            selected={selected === key}
            value={values[key]}
          />
        ))}
      </div>
      <div className="flex min-w-0 flex-col gap-3">
        {selected === undefined ? null : (
          <PublicationTrend
            daily={publication.daily}
            metric={selected}
            title={`${METRICS[selected].label}趋势`}
          />
        )}
        <p className="text-right text-label text-on-surface-muted tabular-nums">
          更新于 {momentLabel(capturedAt)}
        </p>
      </div>
    </>
  )
}

/** 一项数据：名称和累计值，上万的数写成「1.2万」，悬停看全数，缺的写「暂无」；能在趋势图里看的可以点。 */
function MetricCell({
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
  const look = METRICS[metric]
  const body = (
    <>
      <span className="text-label text-on-surface-muted">{look.label}</span>
      <span
        className="text-title font-semibold whitespace-nowrap text-on-surface tabular-nums"
        title={value === undefined ? undefined : exactText(metric, value)}
      >
        {value === undefined ? (
          <span className="text-body font-normal text-on-surface-muted">暂无</span>
        ) : (
          compactText(metric, value)
        )}
      </span>
    </>
  )
  const cell = 'flex min-w-0 flex-col items-start gap-0.5 rounded-sm px-2 py-1.5 text-left'
  if (onSelect === undefined) return <div className={cell}>{body}</div>
  return (
    <button
      aria-pressed={selected}
      className={cn(cell, 'ui-state cursor-pointer ui-focus', selected && 'bg-state-active')}
      onClick={onSelect}
      title={`查看${look.label}趋势`}
      type="button"
    >
      {body}
    </button>
  )
}
