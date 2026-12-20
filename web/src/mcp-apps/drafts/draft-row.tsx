import { useState } from 'react'
import { z } from 'zod'
import { momentShortLabel } from '@/features/tasks/task-dates'
import { normalizeStyleNo } from '@/features/tasks/task-form'
import { taskTitlePreview } from '@/features/tasks/task-title'
import { Icon } from '@/shared/icons'
import { cn } from '@/shared/lib/utils'
import { Button } from '@/shared/ui/button'
import { InlineAlert } from '@/shared/ui/inline-alert'
import { Tag } from '@/shared/ui/tag'
import { useCardRuntime } from '../shared/card-runtime-context'
import { ConfirmStep } from '../shared/confirm-step'
import { draftDeletedLine } from '../shared/model-context'
import { ProductGroups } from '../shared/product-groups'
import { StageTag } from '../shared/stage-tag'
import { FactSection, ReferenceList, SpecGrid, TaskDescription } from '../shared/task-facts'
import { briefLine, countryLabel, deadlineLabel } from '../shared/task-format'
import { ExpandableRow, RowHead, StackCell, TitleCell } from '../shared/task-rows'
import { callCardTool } from '../shared/tool-calls'
import type { DraftView } from '../shared/views'
import { DraftEditor } from './draft-editor'

const deletedSchema = z.object({ deleted: z.literal(true), number: z.int() })

// 列头与各行共用的列：窄时是 草稿 | 期望交付 | 展开标记；中等宽度加上投放与创建时间；宽时再加交付内容
const COLUMNS =
  'grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-3 @2xl:gap-x-4 @2xl:grid-cols-[minmax(0,1fr)_6rem_4rem_4rem_1rem] @4xl:grid-cols-[minmax(0,1fr)_6rem_6rem_4rem_4rem_1rem]'

const WIDE_ONLY = 'hidden @4xl:flex'
const MID_UP = 'hidden @2xl:flex'

/** 草稿列表的列头；`lead` 为真时各行前面有勾选列。 */
export function DraftListHead({ lead }: { lead: boolean }) {
  return (
    <RowHead columns={COLUMNS} lead={lead}>
      <span>草稿</span>
      <span className={WIDE_ONLY}>交付内容</span>
      <span>投放</span>
      <span>创建时间</span>
      <span>期望交付</span>
    </RowHead>
  )
}

/**
 * 行上的名称：已提交的单用正式标题；草稿按正式命名规则实时预览（与网页端编辑弹窗同一规则，品牌取第一款的），
 * 第一款款号也没有时是编号。
 */
const nameOf = (draft: DraftView): string =>
  draft.status === 'draft'
    ? (taskTitlePreview({
        brandName: draft.products[0]?.brand ?? null,
        country: draft.country,
        number: draft.number,
        platform: draft.platform ?? '',
        styleNos: draft.products.map((product) => normalizeStyleNo(product.style_no)),
      }) ?? `#${draft.number}`)
    : (draft.title ?? `#${draft.number}`)

/** 封面：各款的第一张图。 */
const coversOf = (draft: DraftView): string[] => [
  ...new Set(draft.products.flatMap((product) => product.image_urls.slice(0, 1))),
]

