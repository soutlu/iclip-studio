import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  type ReactNode,
  type RefObject,
} from 'react'
import { Icon } from '@/shared/icons'
import { cn } from '@/shared/lib/utils'
import { Button, IconButton } from '@/shared/ui/button'
import type { Task } from '../tasks.api'
import { TaskCover } from './task-cover'
import { canAnimate, easeOf, fadeOutOnRemoval, flyCover } from './task-row-motion'
import type { RefusedTask, TaskSelection } from './use-task-selection'

const DONE_MS = 4200
// 操作条里最多叠这么多张封面，其余写「+n」
const PILE_MAX = 6

// 窄时按钮只留文字，给左边的说明让出位置
const ACTION_CLASS = 'px-4 @max-xl/tasks:px-3 @max-xl/tasks:[&_svg]:hidden'

const styleOf = (task: Task) => task.products[0]?.styleNo || `#${task.number}`

/** 「王越、周宁已认领」：这批里已有人认领的，写出是谁。 */
const claimedNoteOf = (tasks: readonly Task[]): string => {
  const names = new Set(
    tasks.flatMap((task) =>
      task.stage === 'claimed' && task.producer !== null ? [task.producer.name] : [],
    ),
  )
  return names.size === 0 ? '' : `${[...names].join('、')}已认领`
}

type TaskSelectionBarProps = {
  selection: TaskSelection
  /** 在草稿箱里：没有撤回，只有删除。 */
  drafts: boolean
  barRef: RefObject<HTMLDivElement | null>
  /** 列表里某张单的封面，不在画面上时为 null；勾选时封面从那里飞进来。 */
  coverOf: (taskId: string) => HTMLElement | null
  onEdit: (draft: Task) => void
  onOpenDrafts: () => void
}

/** 列表底部浮起的操作条：选择、确认、处理完的结果都在这一条里。不在多选、也没有刚处理完的时不出现。 */
export function TaskSelectionBar(props: TaskSelectionBarProps) {
  const { selection } = props
  return selection.selecting || selection.done !== null ? <Bar {...props} /> : null
}

function Bar({ barRef, coverOf, drafts, onEdit, onOpenDrafts, selection }: TaskSelectionBarProps) {
  const { asking, done, dismissDone, picked } = selection
  useLayoutEffect(() => {
    const bar = barRef.current
    return () => {
      if (bar !== null) fadeOutOnRemoval(bar)
    }
  }, [barRef])
  useBarWidth(barRef)
  useCoverFlights(barRef, picked, coverOf)
  const dismiss = useEffectEvent(dismissDone)
  useEffect(() => {
    if (done === null) return
    const timer = setTimeout(() => dismiss(), DONE_MS)
    return () => clearTimeout(timer)
  }, [done])

  return (
    <div
      aria-label="批量操作"
      className="layer-content absolute inset-x-0 bottom-6 mx-auto flex h-17 w-max max-w-[calc(100%-32px)] animate-in items-center gap-4 rounded-xl bg-surface-container-lowest pr-3 pl-4 whitespace-nowrap text-on-surface shadow-[var(--shadow-float)] duration-(--dur-l) ease-(--ease) fade-in slide-in-from-bottom-6"
      ref={barRef}
      role="region"
    >
      {done !== null ? (
        <DoneContent done={done} drafts={drafts} onEdit={onEdit} onOpenDrafts={onOpenDrafts} />
      ) : asking !== null ? (
        <AskContent asking={asking} drafts={drafts} selection={selection} />
      ) : (
        <PickContent drafts={drafts} selection={selection} />
      )}
    </div>
  )
}

