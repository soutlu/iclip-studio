import type { ReactNode } from 'react'
import { momentShortLabel } from '../task-dates'
import { taskEventLabel } from '../task-labels'
import type { Task } from '../tasks.api'

type TaskRecord = Pick<Task['events'][number], 'at' | 'kind' | 'version'> & { userName: string }

type TaskRecordListProps = {
  records: readonly TaskRecord[]
  /** 某一版的修改意见，写在提出它的那一条下面。 */
  feedbackOf: (version: number) => string | null
  /** 与某一版有关的那几条右侧的按钮。 */
  actionOf?: (version: number) => ReactNode
}

/** 处理记录，按发生的先后从旧到新：每条是时刻、人、动作，提修改意见的写出意见原文。 */
export function TaskRecordList({ actionOf, feedbackOf, records }: TaskRecordListProps) {
  return (
    <ol aria-label="处理记录" className="flex flex-col">
      {records
        .toSorted((a, b) => Date.parse(a.at) - Date.parse(b.at))
        .map((record) => {
          const { at, kind, userName, version } = record
          const feedback =
            kind === 'changes_requested' && version !== null ? feedbackOf(version) : null
          return (
            <li
              className="grid grid-cols-[auto_minmax(0,6rem)_minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 border-b border-hairline py-2.5 last:border-b-0"
              key={`${kind}-${version ?? ''}`}
            >
              <time className="text-label text-on-surface-muted tabular-nums" dateTime={at}>
                {momentShortLabel(at)}
              </time>
              <span className="truncate text-body-sm text-on-surface" title={userName}>
                {userName}
              </span>
              <span className="text-body-sm text-on-surface">{taskEventLabel(record)}</span>
              {(version === null ? null : actionOf?.(version)) ?? <span />}
              {feedback === null ? null : (
                <p className="col-start-3 col-end-5 text-body-sm wrap-anywhere whitespace-pre-wrap text-on-surface-variant">
                  {feedback}
                </p>
              )}
            </li>
          )
        })}
    </ol>
  )
}