type DraftRowProps = {
  draft: DraftView
  expanded: boolean
  onToggle: () => void
  /** 账号能写：行首有勾选列（已提交的单在这一列只是占位），草稿可以编辑、删除。 */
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
 * 草稿列表的一行：行首勾选框，封面、名称（与问题或状态标签）、交付内容、投放、创建时间与期望交付日；点开在行下原位
 * 显示商品、规格、需求描述、参考视频与「编辑」「删除」。编辑时整行原位换成表单，删除在原位二次确认。
 * 已提交的单按真实状态只读：没有勾选框、编辑与删除，行上是状态标签。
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
      // 表单留在卡片底上，输入框与网页端编辑弹窗同一层次
      <li
        aria-label={`草稿 #${number}`}
        className="flex flex-col gap-4 border-b border-hairline px-4 py-4 last:border-b-0 @lg:px-5"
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
  const name = nameOf(draft)
  // 「12/15 10:30」拆成日期与时刻两行
  const [createdDay = '', createdClock = ''] = momentShortLabel(draft.created_at).split(' ')
  return (
    <ExpandableRow
      cells={
        <>
          <TitleCell
            covers={coversOf(draft)}
            name={name}
            number={number}
            products={draft.products}
            tag={
              !isDraft ? (
                <span className="flex shrink-0">
                  <StageTag label={draft.stage_label} stage={draft.stage} />
                </span>
              ) : problem === null ? null : (
                // 窄时行上放不下那句话，只写「需调整」，全文在展开区
                <Tag className="shrink-0 @lg:max-w-[50%]" title={problem} variant="running">
                  <span className="@lg:hidden">需调整</span>
                  <span className="hidden truncate @lg:inline">{problem}</span>
                </Tag>
              )
            }
          />
          <StackCell className={WIDE_ONLY} main={draft.delivery_type} sub={briefLine(draft)} />
          <StackCell className={MID_UP} main={draft.platform} sub={countryLabel(draft.country)} />
          <StackCell className={cn(MID_UP, 'tabular-nums')} main={createdDay} sub={createdClock} />
          <Deadline date={draft.deadline} />
        </>
      }
      columns={COLUMNS}
      expanded={expanded}
      label={isDraft ? `草稿 #${number}` : `需求单 #${number}`}
      lead={
        !writable ? undefined : isDraft ? (
          <CheckBox
            checked={checked}
            disabled={busy}
            label={`选择 #${number}`}
            onChange={onCheckedChange}
          />
        ) : (
          <span className="grid size-5 place-items-center text-on-surface-muted">
            <Icon decorative name="file" size="sm" />
          </span>
        )
      }
      onToggle={onToggle}
    >
      <DraftDetail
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
    </ExpandableRow>
  )
}

/** 期望交付日：日期与星期上下两行（窄时靠右）；没选时照实写。 */
function Deadline({ date }: { date: string | null }) {
  if (date === null) {
    return <span className="text-label whitespace-nowrap text-on-surface-faint">未选交付日</span>
  }
  const [day, weekday] = deadlineLabel(date).split(' ')
  return (
    <span className="flex flex-col items-end gap-0.5 whitespace-nowrap tabular-nums @2xl:items-start">
      <span>{day}</span>
      <span className="text-label text-on-surface-muted">{weekday}</span>
    </span>
  )
}

type DraftDetailProps = {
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

/** 展开区：问题的全文、商品、规格（含创建时间）、需求描述、参考视频，最后是「编辑」「删除」与删除的确认。 */
function DraftDetail({
  busy,
  draft,
  editLocked,
  editable,
  onBusyChange,
  onDeleted,
  onEdit,
  onRefresh,
  problem,
}: DraftDetailProps) {
  const { app, recordResult } = useCardRuntime()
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
    <div className="flex min-w-0 flex-col gap-4 px-4 py-4 @lg:px-5">
      {problem === null ? null : (
        <p className="rounded-md bg-warning-container px-3 py-2 text-body-sm text-on-warning-container">
          {problem}
        </p>
      )}
      <ProductGroups products={draft.products} />
      <SpecGrid
        extra={[{ label: '创建时间', value: momentShortLabel(draft.created_at) }]}
        task={draft}
      />
      <FactSection title="需求描述">
        <TaskDescription text={draft.description} />
      </FactSection>
      <ReferenceList references={draft.references} />
      {failure === null ? null : <InlineAlert message={failure} />}
      {!editable ? null : confirmingDelete ? (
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
            leadingIcon="edit"
            onClick={() => {
              setFailure(null)
              onEdit()
            }}
            size="compact"
            variant="outlined"
          >
            编辑
          </Button>
          <Button
            disabled={busy || editLocked}
            leadingIcon="delete"
            onClick={() => {
              setFailure(null)
              setConfirmingDelete(true)
            }}
            size="compact"
            variant="outlined"
          >
            删除
          </Button>
        </div>
      )}
    </div>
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
