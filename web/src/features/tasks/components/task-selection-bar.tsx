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
import {
  actionVerbOf,
  askTextOf,
  claimedNoteOf,
  totalSizeOf,
  type PickedTask,
} from '../task-selection-text'
import type { Task } from '../tasks.api'
import { canAnimate, easeOf, fadeOutOnRemoval, flyCover } from './task-row-motion'
import { BarText, CoverPile } from './task-selection-parts'
import type { TaskSelection } from './use-task-selection'

const DONE_MS = 4200

// 窄时按钮只留文字，给左边的说明让出位置
const ACTION_CLASS = 'px-4 @max-xl/tasks:px-3 @max-xl/tasks:[&_svg]:hidden'

const pickedOf = (task: Task): PickedTask => ({
  claimedBy: task.stage === 'claimed' ? (task.producer?.name ?? null) : null,
  coverUrl: task.products[0]?.coverUrl ?? null,
  id: task.id,
  number: task.number,
  styleNo: task.products[0]?.styleNo ?? '',
})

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

/** 列表底部浮起的操作条：勾选、确认、下载进度、处理完的结果都在这一条里；都没有时不出现。 */
export function TaskSelectionBar(props: TaskSelectionBarProps) {
  const { active, done, download } = props.selection
  return active || download.running !== null || done !== null ? <Bar {...props} /> : null
}

function Bar({ barRef, coverOf, drafts, onEdit, onOpenDrafts, selection }: TaskSelectionBarProps) {
  const { asking, done, dismissDone, download, picked } = selection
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
      ) : download.running !== null ? (
        <RunningContent running={download.running} stop={download.stop} />
      ) : download.failed !== null ? (
        <FailedContent failed={download.failed} selection={selection} />
      ) : asking !== null ? (
        <AskContent asking={asking} drafts={drafts} selection={selection} />
      ) : (
        <PickContent drafts={drafts} selection={selection} />
      )}
    </div>
  )
}

/** 勾了什么就给什么动作：视频可以下载，还没开始制作的可以撤回或删除；两种都勾了时各按钮写上各自的条数。 */
function PickContent({ drafts, selection }: { drafts: boolean; selection: TaskSelection }) {
  const { complete, pickedTasks, takeBack, videos } = selection
  const tasks = pickedTasks.map(pickedOf)
  const mixed = videos.length > 0 && takeBack.length > 0
  const countOf = (items: readonly unknown[]) => (mixed ? ` ${items.length}` : '')
  const size = totalSizeOf(videos.map(({ video }) => video))
  return (
    <>
      <CoverPile tasks={tasks} />
      {mixed ? (
        <BarText
          note={`${videos.length} 个视频，${size}`}
          noteClassName="@max-xl/tasks:hidden"
          title={`已选 ${tasks.length} 条`}
        />
      ) : takeBack.length > 0 ? (
        <BarText
          note={claimedNoteOf(tasks)}
          title={`已选 ${tasks.length} ${drafts ? '张' : '条'}`}
        />
      ) : (
        <BarText
          note={videos.length === 0 ? '' : size}
          title={videos.length === 0 ? '选择要下载的视频' : `已选 ${videos.length} 个视频`}
        />
      )}
      <div className="flex items-center gap-1">
        {complete || mixed ? null : (
          <Button
            className="px-3"
            loading={selection.gathering}
            onClick={() => void selection.pickAll()}
            variant="ghost"
          >
            全选
          </Button>
        )}
        {videos.length === 0 ? null : (
          <Button
            className={ACTION_CLASS}
            disabled={selection.gathering}
            leadingIcon="download"
            onClick={() => selection.download.start(videos)}
            variant="inverted"
          >
            下载{countOf(videos)}
          </Button>
        )}
        {takeBack.length === 0 ? null : (
          <>
            {drafts ? null : (
              <Button
                className={cn(ACTION_CLASS, 'bg-state-active')}
                leadingIcon="undo"
                onClick={() => selection.ask('withdraw')}
                variant="ghost"
              >
                撤回{countOf(takeBack)}
              </Button>
            )}
            <Button
              className={cn(ACTION_CLASS, drafts && 'bg-state-active')}
              leadingIcon="delete"
              onClick={() => selection.ask('delete')}
              variant="ghost"
            >
              删除{countOf(takeBack)}
            </Button>
          </>
        )}
        <ExitButton selection={selection} />
      </div>
    </>
  )
}

