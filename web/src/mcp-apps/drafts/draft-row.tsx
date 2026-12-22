import { useState } from 'react'
import { BAR_BUTTON, BAR_BUTTON_FILLED, BarConfirm } from '@/features/tasks/components/bar-confirm'
import { BAR_CONFIRMS } from '@/features/tasks/components/task-action-looks'
import { TaskStageMark } from '@/features/tasks/components/task-stage-mark'
import { useMediaRatios } from '@/features/tasks/media-ratios'
import { momentShortLabel } from '@/features/tasks/task-dates'
import { normalizeStyleNo } from '@/features/tasks/task-form'
import { taskRowNameOf } from '@/features/tasks/task-name'
import { Icon } from '@/shared/icons'
import { formatLocalDate } from '@/shared/lib/date-range'
import { Button } from '@/shared/ui/button'
import { InlineAlert } from '@/shared/ui/inline-alert'
import { CardRow, RowCheck, TaskLineCells } from '../shared/card-row'
import { type PanelTask, TaskPanel } from '../shared/task-panel'
import { usePanelViewer } from '../shared/use-panel-viewer'
import { useTakeBackCall } from '../shared/use-take-back'
import type { DraftView } from '../shared/views'
import { DraftEditor } from './draft-editor'
import { coverOf } from './draft-picked'

const eventOf = (draft: DraftView, kind: DraftView['events'][number]['kind']) =>
  draft.events.find((event) => event.kind === kind)

/** 核对入口里可能有已提交的单，它们的提交、认领从处理记录里取。 */
const panelTaskOf = (draft: DraftView): PanelTask => ({
  ...draft,
  claimed_at: eventOf(draft, 'claimed')?.at ?? null,
  deliveries: [],
  producer: eventOf(draft, 'claimed')?.user ?? null,
  started_at: null,
  submitted_at: eventOf(draft, 'submitted')?.at ?? null,
})

/** 创建时间：今天、昨天写到时刻，更早的只写日期。 */
const createdLinesOf = (iso: string): [string, string | null] => {
  const [day = '', clock = ''] = momentShortLabel(iso).split(' ')
  const created = formatLocalDate(new Date(iso))
  const now = new Date()
  if (created === formatLocalDate(now)) return ['今天', clock]
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
  return created === formatLocalDate(yesterday) ? ['昨天', clock] : [day, null]
}

type DraftRowProps = {
  draft: DraftView
  expanded: boolean
  onToggle: () => void
  /** 账号能写：草稿行首有勾选圆点，可以编辑、删除。 */
  writable: boolean
  checked: boolean
  onCheckedChange: (checked: boolean) => void
  /** 整批提交被拒时这一张的问题（后端的那句话）。 */
  problem: string | null
  /** 卡片上有写操作进行中。 */
  busy: boolean
  onBusyChange: (busy: boolean) => void
  /** 这一张正在编辑（由整卡管理，同一时间最多一张）。 */
  editing: boolean
  /** 另一张正在编辑：这一张不能编辑、删除，勾选不受影响。 */
  editLocked: boolean
  onEditingChange: (editing: boolean) => void
  /** 保存（成功或失败）之后；成功时由整卡收起表单、去掉问题标记。 */
  onSaved: (saved: boolean) => Promise<void>
  /** 重新取这一张。 */
  onRefresh: () => Promise<void>
  onDeleted: () => void
}

/**
 * 草稿列表的一行，点开在行下原位展开；编辑时整行原位换成表单。已提交的单按真实状态只读：没有勾选、编辑与删除，
 * 名称下面写状态。
 */
