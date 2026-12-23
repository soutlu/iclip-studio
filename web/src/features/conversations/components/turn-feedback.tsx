import type { Turn } from '@soutlu/cue-sdk'
import { useEffect, useEffectEvent, useRef, useState, type ReactNode, type Ref } from 'react'
import { errorMessageOf } from '@/shared/api/client'
import { maxOf } from '@/shared/api/contract-limits'
import { zFeedbackIn } from '@/shared/api/generated/zod.gen'
import { MEDIA_IMAGE_ACCEPT } from '@/shared/api/media-upload'
import { Icon } from '@/shared/icons'
import { isEditableTarget } from '@/shared/lib/editable-target'
import { cn } from '@/shared/lib/utils'
import { Button, IconButton } from '@/shared/ui/button'
import { ChipGroup, FilterChip } from '@/shared/ui/chip'
import { Input } from '@/shared/ui/field'
import { toast } from '@/shared/ui/toast'
import type { FeedbackIn } from '../feedback.api'
import { FeedbackImageList } from './feedback-image-list'
import { TOUCH_HIT_40 } from './touch-hit'
import { type FeedbackImages, useFeedbackImages } from './use-feedback-images'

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

type TurnFeedbackProps = {
  turn: Turn
  onSubmit: (body: FeedbackIn) => Promise<void>
  /** 拿到入口按钮，放进它所在的那一行；展开条渲染在返回内容之后。 */
  children: (entry: ReactNode) => ReactNode
}

/**
 * 一轮回复的反馈入口与原位展开条。状态只留在当前页面；换成另一条消息的回复时要回到初始状态，
 * 调用方以消息编号作 key。
 */
export function TurnFeedback({ children, onSubmit, turn }: TurnFeedbackProps) {
  const failed = turn.error !== undefined
  const [open, setOpen] = useState(false)
  const [sent, setSent] = useState(false)
  const [pending, setPending] = useState(false)
  const [draft, setDraft] = useState<Draft>(() => ({
    comment: '',
    good: false,
    tags: failed ? ['error'] : [],
  }))
  const images = useFeedbackImages()
  const entryRef = useRef<HTMLButtonElement>(null)

  const collapse = () => {
    setOpen(false)
    entryRef.current?.focus()
  }

  const send = async (tags: FeedbackIn['tags']): Promise<boolean> => {
    const comment = draft.comment.trim()
    const imageUploadIds = images.images.flatMap(({ uploadId }) => uploadId ?? [])
    setPending(true)
    try {
      await onSubmit({
        tags,
        turn: turn.ordinal,
        ...(comment === '' ? {} : { comment }),
        ...(imageUploadIds.length === 0 ? {} : { imageUploadIds }),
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
      action: { label: '补充一句', onClick: () => setOpen(true) },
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
          onToggle={() => setOpen(!open)}
          open={open}
          ref={entryRef}
          sent={sent}
        />,
      )}
      {open ? (
        <FeedbackTray
          draft={draft}
          failed={failed}
          images={images}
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
  images: FeedbackImages
  pending: boolean
  onDraft: (patch: Partial<Draft>) => void
  onGood: () => void
  onSubmit: () => void
  onClose: () => void
}

function FeedbackTray({
  draft,
  failed,
  images,
  onClose,
  onDraft,
  onGood,
  onSubmit,
  pending,
}: FeedbackTrayProps) {
  const trayRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const busy = pending || images.uploading
  const canSubmit =
    !busy && (draft.tags.length > 0 || draft.comment.trim() !== '' || images.images.length > 0)

  const close = useEffectEvent(onClose)

  // 时间线只在贴底时自动滚动，展开条要自己滚进可见区；图片与报错会把它撑高，要再滚一次
  useEffect(() => {
    trayRef.current?.scrollIntoView({ block: 'nearest' })
  }, [images.images.length, images.error])

  useEffect(() => {
    inputRef.current?.focus({ preventScroll: true })
  }, [])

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

  const paste = useEffectEvent((event: ClipboardEvent) => {
    const files = [...(event.clipboardData?.files ?? [])]
    if (files.length === 0) return
    const inTray = event.target instanceof Node && trayRef.current?.contains(event.target) === true
    if (!inTray && isEditableTarget(event.target)) return
    event.preventDefault()
    images.add(files)
    inputRef.current?.focus({ preventScroll: true })
  })

  // 点过标签或页面空白处后焦点不在输入框里，这时粘贴也要收下
  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => paste(event)
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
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
              disabled={busy}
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
      <div className="rounded-md border-[0.5px] border-chat-hairline bg-top-layer transition-[border-color] ui-motion-m focus-within:border-border-hover">
        {images.images.length === 0 ? null : (
          <div className="px-2.5 pt-2.5 pb-1">
            <FeedbackImageList images={images.images} onRemove={images.remove} />
          </div>
        )}
        <div className="flex items-center gap-2 p-1 pl-0">
          <Input
            aria-label="补充说明"
            bare
            maxLength={COMMENT_MAX}
            onChange={(event) => onDraft({ comment: event.target.value })}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
              event.preventDefault()
              if (canSubmit) onSubmit()
            }}
            placeholder={
              failed
                ? '补充操作步骤（选填），已自动附带错误信息'
                : '补充说明（选填），按 Enter 提交'
            }
            ref={inputRef}
            size="compact"
            value={draft.comment}
          />
          {/* 触屏上不方便粘贴图片，保留选文件的按钮 */}
          <IconButton
            className="hidden shrink-0 touch:inline-grid"
            disabled={images.full}
            label="添加图片"
            name="image"
            onClick={() => fileRef.current?.click()}
            size="sm"
          />
          <input
            accept={MEDIA_IMAGE_ACCEPT}
            aria-label="上传图片"
            className="hidden"
            multiple
            onChange={(event) => {
              const files = [...(event.target.files ?? [])]
              event.target.value = ''
              images.add(files)
            }}
            ref={fileRef}
            type="file"
          />
          <Button
            className="shrink-0"
            disabled={!canSubmit}
            onClick={onSubmit}
            size="compact"
            variant="inverted"
          >
            一键提交
          </Button>
        </div>
      </div>
      {images.error === null ? null : (
        <p className="text-caption break-all text-error" role="alert">
          {images.error}
        </p>
      )}
    </div>
  )
}
