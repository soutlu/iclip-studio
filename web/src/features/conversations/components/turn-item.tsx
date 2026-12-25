import type { Item, Reasoning } from '@soutlu/cue-sdk'
import { memo, useEffect, useRef, useState, type ReactNode } from 'react'
import { Icon } from '@/shared/icons'
import { cn } from '@/shared/lib/utils'
import { useCopyFeedback } from '@/shared/ui/copy-feedback'
import { Markdown } from '@/shared/ui/markdown'
import { DisclosureBody, DisclosureChevron } from './disclosure'
import { TaskNoticeBubble } from './task-notice-bubble'
import { DetailText, Indented, RowIcon, ToolLine } from './tool-line'
import type { BackgroundTasks } from './turn-items'
import { UserBubble } from './user-bubble'

type TurnItemProps = {
  item: Item
  live: boolean
  backgroundTasks: BackgroundTasks
}

export const TurnItem = memo(function TurnItem({ backgroundTasks, item, live }: TurnItemProps) {
  switch (item.type) {
    case 'assistant_message':
      return <Markdown className="leading-[1.75]" text={item.text} />
    case 'user_message':
      return <UserBubble content={item.content} />
    case 'notification':
      return <TaskNoticeBubble task={backgroundTasks.get(item.tool_call_id)} text={item.text} />
    case 'reasoning':
      return <ThinkingBlock live={live} reasoning={item} />
    case 'tool_call':
      return <ToolLine call={item} />
    case 'compaction':
      return <p className="text-body-sm text-chat-muted-text">对话已压缩</p>
  }
})

type RunFailedNoticeProps = {
  error: string
  onContinue?: (() => void) | undefined
  continueDisabled?: boolean | undefined
  feedback?: ReactNode
}

export function RunFailedNotice({
  continueDisabled = false,
  error,
  feedback,
  onContinue,
}: RunFailedNoticeProps) {
  const { copied, copy } = useCopyFeedback()
  return (
    <div className="flex min-h-8 flex-wrap items-center gap-2 text-body">
      <Icon className="shrink-0 text-chat-status-error" decorative name="failed" size="sm" />
      <span className="text-chat-secondary-text">该轮未完成</span>
      {onContinue === undefined ? null : (
        <button
          className="inline-flex h-7 ui-state cursor-pointer items-center gap-1 rounded-full px-2.5 text-body-sm font-medium text-chat-message-text ui-focus"
          disabled={continueDisabled}
          onClick={onContinue}
          type="button"
        >
          <Icon decorative name="next" size="xs" />
          继续
        </button>
      )}
      {feedback}
      <button
        className="ml-auto inline-flex cursor-pointer items-center gap-1 rounded-xs text-body-sm text-chat-muted-text decoration-1 underline-offset-3 ui-focus ui-motion-s hover:text-chat-secondary-text hover:underline"
        onClick={() => void copy(error)}
        type="button"
      >
        <Icon decorative name={copied ? 'check' : 'copy'} size="xs" />
        {copied ? '已复制' : '复制错误信息'}
      </button>
    </div>
  )
}

function useThinkingSeconds(live: boolean, durationMs: number | undefined): number | null {
  const startedRef = useRef<number | null>(null)
  const [seconds, setSeconds] = useState<number | null>(null)

  useEffect(() => {
    if (!live) return
    startedRef.current ??= Date.now()
    const started = startedRef.current
    const id = setInterval(() => setSeconds(Math.round((Date.now() - started) / 1000)), 1000)
    return () => clearInterval(id)
  }, [live])

  if (live) return seconds ?? 0
  return durationMs === undefined ? seconds : Math.round(durationMs / 1000)
}

function ThinkingBlock({ live, reasoning }: { live: boolean; reasoning: Reasoning }) {
  const [open, setOpen] = useState(false)
  const seconds = useThinkingSeconds(live, reasoning.duration_ms)

  return (
    <div className="flex flex-col">
      <button
        aria-expanded={open}
        className="group/row flex min-h-5 w-full cursor-pointer items-center gap-2 rounded-xs text-left text-body leading-5 text-chat-secondary-text ui-focus"
        onClick={() => setOpen(!open)}
        type="button"
      >
        <RowIcon name="thinking" />
        <span className={cn(live && 'animate-pulse')}>{live ? '思考中…' : '思考过程'}</span>
        {seconds === null ? null : <span className="text-chat-muted-text">{seconds} 秒</span>}
        <DisclosureChevron
          className="text-chat-muted-text ui-motion-s group-hover/row:text-chat-message-text"
          open={open}
        />
      </button>
      <DisclosureBody open={open}>
        <Indented>
          <DetailText>{reasoning.text}</DetailText>
        </Indented>
      </DisclosureBody>
    </div>
  )
}
