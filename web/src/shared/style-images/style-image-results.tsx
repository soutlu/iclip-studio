import { Button } from '@/shared/ui/button'
import { StyleImageGrid, type StyleImageTileItem } from './style-image-grid'
import { catalogReadError, type useCatalogImages } from './style-images.api'

type StyleImageResultsProps = {
  /** 这个款号的商品图查询。 */
  query: ReturnType<typeof useCatalogImages>
  /** 筛过颜色、要显示的图。 */
  items: readonly StyleImageTileItem[]
  ratios: ReadonlyMap<string, number>
  /** 量到比例时调；给稳定的函数。 */
  onMeasured: (found: ReadonlyMap<string, number>) => void
  selected: (path: string) => boolean
  onToggle: (item: StyleImageTileItem) => void
  /** 读取失败时点「重试」。 */
  onRetry: () => void
  full?: boolean
}

/** 按款号查商品图的结果区：读取中是骨架，失败给原因与「重试」，没有图时说明，有图时是瀑布流。 */
export function StyleImageResults({
  full = false,
  items,
  onMeasured,
  onRetry,
  onToggle,
  query,
  ratios,
  selected,
}: StyleImageResultsProps) {
  if (query.isPending) {
    return (
      <div className="-mx-1.5 grid shrink-0 grid-cols-3" role="status">
        <span className="sr-only">正在读取商品图</span>
        {['a', 'b', 'c', 'd', 'e', 'f'].map((key) => (
          <div aria-hidden className="p-1.5" key={key}>
            <div className="aspect-square rounded-xs bg-surface-container-low motion-safe:animate-pulse" />
          </div>
        ))}
      </div>
    )
  }
  if (query.isError) {
    return (
      <div className="shrink-0 px-3 py-5 text-center">
        <p className="text-body-sm text-error" role="alert">
          {catalogReadError(query.error)}
        </p>
        <Button className="mt-2" onClick={onRetry} size="md" variant="tonal">
          重试
        </Button>
      </div>
    )
  }
  if (items.length === 0) {
    return (
      <p
        className="shrink-0 px-3 py-6 text-center text-body-sm text-on-surface-variant"
        role="status"
      >
        暂无该款号的商品图
      </p>
    )
  }
  return (
    <StyleImageGrid
      full={full}
      inserted={selected}
      items={items}
      onMeasured={onMeasured}
      onToggle={onToggle}
      ratios={ratios}
    />
  )
}
