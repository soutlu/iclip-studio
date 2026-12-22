import type { ReactNode } from 'react'
import { BarText, CoverPile } from '@/features/tasks/components/task-selection-parts'
import { actionVerbOf, askTextOf, type PickedTask } from '@/features/tasks/task-selection-text'
import { Icon } from '@/shared/icons'
import { Button } from '@/shared/ui/button'
import type { BatchTakeBack } from './use-take-back'

/** 停靠在卡片底部的操作条；窄时说明在上、按钮在下靠右。 */
export function ActionBar({
  buttons,
  note = '',
  refused = [],
  tasks,
  title,
}: {
  /** 叠在左边的封面。 */
  tasks: readonly PickedTask[]
  refused?: Parameters<typeof CoverPile>[0]['refused']
  title: string
  note?: string
  buttons: ReactNode
}) {
  return (
    <div
      aria-label="批量操作"
      className="flex min-h-17 flex-wrap items-center gap-x-4 gap-y-2 border-t border-hairline px-4 py-3 @lg:px-5"
      role="region"
    >
      <CoverPile refused={refused} tasks={tasks} />
      <BarText note={note} title={title} />
      <div className="ml-auto flex flex-wrap items-center justify-end gap-1 @max-xl:w-full">
        {buttons}
      </div>
    </div>
  )
}

/** 按钮与「✕」之间的竖线。 */
export function BarRule() {
  return <span aria-hidden className="mx-1.5 h-5 w-px bg-hairline" />
}

/** 确认撤回或删除；整批被拒后写出处理不了的，可以接着处理其余的。 */
export function AskBar({ drafts, takeBack }: { drafts: boolean; takeBack: BatchTakeBack }) {
  const { asking, cancel, confirm, left, pending } = takeBack
  if (asking === null) return null
  const { action, refused, tasks } = asking
  const verb = actionVerbOf(action)
  return (
    <ActionBar
      {...askTextOf({ action, drafts, left, refused })}
      buttons={
        <>
          <Button className="px-4" disabled={pending} onClick={cancel} size="md" variant="ghost">
            {left.length === 0 ? '知道了' : '取消'}
          </Button>
          {left.length === 0 ? null : (
            <Button
              loading={pending}
              onClick={() => void confirm()}
              size="md"
              variant={action === 'withdraw' ? 'inverted' : 'danger'}
            >
              {refused.length > 0 ? `${verb}其余 ${left.length} ${drafts ? '张' : '条'}` : verb}
            </Button>
          )}
        </>
      }
      refused={refused}
      tasks={tasks}
    />
  )
}

/** 处理完之后的一句结果。 */
export function DoneBar({ text }: { text: string }) {
  return (
    <p
      className="flex min-h-17 items-center gap-2.5 border-t border-hairline px-4 text-body font-semibold @lg:px-5"
      role="status"
    >
      <Icon className="text-primary" decorative name="check" size="md" />
      {text}
    </p>
  )
}
