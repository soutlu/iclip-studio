import { useRef, useState } from 'react'
import type { z } from 'zod'
import { collapseRows } from '@/features/tasks/components/task-row-motion'
import type { PickedTask } from '@/features/tasks/task-selection-text'
import { Button } from '@/shared/ui/button'
import { Tag } from '@/shared/ui/tag'
import { DoneBar } from '../shared/action-bar'
import { useCardRuntime } from '../shared/card-runtime-context'
import { CardHeader, CardNotice, CardSurface } from '../shared/card-frame'
import { CardTable } from '../shared/card-row'
import { draftSubmittedLine } from '../shared/model-context'
import { Pager } from '../shared/pager'
import { type BatchProblem, callCardTool } from '../shared/tool-calls'
import { useDoneNote } from '../shared/use-done-note'
import { type ShownPage, usePagedView } from '../shared/use-paged-view'
import { useRowMotion } from '../shared/use-row-motion'
import { useBatchTakeBack } from '../shared/use-take-back'
import { type DraftView, type DraftsView, draftsViewSchema, submittedSchema } from '../shared/views'
import { pickedOf } from './draft-picked'
import { DraftRow } from './draft-row'
import { DraftsFooter } from './drafts-footer'
import { Notices, type Outcome, ProblemsBar } from './drafts-notices'
import { ENTRY_TITLES, type Entry } from './entry'

/** 卡片上这一批的编号（新建、核对入口按编号读），列表入口为 null（按游标读）。 */
type Batch = readonly number[] | null

type SubmittedTask = z.infer<typeof submittedSchema>['tasks'][number]

// 同提交与删除工具一次最多的张数
const MAX_PICKED = 20

/**
 * 按编号读出的一组草稿，代替列表显示：已选的这些（「查看已选」）或刚提交的这一批（「查看本批」，提交结果不明时
 * 也用它照实显示）。`expanded` 是其中展开的一张。
 */
type Subview = { kind: 'selected' | 'batch'; drafts: DraftView[]; expanded: number | null }

const isDraft = (draft: DraftView) => draft.status === 'draft'

const withoutKey = <V,>(map: ReadonlyMap<number, V>, drop: (number: number) => boolean) =>
  new Map([...map].filter(([number]) => !drop(number)))

/**
 * 需求草稿卡的本体。整卡这一层管：正在看的一页（列表入口翻页，新建与核对入口是按编号读的这一批）、跨页的勾选（按
 * 编号，最多 20 张）、整批被拒时逐张的问题标记（按编号）、正在编辑的那一张、展开的行与按编号的子视图。
 *
 * 提交与删除只传勾选的编号，有草稿在编辑时翻页、查看已选、全选、删除与提交都不可用；写操作进行中其他写操作都停。
 */