function ExitButton({ selection }: { selection: TaskSelection }) {
  return (
    <>
      <span aria-hidden className="mx-1.5 h-5 w-px bg-hairline @max-xl/tasks:hidden" />
      <IconButton label="退出选择" name="close" onClick={selection.reset} />
    </>
  )
}

function RunningContent({
  running,
  stop,
}: {
  running: NonNullable<TaskSelection['download']['running']>
  stop: () => void
}) {
  const { at, items, percent } = running
  return (
    <>
      <CoverPile tasks={items.map(({ task }) => pickedOf(task))} />
      <BarText
        note={items[at]?.video.fileName ?? ''}
        title={`正在下载 ${at + 1} / ${items.length}`}
      />
      <Button className="px-3" onClick={stop} variant="ghost">
        取消
      </Button>
      <span
        aria-label="下载进度"
        aria-valuemax={100}
        aria-valuemin={0}
        aria-valuenow={percent}
        className="pointer-events-none absolute inset-0 overflow-hidden rounded-[inherit]"
        role="progressbar"
      >
        <span
          className="absolute bottom-0 left-0 h-0.75 bg-on-surface transition-[width] ui-motion-s"
          style={{ width: `${percent}%` }}
        />
      </span>
    </>
  )
}

function FailedContent({
  failed,
  selection,
}: {
  failed: NonNullable<TaskSelection['download']['failed']>
  selection: TaskSelection
}) {
  return (
    <>
      <CoverPile tasks={failed.items.map(({ task }) => pickedOf(task))} />
      <BarText
        note={failed.saved === 0 ? '' : `其余 ${failed.saved} 个已下载`}
        title={`${failed.items.length} 个视频下载失败`}
      />
      <div className="flex items-center gap-1">
        <Button onClick={selection.download.retry} variant="inverted">
          重试
        </Button>
        <ExitButton selection={selection} />
      </div>
    </>
  )
}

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
  const { action } = asking
  const refused = asking.refused.map((each) => ({ ...each, task: pickedOf(each.task) }))
  const verb = actionVerbOf(action)
  return (
    <>
      <CoverPile refused={refused} tasks={asking.tasks.map(pickedOf)} />
      <BarText {...askTextOf({ action, drafts, left: left.map(pickedOf), refused })} />
      <div className="flex items-center gap-2">
        <Button className="px-4" disabled={pending} onClick={selection.cancel} variant="ghost">
          {left.length === 0 ? '知道了' : '取消'}
        </Button>
        {left.length === 0 ? null : (
          <Button
            loading={pending}
            onClick={() => void selection.confirm()}
            variant={action === 'withdraw' ? 'inverted' : 'danger'}
          >
            {refused.length > 0 ? `${verb}其余 ${left.length} ${drafts ? '张' : '条'}` : verb}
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
  if (done.action === 'download') return <DoneText>已下载 {done.count} 个视频</DoneText>
  const [only, ...others] = done.tasks
  return (
    <>
      <DoneText>
        {done.action === 'withdraw' ? '已撤回' : '已删除'} {done.tasks.length}{' '}
        {drafts ? '张草稿' : '条'}
      </DoneText>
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

function DoneText({ children }: { children: ReactNode }) {
  return (
    <p className="flex items-center gap-2.5 px-1 text-body font-semibold" role="status">
      <Icon className="text-primary" decorative name="check" size="md" />
      {children}
    </p>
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
