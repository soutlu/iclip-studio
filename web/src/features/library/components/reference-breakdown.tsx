import { useId, type Ref, type RefObject } from 'react'
import { copyText } from '@/shared/lib/clipboard'
import { formatRelativeTime } from '@/shared/lib/relative-time'
import { cn } from '@/shared/lib/utils'
import { Button } from '@/shared/ui/button'
import { Textarea } from '@/shared/ui/field'
import { Markdown } from '@/shared/ui/markdown'
import { toast } from '@/shared/ui/toast'
import { breakdownFailureReasonOf } from '../reference-labels'
import {
  isBreakdownBusy,
  type Breakdown,
  type ReferenceDetail,
  type ReferenceItem,
} from '../references.api'
import { InlineConfirm } from './inline-confirm'
import type { InlineConfirmControl } from './inline-confirm-scope'
import { CardAction, CardHead, CardStatus } from './library-card-head'
import { ShotList, type ShotEntry } from './library-shot-list'
import { AiMark } from './library-tag-section'

type ReferenceBreakdownProps = {
  reference: ReferenceItem
  detail: ReferenceDetail | undefined
  editing: boolean
  draft: string
  onDraftChange: (draft: string) => void
  saving: boolean
  editorRef: Ref<HTMLTextAreaElement>
  editTriggerRef: Ref<HTMLButtonElement>
  onEdit: () => void
  /** 「重新拆解」的就地确认，由详情持有，好让标签卡跟着点亮 AI 维度。 */
  confirm: InlineConfirmControl
  /** 「重新拆解」「重试」的触发按钮，取消确认后焦点回到它。 */
  rerunTriggerRef: Ref<HTMLButtonElement>
  onRerunHover: (hovering: boolean) => void
  /** 正文点亮：「重新拆解」悬停或确认展开中。 */
  highlighted: boolean
  /** AI 维度的名字，给确认句的读屏文字用。 */
  aiNames: string
  /** 失败后的「重试」有没有可覆盖的内容（旧拆解或 AI 标签）；没有就直接执行。 */
  retryOverwrites: boolean
  rerunPending: boolean
  /** 提交重新拆解；自己处理失败提示，不抛错。 */
  onRerun: () => Promise<unknown>
  playerRef: RefObject<HTMLVideoElement | null>
  /** 从这一秒开始放。 */
  onSeek: (seconds: number) => void
}

