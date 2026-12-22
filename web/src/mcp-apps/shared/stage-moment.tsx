import { TaskStageMark } from '@/features/tasks/components/task-stage-mark'
import { versionLabel } from '@/features/tasks/task-labels'
import type { TaskRow } from './views'

/** 行上的状态，下面小字写版本：待验收写最新一版，还要再交的写下一版。 */
export function StageMoment({
  latestVersion,
  stage,
  status,
}: Pick<TaskRow, 'stage' | 'status'> & { latestVersion: number | null }) {
  const version =
    latestVersion === null
      ? null
      : status === 'delivered'
        ? latestVersion
        : status === 'producing'
          ? latestVersion + 1
          : null
  return (
    <>
      <TaskStageMark stage={stage} />
      {version === null ? null : (
        <span className="task-stage-note text-label text-on-surface-muted tabular-nums">
          {versionLabel(version)}
        </span>
      )}
    </>
  )
}
