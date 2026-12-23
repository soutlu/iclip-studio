import { useState, type ComponentPropsWithRef } from 'react'
import { Icon } from '@/shared/icons'
import { cn } from '@/shared/lib/utils'

type ProductImageProps = Omit<ComponentPropsWithRef<'img'>, 'alt' | 'onError' | 'src'> & {
  /** 没有图时为 null。 */
  src: string | null
  /** 占位图的读屏名称；不给时不读出来。 */
  emptyLabel?: string
  /** 改占位图的大小，缺省随格子变。 */
  emptyClassName?: string
}

/** 商品的图，铺满所在的格子；没有图或加载失败时是鞋形占位图。 */
export function ProductImage({
  className,
  emptyClassName,
  emptyLabel,
  src,
  ...props
}: ProductImageProps) {
  const [failed, setFailed] = useState<string | null>(null)
  if (src === null || failed === src) {
    return (
      <span className="grid size-full place-items-center">
        <Icon
          className={cn(
            'aspect-square size-auto w-[max(58%,min(76%,30px))] text-outline-variant',
            emptyClassName,
          )}
          name="shoe"
          {...(emptyLabel === undefined ? { decorative: true } : { label: emptyLabel })}
        />
      </span>
    )
  }
  return (
    <img
      alt=""
      className={cn('size-full object-cover', className)}
      decoding="async"
      {...props}
      onError={() => setFailed(src)}
      src={src}
    />
  )
}
