import { useState, type ReactNode } from 'react'
import { Icon } from '@/shared/icons'
import { cn } from '@/shared/lib/utils'
import { videoClock } from '@/shared/ui/media-preview/attachment-format'
import { BLOCK_SURFACE } from './card-frame'
import { LinkText } from './link-text'
import { CardVideo } from './media'
import { countryLabel, durationLabel } from './task-format'
import type { Reference, TaskDetailView } from './views'

/** 规格里的一格；值为 null 的不显示。 */
export type Spec = { label: string; value: string | null }

/**
 * 规格：业务线、交付类型、制作方式、目标国家、使用平台、视频时长，再接调用方补的几项（如期望交付日），放在浅色底的
 * 块里，一格一项；空的项不显示。
 */
export function SpecGrid({
  extra = [],
  task,
}: {
  task: {
    business_line: string | null
    delivery_type: string
    production_method: string
    country: string
    platform: string | null
    duration_seconds: number | null
  }
  extra?: readonly Spec[]
}) {
  const specs: Spec[] = [
    { label: '业务线', value: task.business_line },
    { label: '交付类型', value: task.delivery_type },
    { label: '制作方式', value: task.production_method },
    { label: '目标国家', value: countryLabel(task.country) },
    { label: '使用平台', value: task.platform },
    { label: '视频时长', value: durationLabel(task.duration_seconds) },
    ...extra,
  ]
  return (
    <dl
      aria-label="规格"
      className={cn(
        'grid grid-cols-[repeat(auto-fit,minmax(5.5rem,1fr))] gap-x-4 gap-y-3 rounded-md px-4 py-3',
        BLOCK_SURFACE,
      )}
    >
      {specs.map(({ label, value }) =>
        value === null ? null : (
          <div className="flex min-w-0 flex-col gap-0.5" key={label}>
            <dt className="text-label text-on-surface-muted">{label}</dt>
            <dd className="truncate font-medium tabular-nums" title={value}>
              {value}
            </dd>
          </div>
        ),
      )}
    </dl>
  )
}

export function TaskDescription({ text }: { text: string }) {
  return text.trim() === '' ? (
    <p className="text-body-sm text-on-surface-muted">暂未填写需求描述</p>
  ) : (
    <p className="wrap-anywhere whitespace-pre-wrap">{text}</p>
  )
}

/** 一节的小标题与内容。 */
export function FactSection({ children, title }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex min-w-0 flex-col gap-2">
      <h3 className="text-label text-on-surface-muted">{title}</h3>
      {children}
    </section>
  )
}

const PROGRESS_STEPS = [
  { label: '待认领', status: 'submitted' },
  { label: '进行中', status: 'producing' },
  { label: '待验收', status: 'delivered' },
  { label: '已验收', status: 'accepted' },
] as const satisfies readonly { label: string; status: TaskDetailView['status'] }[]

/**
 * 当前进度：一行四步，按需求单的主状态（`status`）标出所在的一步，之前的算走过。
 * 不在这四步里的（已撤回、草稿）不显示。
 */
export function TaskProgress({ status }: { status: TaskDetailView['status'] }) {
  const current = PROGRESS_STEPS.findIndex((step) => step.status === status)
  if (current < 0) return null
  return (
    <ol
      aria-label="当前进度"
      className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-hairline pt-3 text-label"
    >
      {PROGRESS_STEPS.map((step, index) => (
        <li
          aria-current={index === current ? 'step' : undefined}
          className={cn(
            'flex items-center gap-1.5',
            index === current
              ? 'font-semibold text-on-surface'
              : index < current
                ? 'text-on-surface-variant'
                : 'text-on-surface-faint',
          )}
          key={step.status}
        >
          {index === 0 ? null : <span aria-hidden className="mr-1.5 h-px w-5 bg-hairline" />}
          <span aria-hidden className="size-1.5 rounded-full bg-current" />
          {step.label}
        </li>
      ))}
    </ol>
  )
}

