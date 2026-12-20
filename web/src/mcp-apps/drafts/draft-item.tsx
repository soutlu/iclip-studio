import { useState } from 'react'
import { z } from 'zod'
import { TaskStatusTag } from '@/features/tasks/components/task-status-tag'
import { Icon } from '@/shared/icons'
import { cn } from '@/shared/lib/utils'
import { Button, IconButton } from '@/shared/ui/button'
import { InlineAlert } from '@/shared/ui/inline-alert'
import { useCardRuntime } from '../shared/card-runtime-context'
import { ConfirmStep } from '../shared/confirm-step'
import { draftDeletedLine } from '../shared/model-context'
import { ProductGroups } from '../shared/product-groups'
import { FactSection, ReferenceList, SpecGrid, TaskDescription } from '../shared/task-facts'
import { deadlineLabel } from '../shared/task-format'
import { callCardTool } from '../shared/tool-calls'
import type { DraftView } from '../shared/views'
import { DraftEditor } from './draft-editor'

const deletedSchema = z.object({ deleted: z.literal(true), number: z.int() })

type DraftItemProps = {
  draft: DraftView
  checked: boolean
  onCheckedChange: (checked: boolean) => void
  /** 卡片上有写操作进行中。 */
  busy: boolean
  onBusyChange: (busy: boolean) => void
  /** 这一张正在编辑（由整卡管理，同一时间最多一张）。 */
  editing: boolean
  /** 另一张正在编辑：这一张不能编辑、删除，勾选不受影响。 */
  editLocked: boolean
  onEditingChange: (editing: boolean) => void
  /** 重新取这一张。 */
  onRefresh: () => Promise<void>
  onDeleted: () => void
}

/**
 * 一张草稿：勾选框、编号、期望交付日、编辑 / 删除，下面默认展开商品、规格、需求描述与参考视频；
 * 编辑时原位换成表单，删除在原位二次确认。
 */
export function DraftItem({
  busy,
  checked,
  draft,
  editLocked,
  editing,
  onBusyChange,
  onCheckedChange,
  onDeleted,
  onEditingChange,
  onRefresh,
}: DraftItemProps) {
  const { app, recordResult } = useCardRuntime()
  const [open, setOpen] = useState(true)
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  // 另一张开始编辑时收起已打开的删除确认
  if (editLocked && confirmingDelete) setConfirmingDelete(false)

  const remove = async () => {
    setDeleting(true)
    onBusyChange(true)
    setFailure(null)
    const result = await callCardTool(
      app,
      'delete_video_task_draft',
      { number: draft.number },
      deletedSchema,
    )
    if (result.ok) {
      recordResult(draft.number, draftDeletedLine(draft.number))
      onBusyChange(false)
      onDeleted()
      return
    }
    setFailure(result.message)
    setConfirmingDelete(false)
    await onRefresh()
    setDeleting(false)
    onBusyChange(false)
  }

  return (
    <li
      aria-label={`草稿 #${draft.number}`}
      className="border-b border-hairline px-4 py-4 @lg:px-5"
    >
      <div className="flex min-w-0 items-center gap-3">
        <CheckBox
          checked={checked}
          disabled={busy}
          label={`选择 #${draft.number}`}
          onChange={onCheckedChange}
        />
        <span className="text-title font-semibold tabular-nums">#{draft.number}</span>
        {editing ? <span className="text-label text-on-surface-muted">编辑中</span> : null}
        <span className="ml-auto flex shrink-0 items-baseline gap-1.5 tabular-nums">
          {draft.deadline === null ? (
            <span className="text-label text-on-surface-faint">未选交付日</span>
          ) : (
            <>
              <span className="font-semibold">{deadlineLabel(draft.deadline)}</span>
              <span className="text-label text-on-surface-muted">交付</span>
            </>
          )}
        </span>
        {editing ? null : (
          <IconButton
            aria-expanded={open}
            label={open ? `收起 #${draft.number}` : `展开 #${draft.number}`}
            name="expand"
            className={cn('ui-motion-s', open && 'rotate-180')}
            onClick={() => setOpen((current) => !current)}
            size="sm"
          />
        )}
      </div>
      <div className="flex min-w-0 flex-col gap-4 pt-3 pl-8">
        {editing ? (
          <DraftEditor
            blocked={busy}
            draft={draft}
            onBusyChange={onBusyChange}
            onCancel={() => onEditingChange(false)}
            onSaved={async (saved) => {
              await onRefresh()
              if (saved) onEditingChange(false)
            }}
          />
        ) : (
          <>
            {open ? <DraftFacts draft={draft} /> : null}
            {failure === null ? null : <InlineAlert message={failure} />}
            {confirmingDelete ? (
              <ConfirmStep
                confirmLabel="删除"
                danger
                message="删除后无法恢复这份草稿。"
                onCancel={() => setConfirmingDelete(false)}
                onConfirm={() => void remove()}
                pending={deleting}
              />
            ) : (
              <div className="flex justify-end gap-2">
                <Button
                  disabled={busy || editLocked}
                  onClick={() => {
                    setFailure(null)
                    onEditingChange(true)
                  }}
                  size="md"
                  variant="outlined"
                >
                  编辑
                </Button>
                <Button
                  disabled={busy || editLocked}
                  onClick={() => {
                    setFailure(null)
                    setConfirmingDelete(true)
                  }}
                  size="md"
                  variant="outlined"
                >
                  删除
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    </li>
  )
}

function DraftFacts({ draft }: { draft: DraftView }) {
  return (
    <>
      <ProductGroups products={draft.products} />
      <SpecGrid task={draft} />
      <FactSection title="需求描述">
        <TaskDescription text={draft.description} />
      </FactSection>
      <ReferenceList references={draft.references} />
    </>
  )
}

/** 已提交的单：只读一行，正式标题与状态。 */
export function SubmittedRow({ draft }: { draft: DraftView }) {
  return (
    <li
      aria-label={`需求单 #${draft.number}`}
      className="flex min-w-0 items-center gap-3 border-b border-hairline px-4 py-3 @lg:px-5"
    >
      <span className="grid size-5 shrink-0 place-items-center text-on-surface-variant">
        <Icon decorative name="check" size="sm" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate font-medium" title={draft.title ?? undefined}>
          {draft.title ?? `#${draft.number}`}
        </span>
        <span className="text-label text-on-surface-muted tabular-nums">#{draft.number}</span>
      </span>
      <TaskStatusTag label={draft.stage_label} stage={draft.stage} />
    </li>
  )
}

/** 草稿前的勾选框：圆形，选中时深色底白勾。 */
function CheckBox({
  checked,
  disabled,
  label,
  onChange,
}: {
  checked: boolean
  disabled: boolean
  label: string
  onChange: (checked: boolean) => void
}) {
  return (
    <button
      aria-checked={checked}
      aria-label={label}
      className={cn(
        'grid size-5 shrink-0 cursor-pointer place-items-center rounded-full border ui-focus disabled:cursor-default disabled:opacity-60',
        checked
          ? 'border-action-neutral bg-action-neutral text-on-action-neutral'
          : 'border-outline bg-transparent',
      )}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      role="checkbox"
      type="button"
    >
      {checked ? <Icon decorative name="check" size="xs" /> : null}
    </button>
  )
}