export function DraftsBoard({
  entry,
  initial,
}: {
  entry: Entry
  initial: ShownPage<Batch, DraftsView>
}) {
  const { app, recordResult } = useCardRuntime()
  const readNumbers = (numbers: readonly number[]) =>
    callCardTool(app, 'app_get_video_task_drafts_view', { numbers }, draftsViewSchema)
  const { load, loading, page, patch, reload } = usePagedView<Batch, DraftsView>({
    fetchPage: (batch, cursor) =>
      batch === null
        ? callCardTool(
            app,
            'app_get_video_task_drafts_view',
            cursor === null ? {} : { cursor },
            draftsViewSchema,
          )
        : readNumbers(batch),
    initial,
    sizeOf: (view) => view.drafts.length,
  })
  const view = page.view
  const canWrite = view.can_write
  const [checked, setChecked] = useState<readonly PickedTask[]>(() =>
    entry === 'create' && initial.view.can_write
      ? initial.view.drafts.filter(isDraft).map(pickedOf)
      : [],
  )
  const [problems, setProblems] = useState<ReadonlyMap<number, string>>(() => new Map())
  const [problemsOpen, setProblemsOpen] = useState(false)
  const [editingNumber, setEditingNumber] = useState<number | null>(null)
  // 正在看的列表里展开的行：新建入口一开始全部展开，各自可收起；列表与核对入口同一时间只展开一张
  const [expanded, setExpanded] = useState<ReadonlySet<number>>(
    () => new Set(entry === 'create' ? initial.view.drafts.map((draft) => draft.number) : []),
  )
  const [subview, setSubview] = useState<Subview | null>(null)
  const [opening, setOpening] = useState<Subview['kind'] | null>(null)
  const [busy, setBusy] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  // 勾选超过上限时的提示，下一次勾选或提交时去掉
  const [hint, setHint] = useState<string | null>(null)

  const done = useDoneNote()
  const listRef = useRef<HTMLUListElement>(null)

  const shown = subview?.drafts ?? view.drafts
  const openHere = shown.filter(isDraft)
  const isChecked = (number: number) => checked.some((each) => each.number === number)
  const uncheck = (drop: (number: number) => boolean) =>
    setChecked((current) => current.filter((each) => !drop(each.number)))
  // 刷新后那一张已不在眼前、或已不是草稿（如被提交）时不再算在编辑
  const editing = shown.some((draft) => draft.number === editingNumber && isDraft(draft))
    ? editingNumber
    : null
  const locked = busy || editing !== null
  const paged = subview === null && (view.offset > 0 || view.next_cursor !== null)
  const captureRows = useRowMotion(
    listRef,
    [...(subview === null ? expanded : [subview.expanded])].join(),
  )

  /** 按编号补上刚取到的几张：正在看的一页与子视图里有这几张的都换掉。 */
  const merge = (fresh: readonly DraftView[]) => {
    const byNumber = new Map(fresh.map((draft) => [draft.number, draft]))
    const swap = (drafts: DraftView[]) => drafts.map((draft) => byNumber.get(draft.number) ?? draft)
    patch((current) => ({
      ...current,
      view: { ...current.view, drafts: swap(current.view.drafts) },
    }))
    setSubview((current) => current && { ...current, drafts: swap(current.drafts) })
  }

  /** 重新取这几张，返回是否取到；取不到时在卡片上说明，免得照着旧内容再操作。 */
  const refresh = async (numbers: readonly number[]) => {
    const loaded = await readNumbers(numbers)
    setFailure(loaded.ok ? null : loaded.message)
    if (loaded.ok) merge(loaded.data.drafts)
    return loaded.ok
  }

  /** 按当前页（或按编号读的这一批）重新读取，空页退回上一页；已不在页上的展开行收起。 */
  const reread = async () => {
    const loaded = await reload()
    if (loaded.kind === 'done') {
      const here = new Set(loaded.page.view.drafts.map((draft) => draft.number))
      setExpanded((current) => new Set([...current].filter((number) => here.has(number))))
    }
    return loaded
  }

  /** 翻页：成功后收起展开的行，失败时显示那句话；上一次提交成功或不明的说明不再留着。 */
  const go = async (cursor: string | null) => {
    setFailure(null)
    setOutcome((current) => (current?.kind === 'refused' ? current : null))
    const loaded = await load(null, cursor)
    if (loaded.kind === 'done') setExpanded(new Set())
    if (loaded.kind === 'failed') setFailure(loaded.message)
  }

  const isExpanded = (number: number) =>
    subview === null ? expanded.has(number) : subview.expanded === number

  /** 展开或收起一张；新建入口的列表各张各自展开，其余同一时间只展开一张。 */
  const toggle = (number: number) => {
    captureRows()
    if (subview !== null) {
      setSubview({ ...subview, expanded: subview.expanded === number ? null : number })
    } else if (expanded.has(number)) {
      setExpanded(new Set([...expanded].filter((each) => each !== number)))
    } else {
      setExpanded(entry === 'create' ? new Set([...expanded, number]) : new Set([number]))
    }
  }

  /** 展开这一张（问题标记出现后）；列表与核对入口同时收起别的。 */
  const reveal = (number: number, inSubview: boolean) => {
    if (inSubview) setSubview((current) => current && { ...current, expanded: number })
    else
      setExpanded((current) =>
        entry === 'create' ? new Set([...current, number]) : new Set([number]),
      )
  }

  const pick = (draft: DraftView, on: boolean) => {
    setHint(null)
    if (!on) uncheck((number) => number === draft.number)
    else if (checked.length >= MAX_PICKED) setHint(`一次最多选择 ${MAX_PICKED} 张，已选满`)
    else if (!isChecked(draft.number)) setChecked([...checked, pickedOf(draft)])
  }

  const missing = openHere.filter((draft) => !isChecked(draft.number))
  const pickAll = () => {
    setHint(null)
    // 全选会超过上限时一张都不加，不做部分勾选
    if (checked.length + missing.length > MAX_PICKED) {
      setHint(`全选本页会超过 ${MAX_PICKED} 张，本页没有勾选`)
      return
    }
    setChecked([...checked, ...missing.map(pickedOf)])
  }

  /** 按编号读出一组草稿代替列表显示；看已选的这些时展开第一张有问题标记的。 */
  const openSubview = async (kind: Subview['kind'], numbers: readonly number[]) => {
    setOpening(kind)
    setFailure(null)
    const loaded = await readNumbers(numbers)
    setOpening(null)
    if (!loaded.ok) {
      setFailure(loaded.message)
      return
    }
    const drafts = loaded.data.drafts
    const marked =
      kind === 'selected' ? drafts.find((draft) => problems.has(draft.number)) : undefined
    setSubview({ drafts, expanded: marked?.number ?? null, kind })
  }

  const deleted = async (numbers: readonly number[]) => {
    const gone = (number: number) => numbers.includes(number)
    await collapseRows(listRef.current, numbers.map(String))
    uncheck(gone)
    setProblems((current) => withoutKey(current, gone))
    const kept = (drafts: DraftView[]) => drafts.filter((draft) => !gone(draft.number))
    setSubview((current) => current && { ...current, drafts: kept(current.drafts) })
    // 先在本地去掉这几张；按编号读的这一批之后的重新读取也不再带上已删掉的编号
    patch((current) => ({
      ...current,
      query: current.query?.filter((each) => !gone(each)) ?? null,
      view: { ...current.view, drafts: kept(current.view.drafts) },
    }))
    done.show(`已删除 ${numbers.length} 张草稿`)
    // 列表入口再按当前页重新读取，补上后面的草稿；读取失败时删掉的那几张也已不在
    if (entry === 'list') {
      const loaded = await reread()
      if (loaded.kind === 'failed') setFailure(loaded.message)
    }
  }

  const succeeded = async (numbers: readonly number[], tasks: readonly SubmittedTask[]) => {
    for (const task of tasks) recordResult(task.number, draftSubmittedLine(task))
    setChecked([])
    setProblems(new Map())
    if (entry === 'list') {
      // 已提交的不再是草稿，按当前页重新读取后离开列表
      setSubview(null)
      setOutcome({ kind: 'submitted', numbers, stale: false })
      const loaded = await reread()
      if (loaded.kind === 'failed') setOutcome({ kind: 'submitted', numbers, stale: true })
      return
    }
    // 这一批留在卡片上：先按提交结果把这几张改成只读行，再按编号取完整视图
    const submitted = new Map(tasks.map((task) => [task.number, task]))
    patch((current) => ({
      ...current,
      view: {
        ...current.view,
        drafts: current.view.drafts.map((draft) => {
          const task = submitted.get(draft.number)
          return task === undefined ? draft : { ...draft, ...task }
        }),
      },
    }))
    // 提交已经成功时，刷新失败只是没取到完整视图，不能写成提交失败；之后可重新读取
    const loaded = await readNumbers(numbers)
    if (loaded.ok) merge(loaded.data.drafts)
    setOutcome({ kind: 'submitted', numbers, stale: !loaded.ok })
  }

  /** 重新读取正在看的这些（一页或子视图），没读到时返回 null、显示不变。 */
  const rereadShown = async (): Promise<readonly DraftView[] | null> => {
    if (subview === null) {
      const loaded = await reread()
      return loaded.kind === 'done' ? loaded.page.view.drafts : null
    }
    const loaded = await readNumbers(subview.drafts.map((draft) => draft.number))
    if (!loaded.ok) return null
    setSubview((open) => open && { ...open, drafts: loaded.data.drafts })
    return loaded.data.drafts
  }

  /**
   * 整批被拒：一张都没有提交，勾选保留；有逐张问题时标在各行上（没有时照整段报错显示）。重新读取正在看的这些，
   * 展开其中第一张有问题的。
   */
  const rejected = async (message: string, found: readonly BatchProblem[] | null) => {
    const marked = found ?? []
    if (marked.length > 0) {
      setProblems(new Map(marked.map((problem) => [problem.number, problem.message])))
      setProblemsOpen(true)
    } else {
      setOutcome({ kind: 'refused', message })
    }
    const current = (await rereadShown()) ?? shown
    const first = current.find((draft) => marked.some((problem) => problem.number === draft.number))
    if (first !== undefined) reveal(first.number, subview !== null)
  }

  /**
   * 提交结果不明（调用本身出错）：不重发，按编号读出这几张照实显示。已提交的同步给模型、离开勾选；列表入口在本批
   * 视图里显示它们，并重新读取列表。
   */
  const settleUnsure = async (numbers: readonly number[]) => {
    const loaded = await readNumbers(numbers)
    if (!loaded.ok) {
      setOutcome({ kind: 'unsure', numbers, stale: true })
      return
    }
    const fresh = loaded.data.drafts
    const submitted = new Set(fresh.filter((draft) => !isDraft(draft)).map((draft) => draft.number))
    for (const draft of fresh) {
      if (!submitted.has(draft.number)) continue
      recordResult(
        draft.number,
        draftSubmittedLine({ ...draft, title: draft.title ?? `#${draft.number}` }),
      )
    }
    uncheck((number) => submitted.has(number))
    setProblems((current) => withoutKey(current, (number) => submitted.has(number)))
    setOutcome({ kind: 'unsure', numbers, stale: false })
    merge(fresh)
    if (entry === 'list') {
      setSubview({ drafts: fresh, expanded: null, kind: 'batch' })
      if (submitted.size > 0) await reread()
    }
  }

  /** 一次写操作及其后的读取：期间整卡的其他写操作都停；`spinning` 时提交按钮转圈。 */
  const run = async (work: () => Promise<void>, spinning: boolean) => {
    setBusy(true)
    setSubmitting(spinning)
    await work()
    setSubmitting(false)
    setBusy(false)
  }

  const submit = () =>
    run(async () => {
      const numbers = checked.map(({ number }) => number)
      setOutcome(null)
      setFailure(null)
      setHint(null)
      const result = await callCardTool(
        app,
        'submit_video_task_drafts',
        { numbers },
        submittedSchema,
      )
      if (result.ok) await succeeded(numbers, result.data.tasks)
      else if (result.refused) await rejected(result.message, result.problems)
      else await settleUnsure(numbers)
    }, true)

  /** 提交之后的重新读取失败时再读一次，不重发提交。 */
  const retryAfterSubmit = (last: Outcome) =>
    run(async () => {
      if (last.kind === 'unsure') {
        await settleUnsure(last.numbers)
        return
      }
      if (last.kind !== 'submitted') return
      const loaded = await reread()
      setOutcome({ ...last, stale: loaded.kind === 'failed' })
    }, false)

  const takeBack = useBatchTakeBack({
    onDone: (_action, tasks) => deleted(tasks.map(({ number }) => number)),
    onRefused: async () => {
      await rereadShown()
      return new Set()
    },
    onUnsure: async (message) => {
      const read = await rereadShown()
      setFailure(read === null ? message : '没有收到处理结果，已按最新状态显示')
    },
  })

  const inSelected = subview?.kind === 'selected'
  const viewSelected = () =>
    void openSubview(
      'selected',
      checked.map(({ number }) => number),
    )
  // 有问题的草稿不全在眼前时，提示条上给「查看已选」
  const problemsElsewhere =
    entry === 'list' &&
    !inSelected &&
    [...problems.keys()].some((number) => !shown.some((draft) => draft.number === number))
  const title =
    subview === null ? ENTRY_TITLES[entry] : subview.kind === 'selected' ? '已选草稿' : '本批需求'

  return (
    <CardSurface label={title}>
      <CardHeader
        count={paged || shown.length === 0 ? undefined : `${shown.length} 张`}
        meta={
          paged ? (
            <Pager
              count={view.drafts.length}
              disabled={loading || locked}
              hasNext={view.next_cursor !== null}
              offset={view.offset}
              onNext={() => {
                if (view.next_cursor !== null) void go(view.next_cursor)
              }}
              onPrevious={() => void go(view.previous_cursor)}
            />
          ) : undefined
        }
        title={title}
      >
        {!canWrite ? (
          <Tag>只读</Tag>
        ) : subview !== null ? (
          <Button disabled={locked} onClick={() => setSubview(null)} size="compact" variant="ghost">
            返回列表
          </Button>
        ) : null}
      </CardHeader>
      {problemsOpen && problems.size > 0 ? (
        <ProblemsBar
          count={problems.size}
          disabled={locked}
          onClose={() => setProblemsOpen(false)}
          onViewSelected={problemsElsewhere ? viewSelected : null}
          pending={opening === 'selected'}
        />
      ) : null}
      <Notices
        disabled={locked}
        failure={failure}
        listed={entry === 'list'}
        onReread={() => {
          if (outcome !== null) void retryAfterSubmit(outcome)
        }}
        onViewBatch={
          // 新建与核对入口提交后这一批就留在卡片上，不另看本批
          entry !== 'list' || subview?.kind === 'batch' || outcome?.kind !== 'submitted'
            ? null
            : () => void openSubview('batch', outcome.numbers)
        }
        outcome={outcome}
        viewingBatch={opening === 'batch'}
      />
      {shown.length === 0 ? (
        <CardNotice>
          {subview !== null
            ? '没有可显示的草稿'
            : entry === 'list'
              ? '暂无待提交的草稿'
              : '暂无草稿'}
        </CardNotice>
      ) : (
        <CardTable
          busy={loading}
          label="草稿列表"
          lead={canWrite}
          listRef={listRef}
          moment="创建时间"
          subject="草稿"
        >
          {shown.map((draft) => {
            const { number } = draft
            return (
              <DraftRow
                busy={busy || takeBack.asking !== null}
                checked={isChecked(number)}
                draft={draft}
                editLocked={editing !== null && editing !== number}
                editing={editing === number}
                expanded={isExpanded(number)}
                key={number}
                onBusyChange={setBusy}
                onCheckedChange={(on) => pick(draft, on)}
                onDeleted={() => void deleted([number])}
                onEditingChange={(on) => setEditingNumber(on ? number : null)}
                onRefresh={async () => {
                  await refresh([number])
                }}
                onSaved={async (saved) => {
                  await refresh([number])
                  if (!saved) return
                  setEditingNumber(null)
                  setProblems((current) => withoutKey(current, (each) => each === number))
                }}
                onToggle={() => toggle(number)}
                problem={problems.get(number) ?? null}
                writable={canWrite}
              />
            )
          })}
        </CardTable>
      )}
      {done.text !== null && takeBack.asking === null && checked.length === 0 ? (
        <DoneBar text={done.text} />
      ) : canWrite && (checked.length > 0 || openHere.length > 0 || outcome?.kind === 'refused') ? (
        <DraftsFooter
          hint={hint}
          locked={locked || takeBack.pending}
          onClear={() => {
            setHint(null)
            setChecked([])
          }}
          onCloseRefusal={() => setOutcome(null)}
          onPickAll={missing.length === 0 ? null : pickAll}
          onSubmit={() => void submit()}
          onViewSelected={
            subview === null &&
            checked.some((each) => !shown.some((draft) => draft.number === each.number))
              ? viewSelected
              : null
          }
          paged={paged}
          picked={checked}
          refusal={outcome?.kind === 'refused' ? outcome.message : null}
          submitBlocked={editing !== null || (busy && !submitting)}
          submitting={submitting}
          takeBack={takeBack}
          viewingSelected={opening === 'selected'}
        />
      ) : null}
    </CardSurface>
  )
}