export function DraftRow({
  busy,
  checked,
  draft,
  editLocked,
  editing,
  expanded,
  onBusyChange,
  onCheckedChange,
  onDeleted,
  onEditingChange,
  onRefresh,
  onSaved,
  onToggle,
  problem,
  writable,
}: DraftRowProps) {
  const { number } = draft
  const isDraft = draft.status === 'draft'
  if (editing) {
    return (
      <li
        aria-label={`编辑 #${number}`}
        className="flex flex-col gap-4 px-4 py-4"
        data-task={number}
      >
        <p className="flex items-center gap-2 font-semibold tabular-nums">
          <span aria-hidden className="size-1.5 rounded-full bg-current" />
          编辑中 · #{number}
        </p>
        <DraftEditor
          blocked={busy}
          draft={draft}
          onBusyChange={onBusyChange}
          onCancel={() => onEditingChange(false)}
          onSaved={onSaved}
        />
      </li>
    )
  }
  const [first] = draft.products
  const [createdDay, createdClock] = createdLinesOf(draft.created_at)
  return (
    <CardRow
      cells={
        <TaskLineCells
          moment={
            <>
              <span className="text-body">{createdDay}</span>
              {createdClock === null ? null : (
                <span className="text-label text-on-surface-muted tabular-nums">
                  {createdClock}
                </span>
              )}
            </>
          }
          note={
            !isDraft ? (
              <TaskStageMark stage={draft.stage} />
            ) : problem === null ? null : (
              <span className="flex items-center gap-1 text-label text-warning" title={problem}>
                <Icon className="shrink-0" decorative name="warning" size="xs" />
                <span className="truncate">{problem}</span>
              </span>
            )
          }
          task={{
            ...draft,
            brand: first?.brand ?? null,
            cover_url: coverOf(draft),
            style_no: normalizeStyleNo(first?.style_no ?? ''),
          }}
        />
      }
      expanded={expanded}
      label={`${taskRowNameOf(draft)} ${draft.stage_label}`}
      lead={
        writable && isDraft ? (
          <RowCheck checked={checked} disabled={busy} number={number} onChange={onCheckedChange} />
        ) : null
      }
      number={number}
      onToggle={onToggle}
      panel={
        <DraftPanel
          busy={busy}
          draft={draft}
          editLocked={editLocked}
          editable={writable && isDraft}
          onBusyChange={onBusyChange}
          onDeleted={onDeleted}
          onEdit={() => onEditingChange(true)}
          onRefresh={onRefresh}
          problem={problem}
        />
      }
      picked={checked}
    />
  )
}

type DraftPanelProps = {
  draft: DraftView
  problem: string | null
  /** 能编辑、删除这一张。 */
  editable: boolean
  busy: boolean
  editLocked: boolean
  onBusyChange: (busy: boolean) => void
  onEdit: () => void
  onRefresh: () => Promise<void>
  onDeleted: () => void
}

/** 草稿展开的面板：底部是「删除」与「编辑」，删除在底部栏里原地确认。 */
function DraftPanel({
  busy,
  draft,
  editLocked,
  editable,
  onBusyChange,
  onDeleted,
  onEdit,
  onRefresh,
  problem,
}: DraftPanelProps) {
  const callTakeBack = useTakeBackCall()
  const ratios = useMediaRatios()
  const viewer = usePanelViewer()
  const [confirming, setConfirming] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  // 另一张开始编辑时收起已打开的删除确认
  if (editLocked && confirming) setConfirming(false)

  const remove = async () => {
    setDeleting(true)
    onBusyChange(true)
    setFailure(null)
    const result = await callTakeBack('delete', [draft.number])
    if (result.ok) {
      onBusyChange(false)
      onDeleted()
      return
    }
    setFailure(result.message)
    setConfirming(false)
    await onRefresh()
    setDeleting(false)
    onBusyChange(false)
  }

  const disabled = busy || editLocked
  return (
    <TaskPanel
      actions={
        editable ? (
          <>
            <Button
              className={BAR_BUTTON}
              disabled={disabled}
              leadingIcon="delete"
              onClick={() => {
                setFailure(null)
                setConfirming(true)
              }}
              size="md"
              variant="ghost"
            >
              删除
            </Button>
            <Button
              className={BAR_BUTTON_FILLED}
              disabled={disabled}
              leadingIcon="edit"
              onClick={onEdit}
              size="md"
              variant="inverted"
            >
              编辑
            </Button>
          </>
        ) : null
      }
      confirm={
        confirming ? (
          <BarConfirm
            {...BAR_CONFIRMS.deleteDraft}
            onCancel={() => setConfirming(false)}
            onConfirm={() => void remove()}
            pending={deleting}
          />
        ) : null
      }
      delivery={null}
      ratios={ratios}
      task={panelTaskOf(draft)}
      viewer={viewer}
    >
      {problem === null ? null : (
        <p className="rounded-md bg-warning-container px-3 py-2 text-body-sm text-on-warning-container">
          {problem}
        </p>
      )}
      {failure === null ? null : <InlineAlert message={failure} />}
    </TaskPanel>
  )
}
