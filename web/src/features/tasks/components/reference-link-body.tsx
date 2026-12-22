import type { ReactNode } from 'react'
import { Icon } from '@/shared/icons'
import { referenceSiteOf } from './reference-site'
import type { TaskReference } from './use-task-materials'

type ReferenceLinkBodyProps = {
  /** 原链接。 */
  source: string
  status: TaskReference['status']
  error: string | null
  /** 转存失败时放在原因下面的操作。 */
  action?: ReactNode
}

/** 没有画面的参考视频那一格里写的：平台图标，下面是转存中、转存失败的原因，或普通链接的网址。 */
export function ReferenceLinkBody({ action, error, source, status }: ReferenceLinkBodyProps) {
  const site = referenceSiteOf(source)
  return (
    <span className="task-tile-link-body relative text-label text-on-surface-variant">
      <Icon
        className="mb-auto shrink-0 text-on-surface"
        label={site.name}
        name={site.icon}
        size="md"
      />
      {status === 'pending' ? (
        <span className="flex items-center gap-1 whitespace-nowrap">
          <Icon className="animate-spin" decorative name="loading" size="xs" />
          转存中
        </span>
      ) : status === 'failed' ? (
        <>
          <span className="task-tile-link-long line-clamp-4 break-all text-error">
            {error ?? '转存失败'}
          </span>
          <span className="task-tile-link-short whitespace-nowrap text-error">转存失败</span>
          {action}
        </>
      ) : (
        <>
          <span className="task-tile-link-long line-clamp-4 break-all">
            {source.replace(/^https?:\/\/(www\.)?/, '')}
          </span>
          <span className="task-tile-link-short max-w-full truncate">{site.name}</span>
        </>
      )}
    </span>
  )
}
