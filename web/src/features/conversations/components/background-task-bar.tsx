import type { BackgroundTask } from '@soutlu/cue-sdk'
import { useEffect, useId, useState } from 'react'
import { Icon } from '@/shared/icons'
import { formatElapsed } from '@/shared/lib/duration'
import { cn } from '@/shared/lib/utils'
import { DisclosureBody } from './disclosure'
import type { BackgroundTasks } from './turn-items'

type BackgroundTaskBarProps = {
  tasks: BackgroundTasks
}

type RunningTask = { callId: string; task: BackgroundTask }

const ROW = 'flex min-w-0 items-center gap-2 px-3.5 py-2 text-body-sm text-chat-secondary-text'
const FRAME = 'rounded-lg border-[0.5px] border-chat-hairline bg-top-layer'

export function BackgroundTaskBar({ tasks }: BackgroundTaskBarProps) {
  const running = [...tasks].flatMap(([callId, task]) =>
    task.status === 'running' ? [{ callId, task }] : [],
  )
  if (running.length === 0) return null
  return <RunningTasks tasks={running} />
}

function useNow(): number {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])
  return now
}

function TaskRow({ now, task }: { now: number; task: BackgroundTask }) {
  const elapsed = formatElapsed(now - Date.parse(task.started_at))
  return (
    <>
      <Icon className="shrink-0 text-chat-muted-text" decorative name="duration" size="sm" />
      <span className="min-w-0 flex-1 truncate">正在{task.title}</span>
      {elapsed === null ? null : (
        <span className="shrink-0 text-chat-muted-text tabular-nums">{elapsed}</span>
      )}
    </>
  )
}

function RunningTasks({ tasks }: { tasks: readonly RunningTask[] }) {
  const now = useNow()
  const [open, setOpen] = useState(false)
  const listId = useId()
  const [only] = tasks

  if (tasks.length === 1 && only !== undefined) {
    return (
      <p aria-label="后台任务" className={cn('mb-2', ROW, FRAME)} role="note">
        <TaskRow now={now} task={only.task} />
      </p>
    )
  }

  return (
    <div aria-label="后台任务" className="mb-2 flex flex-col-reverse" role="group">
      <button
        aria-controls={listId}
        aria-expanded={open}
        className={cn(ROW, FRAME, 'w-full ui-state cursor-pointer text-left ui-focus')}
        onClick={() => setOpen(!open)}
        type="button"
      >
        <Icon className="shrink-0 text-chat-muted-text" decorative name="duration" size="sm" />
        <span className="min-w-0 flex-1 truncate">{tasks.length} 个后台任务进行中</span>
        <Icon
          className={cn(
            'shrink-0 text-chat-muted-text transition-transform duration-(--dur-s) ease-(--ease)',
            open && 'rotate-180',
          )}
          decorative
          name="collapse"
          size="xs"
        />
      </button>
      <div id={listId}>
        <DisclosureBody open={open}>
          <ul className={cn('mb-2 divide-y-[0.5px] divide-chat-hairline', FRAME)}>
            {tasks.map(({ callId, task }) => (
              <li className={ROW} key={callId}>
                <TaskRow now={now} task={task} />
              </li>
            ))}
          </ul>
        </DisclosureBody>
      </div>
    </div>
  )
}
