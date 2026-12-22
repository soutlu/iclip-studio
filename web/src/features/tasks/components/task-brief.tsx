import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { cn } from '@/shared/lib/utils'
import { PublicationDataLine, PublicationStatusLine, type Publication } from '@/shared/publications'
import {
  DELIVERY_TYPE_LABELS,
  PRODUCTION_METHOD_LABELS,
  TASK_COUNTRIES,
  versionLabel,
} from '../task-labels'
import type { Task } from '../tasks.api'

type TaskBriefProps = {
  task: Task
  /** 验收通过那一版的发布记录：已发布时在描述旁写数据，其余写状态。 */
  publication: Publication | undefined
  /** 左边是交付视频时描述矮一些，给素材让位置。 */
  compact: boolean
}

/** 面板里的需求描述，下面依次是列表上收起的几列、发布状态、各版的修改意见。 */
export function TaskBrief({ compact, publication, task }: TaskBriefProps) {
  const published = publication?.status === 'published' ? publication : undefined
  const feedbacks = task.deliveries.filter(
    ({ feedback, outcome }) => outcome === 'changes_requested' && feedback !== null,
  )
  return (
    <div className="task-panel-brief flex flex-col gap-3.5" data-part="brief">
      <div className="flex flex-wrap items-start justify-between gap-x-10 gap-y-3">
        <Description compact={compact} text={task.description} />
        {published === undefined ? null : <PublicationDataLine publication={published} />}
      </div>
      <HiddenColumns task={task} />
      {publication === undefined || published !== undefined ? null : (
        <PublicationStatusLine publication={publication} withAccount />
      )}
      {feedbacks.toReversed().map(({ feedback, id, version }) => (
        <p
          aria-label={`${versionLabel(version)}的修改意见`}
          className="max-w-6xl rounded-md bg-surface-container-low px-3.5 py-2.5 text-ui text-pretty wrap-anywhere whitespace-pre-wrap text-on-surface-variant"
          key={id}
          role="note"
        >
          <b className="mr-2.5 font-semibold text-on-surface">{versionLabel(version)}</b>
          {feedback}
        </p>
      ))}
    </div>
  )
}

// 形如「0–3 秒：…」的分段，时间单独一列
const SEGMENT = /^\s*(\d+(?:\.\d+)?\s*[-–~～至]\s*\d+(?:\.\d+)?\s*秒)\s*[·・:：]\s*(\S.*)$/

function Description({ compact, text }: { text: string; compact: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  const { clipped, more } = useClipped(ref, text)
  if (text.trim() === '') {
    return <p className="text-body text-on-surface-muted">未填写描述</p>
  }
  // 按行在全文里的起点做 key：行没有标识，内容也可能重复
  const lines = text.split('\n').reduce<{ start: number; text: string }[]>((all, line) => {
    const last = all.at(-1)
    all.push({ start: last === undefined ? 0 : last.start + last.text.length + 1, text: line })
    return all
  }, [])
  return (
    <div
      className={cn(
        'max-w-3xl min-w-0 flex-[1_1_280px] overflow-y-auto rounded-xs text-body leading-6 text-pretty wrap-anywhere text-on-surface ui-focus',
        compact ? 'max-h-30' : 'max-h-60',
        more && 'mask-b-from-80%',
      )}
      ref={ref}
      // 能滚动时要能用键盘聚焦后滚动
      {...(clipped ? { 'aria-label': '需求描述', role: 'region', tabIndex: 0 } : {})}
    >
      {lines.map(({ start, text: line }) => (
        <DescriptionLine key={start} text={line} />
      ))}
    </div>
  )
}

function DescriptionLine({ text }: { text: string }): ReactNode {
  const [, time, content] = SEGMENT.exec(text) ?? []
  if (time === undefined || content === undefined) return <p className="min-h-6">{text}</p>
  return (
    <p className="flex gap-3.5">
      <b className="w-16 shrink-0 font-medium text-on-surface-variant tabular-nums">{time}</b>
      <span className="min-w-0">{content}</span>
    </p>
  )
}

/** 描述是否显示不完（`clipped`），以及下面是否还有没看到的（`more`）。 */
function useClipped(ref: RefObject<HTMLElement | null>, content: string) {
  const [state, setState] = useState({ clipped: false, more: false })
  useEffect(() => {
    const element = ref.current
    if (element === null) return
    const measure = () => {
      const hidden = element.scrollHeight - element.clientHeight
      const clipped = hidden > 1
      const more = clipped && hidden - element.scrollTop > 4
      setState((prev) =>
        prev.clipped === clipped && prev.more === more ? prev : { clipped, more },
      )
    }
    // 开始观察时会先回调一次，不用另外先量
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    element.addEventListener('scroll', measure, { passive: true })
    return () => {
      observer.disconnect()
      element.removeEventListener('scroll', measure)
    }
  }, [content, ref])
  return state
}

/** 列表因为窄而收起的几列，展开后补在这里；哪几项出现由样式按列表的宽度定。 */
function HiddenColumns({ task }: { task: Task }) {
  const cts = [...new Set(task.products.flatMap(({ ct }) => (ct === null ? [] : [ct.code])))]
  const delivery = [
    DELIVERY_TYPE_LABELS[task.deliveryType],
    PRODUCTION_METHOD_LABELS[task.productionMethod],
    ...(task.durationSeconds === null ? [] : [`${task.durationSeconds} 秒`]),
  ]
  const platform = [task.platform, TASK_COUNTRIES[task.country] ?? task.country].filter(
    (each) => each !== null,
  )
  const requester = [task.creator.name, ...task.creator.departments]
  const items = [
    { key: 'requester', label: '提交人', text: requester.join(' · ') },
    { key: 'platform', label: '平台与地区', text: platform.join(' · ') },
    { key: 'ct', label: 'CT', text: cts.join('、') },
    { key: 'delivery', label: '交付内容', text: delivery.join(' · ') },
  ].filter(({ text }) => text !== '')
  return (
    <ul className="task-panel-meta flex-wrap gap-x-5 gap-y-1.5 text-ui text-on-surface-variant">
      {items.map(({ key, label, text }) => (
        <li data-meta={key} key={key} title={label}>
          {text}
        </li>
      ))}
    </ul>
  )
}