/** 参考视频详情的「拆解」：标题行放状态与操作，下面是逐镜的列表和其余各节。 */
export function ReferenceBreakdown({
  reference,
  detail,
  editing,
  draft,
  onDraftChange,
  saving,
  editorRef,
  editTriggerRef,
  onEdit,
  confirm,
  rerunTriggerRef,
  onRerunHover,
  highlighted,
  aiNames,
  retryOverwrites,
  rerunPending,
  onRerun,
  playerRef,
  onSeek,
}: ReferenceBreakdownProps) {
  const titleId = useId()
  const document = detail?.document ?? null
  const { breakdownStatus, errorCode, canEdit } = reference
  const busy = isBreakdownBusy(breakdownStatus)
  const failed = breakdownStatus === 'failed'
  const hasDocument = document !== null
  const canChange = canEdit && detail !== undefined && !busy

  const copy = async () => {
    if (document === null) return
    try {
      await copyText(document)
      toast.success('已复制拆解')
    } catch {
      toast.error('复制失败，请重试')
    }
  }
  const copyAction = hasDocument ? (
    <CardAction icon="copy" onClick={() => void copy()}>
      复制
    </CardAction>
  ) : null
  const editAction =
    hasDocument && canChange ? (
      <CardAction icon="edit" onClick={onEdit} ref={editTriggerRef}>
        编辑
      </CardAction>
    ) : null
  // 按钮换成确认后 pointerleave 不一定触发，点开确认时先熄掉悬停。
  const ask = () => {
    onRerunHover(false)
    confirm.ask()
  }

  let aside = null
  if (editing) {
    // 编辑中卡片头右侧留空，名字旁边写「编辑中」。
  } else if (confirm.open)
    aside = (
      <InlineConfirm
        action="重新拆解"
        label={`重写拆解和${aiNames === '' ? ' AI 打' : aiNames}的标签，含手动修改`}
        message={
          <>
            重写拆解和带 <AiMark /> 的标签，含手动修改
          </>
        }
        onCancel={confirm.cancel}
        onConfirm={() => confirm.settle(onRerun)}
        pending={rerunPending}
        size="compact"
      />
    )
  else if (busy)
    aside = (
      <>
        <CardStatus tone="busy">
          {hasDocument ? '重新拆解中' : breakdownStatus === 'pending' ? '排队中' : '拆解中'}
        </CardStatus>
        {copyAction}
      </>
    )
  else if (failed)
    aside = (
      <>
        <CardStatus reason={breakdownFailureReasonOf(errorCode)} tone="failed">
          {hasDocument ? '重新拆解失败' : '拆解失败'}
        </CardStatus>
        {copyAction}
        {editAction}
        {canChange && errorCode !== 'video_unreadable' ? (
          <Button
            loading={rerunPending}
            onClick={retryOverwrites ? ask : () => void onRerun()}
            ref={rerunTriggerRef}
            size="compact"
            variant="inverted"
          >
            重试
          </Button>
        ) : null}
      </>
    )
  else
    aside = (
      <>
        {copyAction}
        {editAction}
        {canChange ? (
          <CardAction
            icon="refresh"
            onClick={ask}
            onPointerEnter={() => onRerunHover(true)}
            onPointerLeave={() => onRerunHover(false)}
            ref={rerunTriggerRef}
          >
            重新拆解
          </CardAction>
        ) : null}
      </>
    )

  const meta = editing
    ? '编辑中'
    : !busy && !failed && hasDocument && detail !== undefined
      ? `${formatRelativeTime(detail.updatedAt)}更新`
      : null

  return (
    <section aria-labelledby={titleId} className={cn(editing && 'flex flex-col')}>
      <CardHead className="mb-2" meta={meta} title="拆解" titleId={titleId}>
        {aside}
      </CardHead>
      <div className={cn(editing && 'flex flex-1 flex-col')}>
        {editing ? (
          <Textarea
            aria-labelledby={titleId}
            className="min-h-[40vh] flex-1 resize-none font-mono text-body-sm leading-relaxed whitespace-pre-wrap"
            disabled={saving}
            onChange={(event) => onDraftChange(event.target.value)}
            ref={editorRef}
            value={draft}
          />
        ) : hasDocument ? (
          <div
            className={cn(
              '-mx-2 rounded-sm px-2 py-1 transition-[background-color,opacity]',
              highlighted && 'bg-state-active',
              busy && 'opacity-50',
            )}
          >
            {detail?.breakdown === null || detail?.breakdown === undefined ? (
              <Markdown className={PROSE_CLASS} text={document} />
            ) : (
              <BreakdownContent
                breakdown={detail.breakdown}
                onSeek={onSeek}
                playerRef={playerRef}
                videoUrl={reference.videoUrl}
              />
            )}
          </div>
        ) : detail === undefined ? (
          <DocumentSkeleton />
        ) : busy ? (
          <>
            <p className="mb-4 text-body-sm text-on-surface-faint">
              通常需要几分钟，关闭详情不影响拆解
            </p>
            <DocumentSkeleton />
          </>
        ) : failed && errorCode === 'video_unreadable' ? (
          <div className="grid gap-1">
            <p className="text-body font-medium text-on-surface">这条视频读不出来</p>
            <p className="text-body-sm text-on-surface-faint">请换一个文件重新上传</p>
          </div>
        ) : (
          <p className="text-body-sm text-on-surface-faint">暂无拆解</p>
        )}
      </div>
    </section>
  )
}

const PROSE_CLASS = 'reference-breakdown text-body-sm break-words'

const entriesOf = ({ shots }: Breakdown): ShotEntry[] =>
  shots.map((shot, order) => ({
    end: shot.end,
    frameAt: shot.frameAt,
    heading: shot.scene === shots[order - 1]?.scene ? null : shot.scene,
    notes: shot.notes,
    start: shot.start,
    text: shot.picture,
  }))

function BreakdownContent({
  breakdown,
  videoUrl,
  playerRef,
  onSeek,
}: {
  breakdown: Breakdown
  videoUrl: string
  playerRef: RefObject<HTMLVideoElement | null>
  onSeek: (seconds: number) => void
}) {
  return (
    <>
      <ShotList
        onSeek={onSeek}
        playerRef={playerRef}
        shots={entriesOf(breakdown)}
        videoUrl={videoUrl}
      />
      {breakdown.sections.map(({ title, text }) => (
        <section aria-label={title} className="mt-6" key={title}>
          <h4 className="mb-2 text-label font-semibold text-on-surface">{title}</h4>
          <Markdown className={PROSE_CLASS} text={text} />
        </section>
      ))}
    </>
  )
}

const SKELETON_LINES = [
  { id: 'h1', width: '40%' },
  { id: 'p1', width: '92%' },
  { id: 'p2', width: '86%' },
  { id: 'p3', width: '70%' },
  { id: 'gap', width: null },
  { id: 'h2', width: '35%' },
  { id: 'p4', width: '95%' },
  { id: 'p5', width: '88%' },
  { id: 'p6', width: '60%' },
] as const

function DocumentSkeleton() {
  return (
    <div aria-hidden className="grid gap-3 pt-1 motion-safe:animate-pulse">
      {SKELETON_LINES.map(({ id, width }) => (
        <span
          className={width === null ? 'h-1.5' : 'h-2.5 rounded-full bg-surface-container'}
          key={id}
          style={width === null ? undefined : { width }}
        />
      ))}
    </div>
  )
}