const TILE = 'relative aspect-[3/4] w-full overflow-hidden rounded-md'

/**
 * 参考项，按下单时的顺序：视频横向排开，放不下时换行，已转存的是带时长的视频小图、点了原位播放，正在转存的写明，
 * 转存失败的写原因，来源链接收在小图下面；普通链接排在视频后面，一条一行。没有参考项时不显示。
 */
export function ReferenceList({ references }: { references: readonly Reference[] }) {
  if (references.length === 0) return null
  const videos = references.filter((reference) => reference.status !== 'link')
  const links = references.filter((reference) => reference.status === 'link')
  return (
    <FactSection title="参考视频">
      {videos.length === 0 ? null : (
        <ul className="flex flex-wrap items-start gap-3">
          {videos.map((reference, index) => (
            <ReferenceVideo
              key={reference.url}
              label={`参考视频 ${index + 1}`}
              reference={reference}
            />
          ))}
        </ul>
      )}
      {links.length === 0 ? null : (
        <ul className="flex flex-col items-start gap-1">
          {links.map((reference) => (
            <li className="flex max-w-full min-w-0" key={reference.url}>
              <LinkText className="max-w-full" url={reference.url} />
            </li>
          ))}
        </ul>
      )}
    </FactSection>
  )
}

/** 一条参考视频；播放时小图加宽，放得下播放器的控制条。 */
function ReferenceVideo({ label, reference }: { label: string; reference: Reference }) {
  const [playing, setPlaying] = useState(false)
  return (
    <li className={cn('flex min-w-0 flex-col gap-1', playing ? 'w-56' : 'w-28')}>
      {reference.status === 'ready' ? (
        playing ? (
          <CardVideo autoPlay className={TILE} label={label} url={reference.url} />
        ) : (
          <ReadyCover label={label} onPlay={() => setPlaying(true)} reference={reference} />
        )
      ) : reference.status === 'pending' ? (
        <span className={`${TILE} grid place-items-center bg-surface-container`}>
          <span className="flex flex-col items-center gap-1.5 text-label text-on-surface-muted">
            <Icon className="animate-spin" decorative name="loading" size="sm" />
            转存中
          </span>
        </span>
      ) : (
        <span className={`${TILE} flex flex-col justify-center gap-1 bg-surface-container p-2`}>
          <span className="flex items-center gap-1 text-label font-medium text-error">
            <Icon decorative name="failed" size="xs" />
            转存失败
          </span>
          {reference.error === null ? null : (
            <span className="line-clamp-6 text-caption break-all text-on-surface-variant">
              {reference.error}
            </span>
          )}
        </span>
      )}
      {reference.source_url === null ? null : (
        <LinkText className="max-w-full text-caption" url={reference.source_url} />
      )}
    </li>
  )
}

/** 已转存的参考视频封面：视频画面作底，中间播放按钮，左下角真实时长。 */
function ReadyCover({
  label,
  onPlay,
  reference,
}: {
  label: string
  onPlay: () => void
  reference: Reference
}) {
  const clock = videoClock(reference.duration_ms)
  return (
    <button
      aria-label={`播放 ${label}`}
      className={`${TILE} cursor-pointer bg-scrim ui-focus`}
      onClick={onPlay}
      type="button"
    >
      <video
        aria-hidden
        className="pointer-events-none size-full object-cover"
        muted
        playsInline
        preload="metadata"
        src={`${reference.url}#t=0.1`}
        tabIndex={-1}
      />
      <span className="absolute inset-0 grid place-items-center">
        <span className="grid size-9 place-items-center rounded-full bg-scrim/60 text-on-scrim">
          <Icon decorative name="play" size="sm" />
        </span>
      </span>
      {clock === null ? null : (
        <span className="absolute bottom-1.5 left-1.5 rounded-sm bg-scrim/60 px-1.5 text-label text-on-scrim tabular-nums">
          {clock}
        </span>
      )}
    </button>
  )
}
