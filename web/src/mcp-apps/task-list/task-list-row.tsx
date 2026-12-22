import { taskRowNameOf } from '@/features/tasks/task-name'
import { Icon } from '@/shared/icons'
import { CardNotice } from '../shared/card-frame'
import { CardRow, RowCheck, TaskLineCells } from '../shared/card-row'
import type { Resolution } from '../shared/resolution'
import { StageMoment } from '../shared/stage-moment'
import { TaskDetail } from '../shared/task-detail'
import type { TakeBackAction } from '../shared/use-take-back'
import type { TaskDetailView, TaskRow } from '../shared/views'

const LOCKED = '已开始制作，不能撤回或删除'

/** 展开的那张单的详情，或没读到时的那句话。 */
export type RowDetail = { view: TaskDetailView } | { failure: string }

type TaskListRowProps = {
  row: TaskRow
  picked: boolean
  /** 正在处理一批，不能改勾选。 */
  pickLocked: boolean
  onPick: (picked: boolean) => void
  /** 展开着的内容；没有展开时为 null。 */
  detail: RowDetail | null
  /** 正在读取详情，读到后才展开。 */
  opening: boolean
  onToggle: () => void
  onRefreshed: (view: TaskDetailView) => void
  /** 在展开的详情里验收或提修改意见成功之后。 */
  onResolved: (resolution: Resolution) => void
  /** 在展开的详情里撤回或删除成功之后。 */
  onTakenBack: (action: TakeBackAction) => void
}

/** 一行需求单，点开在行下原位展开详情；能撤回、删除的行首有勾选圆点，已经开始制作的是一把锁。 */
export function TaskListRow({
  detail,
  onPick,
  onRefreshed,
  onResolved,
  onTakenBack,
  onToggle,
  opening,
  pickLocked,
  picked,
  row,
}: TaskListRowProps) {
  return (
    <CardRow
      cells={
        <TaskLineCells
          moment={
            <StageMoment latestVersion={row.latest_version} stage={row.stage} status={row.status} />
          }
          task={{ ...row, brand: null, style_no: row.style_nos[0] ?? '' }}
        />
      }
      expanded={detail !== null}
      label={`${taskRowNameOf(row)} ${row.stage_label}`}
      lead={
        row.take_back === 'free' ? (
          <RowCheck checked={picked} disabled={pickLocked} number={row.number} onChange={onPick} />
        ) : row.take_back === 'locked' ? (
          <span className="text-on-surface-muted" title={LOCKED}>
            <Icon label={LOCKED} name="locked" size="sm" />
          </span>
        ) : null
      }
      number={row.number}
      onToggle={onToggle}
      opening={opening}
      panel={
        detail === null ? null : 'failure' in detail ? (
          <CardNotice tone="error">{detail.failure}</CardNotice>
        ) : (
          <TaskDetail
            onRefreshed={onRefreshed}
            onResolved={onResolved}
            onTakenBack={onTakenBack}
            view={detail.view}
          />
        )
      }
      picked={picked}
    />
  )
}