function PickContent({ drafts, selection }: { drafts: boolean; selection: TaskSelection }) {
  const { available, picked, pickedTasks } = selection
  const count = picked.length
  return (
    <>
      <CoverPile tasks={pickedTasks} />
      <BarText
        note={claimedNoteOf(pickedTasks)}
        title={
          count === 0
            ? `选择要处理的${drafts ? '草稿' : '需求'}`
            : `已选 ${count} ${drafts ? '张' : '条'}`
        }
      />
      <div className="flex items-center gap-1">
        {count < available ? (
          <Button className="px-3" onClick={selection.pickAll} variant="ghost">
            全选
          </Button>
        ) : null}
        {count === 0 ? null : (
          <>
            {drafts ? null : (
              <Button
                className={cn(ACTION_CLASS, 'bg-state-active')}
                leadingIcon="undo"
                onClick={() => selection.ask('withdraw')}
                variant="ghost"
              >
                撤回
              </Button>
            )}
            <Button
              className={cn(ACTION_CLASS, drafts && 'bg-state-active')}
              leadingIcon="delete"
              onClick={() => selection.ask('delete')}
              variant="ghost"
            >
              删除
            </Button>
          </>
        )}
        <span aria-hidden className="mx-1.5 h-5 w-px bg-hairline @max-xl/tasks:hidden" />
        <IconButton label="退出选择" name="close" onClick={selection.reset} />
      </div>
    </>
  )
}

const refusedTitleOf = (refused: readonly RefusedTask[], verb: string): string => {
  const [first] = refused
  if (first === undefined) return ''
  const subject = refused.length === 1 ? styleOf(first.task) : `${refused.length} 条`
  return refused.every((each) => each.started) ? `${subject} 刚开始制作` : `${subject} 不能${verb}`
}

const refusedNoteOf = (refused: readonly RefusedTask[], verb: string): string =>
  refused.every((each) => each.started)
    ? `已关联对话，不能再${verb}`
    : [...new Set(refused.map((each) => each.message))].join('；')

function AskContent({
  asking,
  drafts,
  selection,
}: {
  asking: NonNullable<TaskSelection['asking']>
  drafts: boolean
  selection: TaskSelection
}) {
  const { left, pending } = selection
  const { action, refused, tasks } = asking
  const withdrawing = action === 'withdraw'
  const verb = withdrawing ? '撤回' : '删除'
  const late = refused.length > 0
  return (
    <>
      <CoverPile refused={refused} tasks={tasks} />
      <BarText
        note={
          late
            ? refusedNoteOf(refused, verb)
            : [claimedNoteOf(left), withdrawing ? '编号不变，改完可重新提交' : '删除后无法恢复']
                .filter((part) => part !== '')
                .join('，')
        }
        title={
          late
            ? refusedTitleOf(refused, verb)
            : withdrawing
              ? `撤回 ${left.length} 条到草稿箱？`
              : `删除 ${left.length} ${drafts ? '张草稿' : '条需求'}？`
        }
      />
      <div className="flex items-center gap-2">
        <Button className="px-4" disabled={pending} onClick={selection.cancel} variant="ghost">
          {left.length === 0 ? '知道了' : '取消'}
        </Button>
        {left.length === 0 ? null : (
          <Button
            loading={pending}
            onClick={() => void selection.confirm()}
            variant={withdrawing ? 'inverted' : 'danger'}
          >
            {late ? `${verb}其余 ${left.length} ${drafts ? '张' : '条'}` : verb}
          </Button>
        )}
      </div>
    </>
  )
}

function DoneContent({
  done,
  drafts,
  onEdit,
  onOpenDrafts,
}: {
  done: NonNullable<TaskSelection['done']>
  drafts: boolean
  onEdit: (draft: Task) => void
  onOpenDrafts: () => void
}) {
  const [only, ...others] = done.tasks
  return (
    <>
      <p className="flex items-center gap-2.5 px-1 text-body font-semibold" role="status">
        <Icon className="text-primary" decorative name="check" size="md" />
        {done.action === 'withdraw' ? '已撤回' : '已删除'} {done.tasks.length}{' '}
        {drafts ? '张草稿' : '条'}
      </p>
      {done.action === 'withdraw' ? (
        <div className="flex items-center gap-1">
          {only !== undefined && others.length === 0 ? (
            <Button
              className="px-3"
              leadingIcon="edit"
              onClick={() => onEdit(only)}
              variant="ghost"
            >
              继续编辑
            </Button>
          ) : null}
          <Button className="px-3" onClick={onOpenDrafts} variant="ghost">
            查看草稿箱
          </Button>
        </div>
      ) : null}
    </>
  )
}

