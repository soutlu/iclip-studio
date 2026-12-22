import { useEffect, useEffectEvent, useRef, useState, type ReactNode, type Ref } from 'react'
import { errorMessageOf } from '@/shared/api/client'
import { maxOf } from '@/shared/api/contract-limits'
import { zFeedbackIn } from '@/shared/api/generated/zod.gen'
import { Icon } from '@/shared/icons'
import { cn } from '@/shared/lib/utils'
import type { TranscriptTurn } from '@/shared/transcript/vendor'
import { Button, IconButton } from '@/shared/ui/button'
import { ChipGroup, FilterChip } from '@/shared/ui/chip'
import { Input } from '@/shared/ui/field'
import { toast } from '@/shared/ui/toast'
import type { FeedbackIn } from '../feedback.api'
import { TOUCH_HIT_40 } from './touch-hit'

type ProblemTag = 'misunderstood' | 'storyboard' | 'error' | 'suggestion'

const PROBLEM_TAGS: readonly { tag: ProblemTag; label: string }[] = [
  { label: '理解有偏差', tag: 'misunderstood' },
  { label: '分镜不满意', tag: 'storyboard' },
  { label: '报错/卡顿', tag: 'error' },
  { label: '提建议', tag: 'suggestion' },
]

const COMMENT_MAX = maxOf(zFeedbackIn.shape.comment)
const ERROR_MAX = maxOf(zFeedbackIn.shape.error)

type Draft = { tags: ProblemTag[]; comment: string; good: boolean }

type Expanded = 'closed' | 'open' | 'comment'

type TurnFeedbackProps = {
  turn: TranscriptTurn
  onSubmit: (body: FeedbackIn) => Promise<void>
  /** 拿到入口按钮，放进它所在的那一行；展开条渲染在返回内容之后。 */
  children: (entry: ReactNode) => ReactNode
}

/**
 * 一轮回复的反馈入口与原位展开条。状态只留在当前页面；`triggerPromptId` 变了要回到初始状态，
 * 调用方以它作 key。
 */
export function TurnFeedback({ children, onSubmit, turn }: TurnFeedbackProps) {
  const failed = turn.error !== undefined
  const [expanded, setExpanded] = useState<Expanded>('closed')
  const [sent, setSent] = useState(false)
  const [pending, setPending] = useState(false)
  const [draft, setDraft] = useState<Draft>(() => ({
    comment: '',
    good: false,
    tags: failed ? ['error'] : [],
  }))
  const entryRef = useRef<HTMLButtonElement>(null)
  const open = expanded !== 'closed'

  const collapse = () => {
    setExpanded('closed')
    entryRef.current?.focus()
  }

  const send = async (tags: FeedbackIn['tags']): Promise<boolean> => {
    const comment = draft.comment.trim()
    setPending(true)
    try {
      await onSubmit({
        tags,
        turn: turn.ordinal,
        ...(comment === '' ? {} : { comment }),
        ...(turn.error === undefined ? {} : { error: turn.error.slice(0, ERROR_MAX) }),
      })
    } catch (error) {
      toast.error(errorMessageOf(error, '反馈提交失败，请重试'))
      return false
    } finally {
      setPending(false)
    }
    setSent(true)
    collapse()
    return true
  }

  const sendGood = async () => {
    if (!(await send(['good']))) return
    setDraft((current) => ({ ...current, good: true, tags: [] }))
    toast.success('已收到好评，感谢反馈', {
      action: { label: '补充一句', onClick: () => setExpanded('comment') },
    })
  }

  const sendDraft = async () => {
    const good = draft.tags.length === 0 && draft.good
    if (!(await send(good ? ['good'] : draft.tags))) return
    setDraft((current) => ({ ...current, good }))
    toast.success('反馈已提交，感谢协助改进')
  }

  return (
    <>
      {children(
        <FeedbackEntry
          onClose={collapse}
          onToggle={() => setExpanded(open ? 'closed' : 'open')}
          open={open}
          ref={entryRef}
          sent={sent}
        />,
      )}
      {open ? (
        <FeedbackTray
          draft={draft}
          failed={failed}
          focusComment={expanded === 'comment'}
          onClose={collapse}
          onDraft={(patch) => setDraft((current) => ({ ...current, ...patch }))}
          onGood={() => void sendGood()}
          onSubmit={() => void sendDraft()}
          pending={pending}
        />
      ) : null}
    </>
  )
}

