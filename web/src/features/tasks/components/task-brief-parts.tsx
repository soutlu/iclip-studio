import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { cn } from '@/shared/lib/utils'
import { versionLabel } from '../task-labels'
import type { TaskDelivery } from '../tasks.api'

// 形如「0–3 秒：…」的分段，时间单独一列
const SEGMENT = /^\s*(\d+(?:\.\d+)?\s*[-–~～至]\s*\d+(?:\.\d+)?\s*秒)\s*[·・:：]\s*(\S.*)$/

/** 需求描述，按行写，分段的时间单独一列；放不下时在里面滚动，`compact` 时矮一些。 */
export function TaskDescription({ compact, text }: { text: string; compact: boolean }) {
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

/** 各版的修改意见，新的在前。 */
export function TaskFeedbacks({
  deliveries,
}: {
  deliveries: readonly Pick<TaskDelivery, 'feedback' | 'outcome' | 'version'>[]
}) {
  return deliveries
    .filter(({ feedback, outcome }) => outcome === 'changes_requested' && feedback !== null)
    .toReversed()
    .map(({ feedback, version }) => (
      <p
        aria-label={`${versionLabel(version)}的修改意见`}
        className="max-w-6xl rounded-md bg-surface-container-low px-3.5 py-2.5 text-ui text-pretty wrap-anywhere whitespace-pre-wrap text-on-surface-variant"
        key={version}
        role="note"
      >
        <b className="mr-2.5 font-semibold text-on-surface">{versionLabel(version)}</b>
        {feedback}
      </p>
    ))
}
