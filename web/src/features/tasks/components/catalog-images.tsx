import {
  colorOptionsOf,
  StyleColorFilter,
  StyleImageResults,
  useCatalogImages,
  type StyleImageTileItem,
} from '@/shared/style-images'
import { sameColor } from '../task-form'
import type { CatalogFilter } from './use-catalog-filter'
import type { ProductImageSlot } from './use-product-image-queue'

type CatalogImagesProps = {
  /** 已转大写的款号，不为空。 */
  styleNo: string
  filter: CatalogFilter
  slot: ProductImageSlot
}

/** 按款号列出商品图，多个颜色时可按颜色多选筛；点图转存后加入这一款，再点移出。 */
export function CatalogImages({ filter, slot, styleNo }: CatalogImagesProps) {
  const query = useCatalogImages(styleNo)
  const images = query.data ?? []
  const options = colorOptionsOf(images)
  // 选中的颜色可能不在这一款里：换过款号，或这一款是「不限颜色」
  const chosen = filter.colors.filter((color) =>
    options.some((option) => sameColor(option.color, color)),
  )
  const items = images.flatMap((image, index): StyleImageTileItem[] =>
    chosen.length === 0 || chosen.some((color) => sameColor(color, image.colorName))
      ? [{ name: `${styleNo}-${index + 1}`, path: image.path, url: image.url }]
      : [],
  )
  return (
    <>
      <p className="flex min-w-0 items-baseline justify-between gap-3 px-1.5 pt-1">
        <span className="truncate text-body-sm font-medium tabular-nums">{styleNo}</span>
        {query.isSuccess ? (
          <span className="shrink-0 text-caption text-on-surface-muted tabular-nums">
            {items.length} 张
          </span>
        ) : null}
      </p>
      {options.length < 2 ? null : (
        <StyleColorFilter onValueChange={filter.setColors} options={options} value={chosen} />
      )}
      <StyleImageResults
        full={slot.full}
        items={items}
        onMeasured={filter.remember}
        onRetry={() => void query.refetch()}
        onToggle={(item) => slot.toggleCatalog(item.path, styleNo)}
        query={query}
        ratios={filter.ratios}
        selected={slot.selected}
      />
    </>
  )
}
