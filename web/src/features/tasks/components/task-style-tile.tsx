import type { ComponentPropsWithRef } from 'react'
import { Icon } from '@/shared/icons'
import { cn } from '@/shared/lib/utils'
import { ProductImage } from './product-image'

type StyleTileProps = Omit<ComponentPropsWithRef<'button'>, 'children'> & {
  label: string
  /** 图片地址；没有图时为 null 或空串。 */
  url: string | null
}

/** 选款号、选颜色的一格：上面是图，下面是名称。 */
export function StyleTile({ className, label, url, ...props }: StyleTileProps) {
  return (
    <button
      className={cn('task-style-tile ui-focus', className)}
      title={label}
      type="button"
      {...props}
    >
      <span className="task-style-tile-face">
        <ProductImage
          className="absolute inset-0"
          emptyClassName="w-[min(56%,64px)]"
          src={url === '' ? null : url}
        />
      </span>
      {props.role === 'checkbox' ? (
        <span aria-hidden className="task-style-tile-check">
          <Icon decorative name="check" size="xs" />
        </span>
      ) : null}
      <span className="task-style-tile-name text-label">{label}</span>
    </button>
  )
}
