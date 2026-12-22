import { useState, type ComponentPropsWithRef } from 'react'
import { Icon } from '@/shared/icons'
import { cn } from '@/shared/lib/utils'

type StyleTileProps = Omit<ComponentPropsWithRef<'button'>, 'children'> & {
  label: string
  /** 图片地址；没有图时为 null，格子里写 `label`。 */
  url: string | null
}

/** 选款号、选颜色的一格：上面是图，下面是名称。 */
export function StyleTile({ className, label, url, ...props }: StyleTileProps) {
  const [failed, setFailed] = useState<string | null>(null)
  const shown = url === null || url === '' || failed === url ? null : url
  return (
    <button
      className={cn('task-style-tile ui-focus', className)}
      title={label}
      type="button"
      {...props}
    >
      <span className="task-style-tile-face">
        {shown === null ? (
          <span className="px-2 text-label break-all text-on-surface-variant">{label}</span>
        ) : (
          <img
            alt=""
            className="absolute inset-0 size-full object-cover"
            decoding="async"
            onError={() => setFailed(shown)}
            src={shown}
          />
        )}
      </span>
      {props.role === 'checkbox' ? (
        <span aria-hidden className="task-style-tile-check">
          <Icon decorative name="check" size="xs" />
        </span>
      ) : null}
      <span className="task-style-tile-name text-label" aria-hidden={shown === null || undefined}>
        {shown === null ? '' : label}
      </span>
    </button>
  )
}