function BarText({ note, title }: { title: ReactNode; note: string }) {
  return (
    <p className="flex min-w-0 flex-col pr-3">
      <span className="truncate text-body font-semibold">{title}</span>
      {note === '' ? null : (
        <span className="truncate text-label text-on-surface-muted">{note}</span>
      )}
    </p>
  )
}

/** 叠放的封面；`refused` 里的变灰、带锁，从一叠里挪开一点。 */
function CoverPile({
  refused = [],
  tasks,
}: {
  tasks: readonly Task[]
  refused?: readonly RefusedTask[]
}) {
  if (tasks.length === 0) return null
  return (
    <span aria-hidden className="flex shrink-0 items-center @max-xl/tasks:hidden">
      {tasks.slice(0, PILE_MAX).map((task) => {
        const out = refused.some((each) => each.task.id === task.id)
        return (
          <span
            className={cn(
              'relative rounded-md bg-surface-container-lowest ring-2 ring-surface-container-lowest not-first:-ml-3',
              out && 'layer-local-1 mx-2 not-first:ml-2',
            )}
            data-cover={task.id}
            key={task.id}
          >
            <TaskCover
              className={cn('size-10', out && 'opacity-40 grayscale')}
              url={task.products[0]?.coverUrl ?? null}
            />
            {out ? (
              <span className="absolute -top-1.5 -right-1.5 grid size-5 place-items-center rounded-full bg-action-neutral text-on-action-neutral ring-2 ring-surface-container-lowest">
                <Icon decorative name="locked" size="xs" />
              </span>
            ) : null}
          </span>
        )
      })}
      {tasks.length > PILE_MAX ? (
        <span className="ml-2 text-label text-on-surface-muted tabular-nums">
          +{tasks.length - PILE_MAX}
        </span>
      ) : null}
    </span>
  )
}

/** 内容换了、宽度跟着变时平滑过渡。 */
function useBarWidth(barRef: RefObject<HTMLDivElement | null>) {
  const widthRef = useRef<number | null>(null)
  useLayoutEffect(() => {
    const bar = barRef.current
    if (bar === null) return
    const from = widthRef.current
    const to = bar.offsetWidth
    widthRef.current = to
    if (from === null || from === to || !canAnimate()) return
    bar.animate([{ width: `${from}px` }, { width: `${to}px` }], {
      duration: 400,
      easing: easeOf(bar),
    })
  })
}

/** 新勾上的行，封面从列表飞进操作条里的那一叠。 */
function useCoverFlights(
  barRef: RefObject<HTMLDivElement | null>,
  picked: readonly string[],
  coverOf: (taskId: string) => HTMLElement | null,
) {
  const seenRef = useRef<readonly string[]>([])
  useLayoutEffect(() => {
    const seen = seenRef.current
    seenRef.current = picked
    const bar = barRef.current
    if (bar === null || !canAnimate()) return
    for (const taskId of picked) {
      if (seen.includes(taskId)) continue
      const cover = coverOf(taskId)
      const place = bar.querySelector<HTMLElement>(`[data-cover="${CSS.escape(taskId)}"]`)
      const src = cover?.querySelector('img')?.src
      if (cover === null || place === null || src === undefined) continue
      place.style.opacity = '0'
      void flyCover({
        duration: 420,
        from: cover.getBoundingClientRect(),
        src,
        to: place.getBoundingClientRect(),
      }).then(() => {
        place.style.opacity = ''
      })
    }
  })
}
