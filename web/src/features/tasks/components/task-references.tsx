import { useState } from 'react'
import { errorMessageOf } from '@/shared/api/client'
import { Icon } from '@/shared/icons'
import { Button, IconButton } from '@/shared/ui/button'
import { useCopyFeedback } from '@/shared/ui/copy-feedback'
import { useRetryTaskReference, type Task } from '../tasks.api'
import { DeliveryThumb, PlayableDeliveryThumb } from './task-delivery-videos'

type TaskReference = Task['references'][number]

const THUMB = 'w-24'

type TaskReferencesProps = {
  task: Task
  /** 下单人或制作人且有写权限：转存失败的可以重试。 */
  canRetry: boolean
}

/**
 * 面板里的参考项，按下单时的顺序：已转存的是能播放的视频小图，正在转存、转存失败的写明状态（失败的写原因，
 * 可重试），普通链接点了在新标签页打开、可复制。没有参考项时不显示。
 */
export function TaskReferences({ canRetry, task }: TaskReferencesProps) {
  if (task.references.length === 0) return null
  return (
    <ul aria-label="参考视频" className="flex flex-col gap-2">
      {task.references.map((reference, index) =>
        reference.status === 'link' ? (
          <li className="flex min-w-0 items-center gap-1" key={reference.id}>
            <ReferenceLink url={reference.url} />
          </li>
        ) : (
          <li className="flex min-w-0 items-center gap-3" key={reference.id}>
            {reference.status === 'ready' ? (
              <PlayableDeliveryThumb
                className={THUMB}
                name={`参考视频 ${index + 1}`}
                video={{ durationMs: reference.durationMs, url: reference.url }}
              />
            ) : (
              <DeliveryThumb
                busy={reference.status === 'pending'}
                className={THUMB}
                placeholder="failed"
                url={null}
              />
            )}
            <div className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
              {reference.sourceUrl === null ? (
                <span className="text-body-sm text-on-surface-muted">上传的视频</span>
              ) : (
                <span className="flex max-w-full min-w-0 items-center gap-1">
                  <ReferenceLink url={reference.sourceUrl} />
                </span>
              )}
              {reference.status === 'pending' ? (
                <span className="text-caption text-on-surface-muted">正在转存</span>
              ) : reference.status === 'failed' ? (
                <FailedReference canRetry={canRetry} reference={reference} taskId={task.id} />
              ) : null}
            </div>
          </li>
        ),
      )}
    </ul>
  )
}

type FailedReferenceProps = {
  taskId: string
  reference: TaskReference
  canRetry: boolean
}

/** 转存失败：原因原文，能重试时给「重试」；重试被拒的原因一直留在下面，直到再试一次。 */
function FailedReference({ canRetry, reference, taskId }: FailedReferenceProps) {
  const retry = useRetryTaskReference()
  const [refused, setRefused] = useState<string | null>(null)
  return (
    <>
      <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <span className="text-caption break-all text-error">{reference.error ?? '转存失败'}</span>
        {canRetry ? (
          <Button
            leadingIcon="refresh"
            loading={retry.isPending}
            onClick={() => {
              setRefused(null)
              retry.mutate(
                { referenceId: reference.id, taskId },
                { onError: (cause) => setRefused(errorMessageOf(cause, '重试转存失败')) },
              )
            }}
            size="compact"
            variant="outlined"
          >
            重试
          </Button>
        ) : null}
      </span>
      {refused === null ? null : (
        <span className="text-caption break-all text-error" role="alert">
          {refused}
        </span>
      )}
    </>
  )
}

/** 一条链接：点了在新标签页打开，右侧复制。 */
function ReferenceLink({ url }: { url: string }) {
  const { copied, copy } = useCopyFeedback()
  return (
    <>
      <a
        className="inline-flex min-w-0 items-center gap-1.5 rounded-xs text-body-sm text-on-surface underline decoration-hairline underline-offset-4 ui-focus hover:decoration-on-surface"
        href={url}
        rel="noreferrer"
        target="_blank"
      >
        <Icon className="shrink-0 text-on-surface-variant" decorative name="link" size="sm" />
        <span className="truncate">{url}</span>
      </a>
      <IconButton
        label={copied ? '已复制链接' : '复制链接'}
        name={copied ? 'check' : 'copy'}
        onClick={() => void copy(url)}
        size="xs"
      />
    </>
  )
}
