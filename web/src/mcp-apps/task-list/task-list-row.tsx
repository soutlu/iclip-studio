import { useState } from 'react'
import { TaskStatusTag } from '@/features/tasks/components/task-status-tag'
import { Icon } from '@/shared/icons'
import { cn } from '@/shared/lib/utils'
import { useCardRuntime } from '../shared/card-runtime-context'
import { CardNotice } from '../shared/card-frame'
import { CardImage } from '../shared/media'
import { countryLabel, deadlineLabel, durationLabel } from '../shared/task-format'
import { TaskDetailBody } from '../shared/task-detail'
import { callCardTool } from '../shared/tool-calls'
import { type TaskDetailView, type TaskRow, taskDetailViewSchema } from '../shared/views'

type Detail =
  | { kind: 'loading' }
  | { kind: 'ready'; view: TaskDetailView }
  | { kind: 'failed'; message: string }

type TaskListRowProps = {
  row: TaskRow
  expanded: boolean
  onToggle: () => void
  /** 详情里验收或提修改意见后，用取回的详情更新这一行。 */
  onRowChange: (patch: Partial<TaskRow>) => void
}

/**
 * 一行需求单：封面、标题与状态，下面一行编号 · CT、规格、平台与国家、制作人、期望交付日，窄时折行。
 * 点开时才取这张单的详情，在行下原位展开。
 */
export function TaskListRow({ expanded, onRowChange, onToggle, row }: TaskListRowProps) {
  const { app } = useCardRuntime()
  const [detail, setDetail] = useState<Detail>({ kind: 'loading' })

  const open = async () => {
    setDetail({ kind: 'loading' })
    const loaded = await callCardTool(
      app,
      'app_get_task_view',
      { number: row.number },
      taskDetailViewSchema,
    )
    setDetail(
      loaded.ok
        ? { kind: 'ready', view: loaded.data }
        : { kind: 'failed', message: loaded.message },
    )
  }

  const title = row.title ?? `#${row.number}`
  return (
    <li className="border-b border-hairline last:border-b-0">
      <button
        aria-expanded={expanded}
        className="flex w-full ui-state cursor-pointer items-center gap-3 ui-focus-row px-4 py-3 text-left ui-focus @lg:px-5"
        onClick={() => {
          onToggle()
          if (!expanded) void open()
        }}
        type="button"
      >
        <CardImage
          className="size-12"
          name={`${title} 的封面`}
          thumb
          url={row.cover_urls[0] ?? null}
        />
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="flex min-w-0 items-center gap-2">
            <span className="min-w-0 truncate font-medium" title={title}>
              {title}
            </span>
            <span className="ml-auto shrink-0">
              <TaskStatusTag stage={row.stage} />
            </span>
          </span>
          <span className="flex flex-wrap gap-x-3 gap-y-0.5 text-label text-on-surface-muted tabular-nums">
            {metaOf(row).map((part) => (
              <span className="whitespace-nowrap" key={part}>
                {part}
              </span>
            ))}
          </span>
        </span>
        <Icon
          className={cn('shrink-0 text-on-surface-variant ui-motion-s', expanded && 'rotate-180')}
          decorative
          name="expand"
          size="sm"
        />
      </button>
      {expanded ? (
        <div className="border-t border-hairline bg-surface-container-lowest px-4 py-4 @lg:px-5">
          {detail.kind === 'loading' ? (
            <CardNotice tone="pending">正在读取…</CardNotice>
          ) : detail.kind === 'failed' ? (
            <CardNotice tone="error">{detail.message}</CardNotice>
          ) : (
            <TaskDetailBody
              onRefreshed={(view) => {
                setDetail({ kind: 'ready', view })
                onRowChange({
                  producer: view.producer,
                  stage: view.stage,
                  stage_label: view.stage_label,
                  status: view.status,
                  title: view.title,
                  version: view.version,
                })
              }}
              view={detail.view}
            />
          )}
        </div>
      ) : null}
    </li>
  )
}

/** 行上的次要信息，每段一个整体，窄时按段折行。 */
const metaOf = (row: TaskRow): string[] => {
  const cts = [...new Set(row.products.map((product) => product.ct).filter((ct) => ct !== null))]
  const spec = [row.delivery_type, row.production_method, durationLabel(row.duration_seconds)]
  const place = [row.platform, countryLabel(row.country)]
  return [
    [`#${row.number}`, ...cts].join(' · '),
    spec.filter((part) => part !== null).join(' · '),
    place.filter((part) => part !== null).join(' · '),
    row.producer === null ? null : `制作人 ${row.producer}`,
    row.deadline === null ? null : `期望交付 ${deadlineLabel(row.deadline)}`,
  ].filter((part) => part !== null)
}
