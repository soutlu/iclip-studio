import type { ReactNode } from 'react'
import { Icon } from '@/shared/icons'
import { cn } from '@/shared/lib/utils'
import { BusyRing } from '@/shared/ui/busy-ring'
import { CENTER_MARK } from '@/shared/ui/play-mark'
import { TooltipContent, TooltipRoot, TooltipTrigger } from '@/shared/ui/tooltip'
import { referenceSiteOf } from './reference-site'
import type { TaskReference } from './use-task-materials'

type ReferenceLinkFaceProps = {
  /** 原链接。 */
  source: string
  status: TaskReference['status']
  error: string | null
  /** 铺满整格的原链接入口（`task-tile-open`）；打不开链接的地方不给。 */
  opener: ReactNode
  /** 转存失败时正中的重试按钮；不能重试时不给。 */
  retry?: ReactNode
}

/**
 * 没有画面的参考视频那一格，只画图形，状态和失败原因写在悬停提示里。标记和播放钮一样在正中：转存中是转动的圆环，
 * 失败是重试按钮或感叹号，普通链接是「在外部打开」；标记下面是平台图标。
 */
export function ReferenceLinkFace({
  error,
  opener,
  retry = null,
  source,
  status,
}: ReferenceLinkFaceProps) {
  const site = referenceSiteOf(source)
  const reason = error ?? '转存失败'
  return (
    // 移除按钮在格子和提示之间：提示能悬停进去的话，指到移除按钮上时它不关
    <TooltipRoot disableHoverableContent>
      <TooltipTrigger asChild>
        <span className="task-tile-face">
          {opener}
          <span className="pointer-events-none absolute inset-0">
            <Icon
              className="task-tile-site text-on-surface-muted"
              label={site.name}
              name={site.icon}
              size="sm"
            />
            {status === 'pending' ? (
              <span className={cn(CENTER_MARK, 'task-tile-mark bg-transparent')}>
                <BusyRing />
                <Icon className="text-disabled-text" label="转存中" name="play" size="sm" />
              </span>
            ) : status === 'failed' ? (
              <>
                {retry ?? (
                  <Icon
                    className="absolute inset-0 m-auto text-error"
                    decorative
                    name="alert"
                    size="lg"
                  />
                )}
                <span className="sr-only">{reason}</span>
              </>
            ) : opener === null ? null : (
              <span className={cn(CENTER_MARK, 'task-tile-mark')}>
                <Icon decorative name="external" size="sm" />
              </span>
            )}
          </span>
        </span>
      </TooltipTrigger>
      <TooltipContent>
        {status === 'pending'
          ? `正在从 ${site.name} 转存`
          : status === 'failed'
            ? reason
            : opener === null
              ? site.name
              : `在 ${site.name} 打开`}
      </TooltipContent>
    </TooltipRoot>
  )
}
