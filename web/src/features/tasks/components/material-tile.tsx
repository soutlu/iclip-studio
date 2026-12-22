import type { CSSProperties, HTMLAttributes, ReactNode } from 'react'
import { Icon, type IconName } from '@/shared/icons'
import { cn } from '@/shared/lib/utils'
import { OverlayButton, REVEAL } from './task-product-wall'

type MaterialTileProps = {
  /** 宽高比（宽 / 高）；高由排布算出来，各格一样。 */
  ratio: number
  children: ReactNode
  /** 右上角的移除按钮，悬停或聚焦时出现。 */
  remove?: { label: string; onRemove: () => void } | undefined
  lifted?: boolean
  sorting?: HTMLAttributes<HTMLLIElement>
}

/** 面板里的一格素材。 */
export function MaterialTile({
  children,
  lifted = false,
  ratio,
  remove,
  sorting,
}: MaterialTileProps) {
  return (
    <li
      className="group task-tile"
      data-lifted={lifted ? '' : undefined}
      data-ratio={ratio}
      style={{ '--ratio': ratio } as CSSProperties}
      {...sorting}
    >
      {children}
      {remove === undefined ? null : (
        <div className={cn('absolute top-1.5 right-1.5', REVEAL)}>
          <OverlayButton
            icon="close"
            label={remove.label}
            onClick={remove.onRemove}
            tooltip="移除"
          />
        </div>
      )}
    </li>
  )
}

/** 正在添加的一格；`percent` 给了就写进度。 */
export function BusyTile({
  label,
  percent,
  ratio,
}: {
  label: string
  ratio: number
  percent?: number
}) {
  return (
    <MaterialTile ratio={ratio}>
      <span
        className="task-tile-face grid place-content-center justify-items-center gap-1 text-label text-on-surface-variant tabular-nums"
        {...(percent === undefined
          ? { role: 'status' }
          : {
              'aria-label': label,
              'aria-valuemax': 100,
              'aria-valuemin': 0,
              'aria-valuenow': percent,
              role: 'progressbar',
            })}
      >
        <Icon
          className="animate-spin"
          name="loading"
          size="md"
          {...(percent === undefined ? { label } : { decorative: true })}
        />
        {percent === undefined ? null : `${percent}%`}
      </span>
    </MaterialTile>
  )
}

/** 虚线格里的图标和字。 */
export function AddTileFace({ icon, text }: { icon: IconName; text: string }) {
  return (
    <>
      <Icon decorative name={icon} size="md" />
      <span className="text-label">{text}</span>
    </>
  )
}
