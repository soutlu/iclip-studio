import { useState } from 'react'
import { sameColor } from '@/features/tasks/task-form'
import { useElementSize } from '@/shared/lib/use-element-size'
import { cn } from '@/shared/lib/utils'
import { colorDisplayName } from '@/shared/style-images/color-name'
import { MediaGallery } from '@/shared/ui/media-lightbox'
import { BLOCK_SURFACE } from './card-frame'
import { useCardRuntime } from './card-runtime-context'
import { CardImage } from './media'
import { brandLine } from './task-format'
import type { ShownProduct, StyleColor } from './views'

/** 一款商品；草稿视图还带着这一款各颜色的代表图（`colors`）。 */
type Product = ShownProduct & { colors?: readonly StyleColor[] | null }

/** 各款商品：宽度够时并排，不够时按款换行。 */
export function ProductGroups({ products }: { products: readonly Product[] }) {
  return (
    <ul
      aria-label="商品"
      className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,25rem),1fr))] gap-x-6 gap-y-4"
    >
      {products.map((product) => (
        // 同一款可以按不同颜色下两次，款号不唯一
        <ProductGroup key={`${product.style_no}:${product.color}`} product={product} />
      ))}
    </ul>
  )
}

/** 一款：款号、品牌 · CT、颜色，下面一排图片；点开在这一款的全部图片里浏览。 */
function ProductGroup({ product }: { product: Product }) {
  const { canExpand, expand } = useCardRuntime()
  // 宿主不支持全屏时在图片行下原位浏览：卡片随内容定高，盖住整卡的浮层会落到可视区外
  const [browsing, setBrowsing] = useState<number | null>(null)
  const images = product.image_urls.map((url, index) => ({
    name: `${product.style_no} 的商品图 ${index + 1}`,
    url,
  }))
  const swatch = product.colors?.find((each) => sameColor(each.color, product.color))?.image_url
  const open = (index: number) => {
    if (canExpand) expand({ images, kind: 'gallery', name: product.style_no, start: index })
    else setBrowsing(index)
  }
  const brand = brandLine(product)
  return (
    <li className="flex min-w-0 flex-col gap-2">
      <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <span className="font-semibold tracking-wide">{product.style_no}</span>
        {brand === '' ? null : (
          <span className="min-w-0 truncate text-label text-on-surface-muted">{brand}</span>
        )}
        <span className="flex items-center gap-1.5 border-l border-hairline pl-2 text-body-sm">
          {swatch === undefined || swatch === '' ? null : (
            <ColorSwatch className="size-3.5" url={swatch} />
          )}
          {colorDisplayName(product.color)}
        </span>
      </p>
      <ImageRow images={images} onOpen={open} styleNo={product.style_no} />
      {browsing === null ? null : (
        <MediaGallery
          className={cn('rounded-md p-3 text-on-surface', BLOCK_SURFACE)}
          closeLabel="收起"
          images={images}
          index={browsing}
          name={product.style_no}
          onClose={() => setBrowsing(null)}
          onIndexChange={setBrowsing}
          stageClassName="mx-auto aspect-square w-full max-w-md"
        />
      )}
    </li>
  )
}

const TILE_MIN_PX = 80
const TILE_GAP_PX = 8
const MAX_TILES = 4

/** 按容器宽度放得下几张：每张不小于约 80px，最多 4 张。 */
const slotsFor = (width: number) =>
  Math.max(1, Math.min(MAX_TILES, Math.floor((width + TILE_GAP_PX) / (TILE_MIN_PX + TILE_GAP_PX))))

/** 一排预览：只排一行，放不下的在最后一张上写「+N」。 */
function ImageRow({
  images,
  onOpen,
  styleNo,
}: {
  images: readonly { url: string; name: string }[]
  onOpen: (index: number) => void
  styleNo: string
}) {
  const [ref, { width }] = useElementSize<HTMLDivElement>()
  const slots = slotsFor(width)
  const shown = images.slice(0, slots)
  const hidden = images.length - shown.length
  return (
    <div
      className="grid gap-2"
      ref={ref}
      // 按放得下的张数分列，每张最大 136px；同一宽度下各款的图一样大
      style={{ gridTemplateColumns: `repeat(${slots}, minmax(0, 136px))` }}
    >
      {shown.length === 0 ? (
        <CardImage className="aspect-square w-full" name={`${styleNo} 的商品图`} url={null} />
      ) : (
        shown.map((image, index) => {
          const more = index === shown.length - 1 && hidden > 0
          return (
            <CardImage
              className="aspect-square w-full"
              key={image.url}
              name={more ? `${image.name}，另有 ${hidden} 张` : image.name}
              onOpen={() => onOpen(index)}
              overlay={
                more ? (
                  <span className="absolute right-1.5 bottom-1.5 rounded-sm bg-scrim/60 px-2 py-0.5 text-label font-medium text-on-scrim tabular-nums">
                    +{hidden}
                  </span>
                ) : null
              }
              url={image.url}
            />
          )
        })
      )}
    </div>
  )
}

/** 颜色样：这个颜色的商品图做成小圆，读不到就留空圆。 */
export function ColorSwatch({ className, url }: { url: string; className: string }) {
  const [failed, setFailed] = useState(false)
  return (
    <span
      className={cn(
        'block shrink-0 overflow-hidden rounded-full border-[0.5px] border-border bg-surface-container',
        className,
      )}
    >
      {failed ? null : (
        <img alt="" className="size-full object-cover" onError={() => setFailed(true)} src={url} />
      )}
    </span>
  )
}
