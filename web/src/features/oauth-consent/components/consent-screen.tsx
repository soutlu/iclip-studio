import type { ComponentType, ReactNode } from 'react'
import { Icon, type IconName } from '@/shared/icons'
import { cn } from '@/shared/lib/utils'

export type BrandMarkComponent = ComponentType<{ className?: string }>

/** 连接标记中间圆点的状态。 */
export type LinkStatus = 'pending' | 'success' | 'warning' | 'failed'

// 成功、警示、失败沿用状态角标的实色小圆：底为语义色，图形用配对的 on 色。
const LINK_DOT: Record<LinkStatus, { icon: IconName; className: string }> = {
  failed: { className: 'bg-error text-on-error', icon: 'close' },
  pending: { className: 'bg-surface-container-high text-on-surface-variant', icon: 'link' },
  success: { className: 'bg-primary text-on-primary', icon: 'check' },
  warning: { className: 'bg-warning text-on-warning', icon: 'warning' },
}

type ConsentScreenProps = {
  BrandMark: BrandMarkComponent
  /** 授权结果发往别的主机时，客户端方块换成外部站点样式。 */
  remote: boolean
  status: LinkStatus
  title: string
  description?: string | undefined
  children?: ReactNode
}

/** 授权页各屏共用的版式：连接标记、标题与说明，下方放本屏的操作。 */
export function ConsentScreen({
  BrandMark,
  remote,
  status,
  title,
  description,
  children,
}: ConsentScreenProps) {
  return (
    <div className="flex w-full max-w-84 flex-col items-center gap-6">
      <ConnectionMark BrandMark={BrandMark} remote={remote} status={status} />
      <div className="flex w-full flex-col items-center gap-1.5 text-center">
        {/* 标题和说明里可能带一长串主机名或客户端名，允许在任意处断行，窄屏不撑出横向滚动。 */}
        <h1 className="w-full text-title-lg font-semibold text-balance wrap-anywhere text-on-surface">
          {title}
        </h1>
        {description ? (
          <p className="w-full text-body text-balance wrap-anywhere text-on-surface-variant">
            {description}
          </p>
        ) : null}
      </div>
      {children === undefined ? null : <div className="flex w-full flex-col gap-3">{children}</div>}
    </div>
  )
}

type ConnectionMarkProps = {
  BrandMark: BrandMarkComponent
  remote: boolean
  status: LinkStatus
}

function ConnectionMark({ BrandMark, remote, status }: ConnectionMarkProps) {
  const dot = LINK_DOT[status]
  return (
    <div aria-hidden className="flex items-center gap-1">
      <span
        className={cn(
          'grid size-11 place-items-center rounded-md',
          remote
            ? 'bg-warning-container text-on-warning-container'
            : 'border border-hairline bg-surface-container-low text-on-surface',
        )}
      >
        <Icon decorative name={remote ? 'external' : 'mcp-server'} size="xl" />
      </span>
      <span className="w-3 border-t border-dashed border-outline-variant" />
      <span className={cn('grid size-6 place-items-center rounded-full', dot.className)}>
        <Icon decorative name={dot.icon} size="xs" />
      </span>
      <span className="w-3 border-t border-dashed border-outline-variant" />
      <BrandMark className="size-11 rounded-md text-title-lg" />
    </div>
  )
}