type FeedbackEntryProps = {
  open: boolean
  sent: boolean
  onToggle: () => void
  onClose: () => void
  ref: Ref<HTMLButtonElement>
}

function FeedbackEntry({ onClose, onToggle, open, ref, sent }: FeedbackEntryProps) {
  const done = sent && !open
  return (
    <>
      <span aria-hidden className="h-3 w-px shrink-0 bg-chat-hairline" />
      <button
        aria-expanded={open}
        className={cn(
          'relative inline-flex h-(--control-height-xs) shrink-0 ui-state cursor-pointer items-center gap-1 rounded-sm px-1.5 text-label whitespace-nowrap ui-focus',
          TOUCH_HIT_40,
          open
            ? 'bg-state-active font-medium text-on-surface'
            : done
              ? 'font-medium text-chat-status-success'
              : 'text-chat-muted-text',
        )}
        onClick={onToggle}
        onKeyDown={(event) => {
          if (!open || event.key !== 'Escape') return
          event.preventDefault()
          onClose()
        }}
        ref={ref}
        type="button"
      >
        <Icon decorative name={done ? 'check' : 'flag'} size="xs" />
        {done ? '已反馈' : '反馈'}
      </button>
    </>
  )
}

type FeedbackTrayProps = {
  draft: Draft
  failed: boolean
  focusComment: boolean
  pending: boolean
  onDraft: (patch: Partial<Draft>) => void
  onGood: () => void
  onSubmit: () => void
  onClose: () => void
}

function FeedbackTray({
  draft,
  failed,
  focusComment,
  onClose,
  onDraft,
  onGood,
  onSubmit,
  pending,
}: FeedbackTrayProps) {
  const trayRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const canSubmit = !pending && (draft.tags.length > 0 || draft.comment.trim() !== '')

  const close = useEffectEvent(onClose)

  // 时间线只在贴底时自动滚动，展开条要自己滚进可见区
  useEffect(() => {
    trayRef.current?.scrollIntoView({ block: 'nearest' })
    if (focusComment) inputRef.current?.focus()
  }, [focusComment])

  useEffect(() => {
    const tray = trayRef.current
    if (tray === null) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return
      event.preventDefault()
      close()
    }
    tray.addEventListener('keydown', onKeyDown)
    return () => tray.removeEventListener('keydown', onKeyDown)
  }, [])

  return (
    <div
      aria-label="反馈"
      className="flex animate-in scroll-mb-8 flex-col gap-2.5 rounded-md border-[0.5px] border-panel-line-strong bg-surface px-3.5 py-3 shadow-[var(--shadow-1)] duration-(--dur-s) ease-(--ease-decel) fade-in motion-reduce:animate-none"
      ref={trayRef}
      role="group"
    >
      <div className="flex items-start gap-2">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
          {failed ? null : (
            <Button
              disabled={pending}
              leadingIcon="thumbs-up"
              onClick={onGood}
              size="compact"
              variant="outlined"
            >
              效果很好
            </Button>
          )}
          <ChipGroup
            aria-label="问题类型"
            className="contents"
            onValueChange={(value) =>
              onDraft({
                tags: PROBLEM_TAGS.flatMap(({ tag }) => (value.includes(tag) ? [tag] : [])),
              })
            }
            type="multiple"
            value={draft.tags}
            variant="option"
          >
            {PROBLEM_TAGS.map(({ label, tag }) => (
              <FilterChip key={tag} value={tag} variant="option">
                {label}
              </FilterChip>
            ))}
          </ChipGroup>
        </div>
        <IconButton
          className="mt-0.5 shrink-0"
          label="收起"
          name="close"
          onClick={onClose}
          size="xs"
        />
      </div>
      <div className="flex items-center gap-2">
        <Input
          aria-label="补充说明"
          className="min-w-0 flex-1"
          maxLength={COMMENT_MAX}
          onChange={(event) => onDraft({ comment: event.target.value })}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
            event.preventDefault()
            if (canSubmit) onSubmit()
          }}
          placeholder={
            failed ? '补充操作步骤（选填），已自动附带错误信息' : '补充说明（选填），按 Enter 提交'
          }
          ref={inputRef}
          size="compact"
          value={draft.comment}
        />
        <Button disabled={!canSubmit} onClick={onSubmit} size="compact" variant="inverted">
          一键提交
        </Button>
      </div>
      <p className="text-caption text-chat-muted-text">
        {failed
          ? '自动关联当前完整对话与错误信息'
          : '自动关联当前完整对话 · 点「效果很好」直接送出'}
      </p>
    </div>
  )
}
