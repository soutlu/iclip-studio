import { useState } from 'react'
import { Button } from '@/shared/ui/button'
import { InlineAlert } from '@/shared/ui/inline-alert'
import { useCardRuntime } from '../shared/card-runtime-context'
import { CardHeader, CardNotice, CardShell, CardSurface } from '../shared/card-frame'
import { draftSubmittedLine } from '../shared/model-context'
import { numbersIn } from '../shared/tool-args'
import { callCardTool } from '../shared/tool-calls'
import { type CardSource, useCard } from '../shared/use-card'
import { type DraftView, type DraftsView, draftsViewSchema, submittedSchema } from '../shared/views'
import { DraftItem, SubmittedRow } from './draft-item'

const SOURCE: CardSource<DraftsView> = {
  name: 'video-tasks-drafts',
  schema: draftsViewSchema,
  viewArgs: (structured, input) => {
    const numbers = numbersIn(structured) ?? numbersIn(input)
    return numbers === undefined ? {} : { numbers }
  },
  viewTool: 'app_get_video_task_drafts_view',
}

/** 需求草稿卡：核对、原位修改、删除草稿，勾选后一次提交。 */
export function DraftsCard() {
  const card = useCard(SOURCE)
  return (
    <CardShell card={card} title="待提交需求">
      {(view) => <DraftsBoard initial={view.drafts} />}
    </CardShell>
  )
}

const isDraft = (draft: DraftView) => draft.status === 'draft'

function DraftsBoard({ initial }: { initial: DraftView[] }) {
  const { app, recordResult } = useCardRuntime()
  const [drafts, setDrafts] = useState(initial)
  const [checked, setChecked] = useState(
    () => new Set(initial.filter(isDraft).map((draft) => draft.number)),
  )
  const [busy, setBusy] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [rejection, setRejection] = useState<string | null>(null)
  const [stale, setStale] = useState<string | null>(null)
  // 正在编辑的草稿，同一时间最多一张；整卡提交只传编号，有没保存的修改时不能提交
  const [editingNumber, setEditingNumber] = useState<number | null>(null)

  const open = drafts.filter(isDraft)
  const picked = open.filter((draft) => checked.has(draft.number)).map((draft) => draft.number)
  // 刷新后那一张已不是草稿（如被删、被提交）时不再算在编辑
  const editing = open.some((draft) => draft.number === editingNumber) ? editingNumber : null

  /** 重新取这几张，按编号替换，返回是否取到；取不到时在卡片上说明，免得照着旧内容再操作。 */
  const refresh = async (numbers: number[]) => {
    const loaded = await callCardTool(
      app,
      'app_get_video_task_drafts_view',
      { numbers },
      draftsViewSchema,
    )
    setStale(loaded.ok ? null : loaded.message)
    if (!loaded.ok) return false
    const fresh = new Map(loaded.data.drafts.map((draft) => [draft.number, draft]))
    setDrafts((current) => current.map((draft) => fresh.get(draft.number) ?? draft))
    return true
  }

  const setOne = (number: number, on: boolean) =>
    setChecked((current) => {
      const next = new Set(current)
      if (on) next.add(number)
      else next.delete(number)
      return next
    })

  const submit = async () => {
    setSubmitting(true)
    setBusy(true)
    setRejection(null)
    const result = await callCardTool(
      app,
      'submit_video_task_drafts',
      { numbers: picked },
      submittedSchema,
    )
    if (result.ok) {
      const done = new Map(result.data.tasks.map((task) => [task.number, task]))
      for (const task of done.values()) recordResult(task.number, draftSubmittedLine(task))
      // 先按提交结果把这几张改成只读行，刷新拿到完整视图后再替换
      setDrafts((current) =>
        current.map((draft) => {
          const task = done.get(draft.number)
          return task === undefined ? draft : { ...draft, ...task }
        }),
      )
      setChecked(new Set())
    } else {
      setRejection(result.message)
    }
    const refreshed = await refresh(result.ok ? picked : open.map((draft) => draft.number))
    // 提交已经成功时，刷新失败只是没取到完整视图，不能写成提交失败
    if (result.ok && !refreshed) setStale('已提交，暂时没有取到最新状态')
    setSubmitting(false)
    setBusy(false)
  }

  const allPicked = open.length > 0 && picked.length === open.length
  return (
    <CardSurface label="待提交需求">
      <CardHeader
        title={
          <>
            待提交需求
            <span className="text-label font-normal text-on-surface-muted tabular-nums">
              {open.length} 条
            </span>
          </>
        }
      >
        {open.length === 0 ? null : (
          <span className="flex items-center gap-3">
            <span className="text-label text-on-surface-muted tabular-nums">
              已选 {picked.length} 条
            </span>
            <Button
              disabled={busy}
              onClick={() =>
                setChecked(new Set(allPicked ? [] : open.map((draft) => draft.number)))
              }
              size="compact"
              variant="ghost"
            >
              {allPicked ? '取消全选' : '全选'}
            </Button>
          </span>
        )}
      </CardHeader>
      {stale === null ? null : <InlineAlert className="px-4 pt-3 @lg:px-5" message={stale} />}
      {drafts.length === 0 ? (
        <CardNotice>暂无草稿</CardNotice>
      ) : (
        <ul aria-label="草稿列表" className="flex flex-col">
          {drafts.map((draft) =>
            isDraft(draft) ? (
              <DraftItem
                busy={busy}
                checked={checked.has(draft.number)}
                draft={draft}
                editLocked={editing !== null && editing !== draft.number}
                editing={editing === draft.number}
                key={draft.number}
                onBusyChange={setBusy}
                onCheckedChange={(on) => setOne(draft.number, on)}
                onEditingChange={(on) => setEditingNumber(on ? draft.number : null)}
                onDeleted={() => {
                  setDrafts((current) => current.filter((each) => each.number !== draft.number))
                  setOne(draft.number, false)
                }}
                onRefresh={async () => {
                  await refresh([draft.number])
                }}
              />
            ) : (
              <SubmittedRow draft={draft} key={draft.number} />
            ),
          )}
        </ul>
      )}
      {open.length === 0 || (editing !== null && rejection === null) ? null : (
        <footer className="flex flex-col gap-3 px-4 py-3.5 @lg:px-5">
          {rejection === null ? null : (
            // 整批被拒的报错一张一行，留到用户关闭为止；编辑时也留着，照着它改
            <InlineAlert
              action={{ label: '关闭', onClick: () => setRejection(null) }}
              className="wrap-anywhere whitespace-pre-wrap"
              message={rejection}
            />
          )}
          {editing !== null ? null : (
            <div className="flex flex-wrap items-center justify-end gap-x-4 gap-y-2">
              <p className="min-w-0 flex-1 basis-56 text-caption text-on-surface-muted">
                核对商品和排期后提交，提交后自动生成标题并进入待认领。
              </p>
              <Button
                disabled={picked.length === 0 || (busy && !submitting)}
                loading={submitting}
                onClick={() => void submit()}
                size="md"
              >
                {picked.length === 0 ? '提交需求' : `提交 ${picked.length} 条需求`}
              </Button>
            </div>
          )}
        </footer>
      )}
    </CardSurface>
  )
}
