import { useCallback, useEffect, useMemo, useState } from 'react'
import { cn } from '@/shared/lib/utils'
import { CheckBadge } from '@/shared/ui/check-badge'
import { MediaFallback } from '@/shared/ui/media-fallback'
import { clampRatio, masonryLayout, type MasonryBox } from './masonry'

export type StyleImageTileItem = {
  readonly path: string
  readonly url: string
  readonly name: string
}

type WatchImage = (path: string, image: HTMLImageElement | null) => void

// 图片头一到 naturalWidth 就有值，比 load 早得多；逐帧查一遍还没量到的图，同一帧量到的合并成一次重排
const createRatioProbe = (onMeasured: (found: ReadonlyMap<string, number>) => void) => {
  const watched = new Map<string, HTMLImageElement>()
  let frame: number | null = null
  const tick = () => {
    frame = null
    const found = new Map<string, number>()
    for (const [path, image] of watched) {
      if (image.naturalWidth === 0 || image.naturalHeight === 0) continue
      found.set(path, clampRatio(image.naturalWidth / image.naturalHeight))
      watched.delete(path)
    }
    if (found.size > 0) onMeasured(found)
    start()
  }
  const start = () => {
    if (watched.size > 0) frame ??= requestAnimationFrame(tick)
  }
  const watch: WatchImage = (path, image) => {
    if (image === null) watched.delete(path)
    else watched.set(path, image)
    start()
  }
  const stop = () => {
    if (frame !== null) cancelAnimationFrame(frame)
    frame = null
  }
  return { start, stop, watch }
}

const useNaturalRatios = (onMeasured: (found: ReadonlyMap<string, number>) => void): WatchImage => {
  const probe = useMemo(() => createRatioProbe(onMeasured), [onMeasured])
  useEffect(() => {
    probe.start()
    return probe.stop
  }, [probe])
  return probe.watch
}

// 量 clientWidth 而不是外框：弹层开合带缩放动画，外框宽在动画里是缩小的
const useClientWidth = () => {
  const [width, setWidth] = useState(0)
  const ref = useCallback((element: HTMLDivElement | null) => {
    if (element === null) return undefined
    const measure = () => setWidth(element.clientWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  return { ref, width }
}

type StyleImageGridProps = {
  items: readonly StyleImageTileItem[]
  ratios: ReadonlyMap<string, number>
  /** 量到比例时调；换了函数就要重新挂一遍所有图，调用方给稳定的函数。 */
  onMeasured: (found: ReadonlyMap<string, number>) => void
  inserted: (path: string) => boolean
  onToggle: (item: StyleImageTileItem) => void
  /** 已经选满：没选的图不可点。 */
  full?: boolean
}

/**
 * 商品图瀑布流：没量到比例的按 1:1 占位，量到后按真实比例重排，格子位置与尺寸带过渡；
 * 区域有最大高度，超出在内部滚动。
 */
export function StyleImageGrid({
  full = false,
  inserted,
  items,
  onMeasured,
  onToggle,
  ratios,
}: StyleImageGridProps) {
  const { ref, width } = useClientWidth()
  const watch = useNaturalRatios(onMeasured)
  // 量到宽度、首次排好之后才开过渡，免得格子从 0 宽长出来
  const [animated, setAnimated] = useState(false)
  useEffect(() => {
    if (width === 0 || animated) return undefined
    const frame = requestAnimationFrame(() => setAnimated(true))
    return () => cancelAnimationFrame(frame)
  }, [animated, width])

  const layout = masonryLayout(
    items.map((item) => ratios.get(item.path) ?? 1),
    width,
  )

  return (
    <div className="-mx-1.5 max-h-90 min-h-0 shrink overflow-y-auto overscroll-contain">
      <div
        aria-label="商品图"
        className={cn('relative', animated && 'transition-[height] ui-motion-m')}
        ref={ref}
        role="group"
        style={{ height: layout.height }}
      >
        {items.map((item, index) => (
          <StyleImageTile
            animated={animated}
            box={layout.boxes[index]}
            full={full}
            inserted={inserted(item.path)}
            item={item}
            key={item.path}
            measured={ratios.has(item.path)}
            onToggle={onToggle}
            watch={watch}
          />
        ))}
      </div>
    </div>
  )
}

type StyleImageTileProps = {
  item: StyleImageTileItem
  box: MasonryBox | undefined
  animated: boolean
  measured: boolean
  inserted: boolean
  full: boolean
  watch: WatchImage
  onToggle: (item: StyleImageTileItem) => void
}

function StyleImageTile({
  animated,
  box,
  full,
  inserted,
  item,
  measured,
  onToggle,
  watch,
}: StyleImageTileProps) {
  const [state, setState] = useState<'loading' | 'loaded' | 'failed'>('loading')
  const { path } = item
  const watchImage = useCallback(
    (image: HTMLImageElement | null) => {
      if (measured) return undefined
      watch(path, image)
      return () => watch(path, null)
    },
    [measured, path, watch],
  )
  const failed = state === 'failed'
  const loaded = state === 'loaded'
  const blocked = full && !inserted

  return (
    <button
      aria-label={item.name}
      aria-pressed={inserted}
      className={cn(
        'absolute flex ui-state cursor-pointer rounded-sm p-1.5 ui-focus disabled:cursor-not-allowed',
        blocked && 'opacity-40',
        animated && 'transition-[top,left,width,height] ui-motion-m',
      )}
      disabled={failed || blocked}
      onClick={() => onToggle(item)}
      // 点格子不抢走款号输入框的焦点（同 search-list 的选项）
      onPointerDown={(event) => {
        if (event.button === 0) event.preventDefault()
      }}
      style={box}
      type="button"
    >
      <span className="relative block size-full overflow-hidden rounded-xs border-[0.5px] border-border bg-surface-container">
        {failed ? (
          <MediaFallback className="absolute inset-0 px-2" compact kind="image" />
        ) : (
          <>
            <span
              aria-hidden
              className={cn(
                'absolute inset-0 bg-surface-container-low transition-opacity ui-motion-m',
                loaded ? 'opacity-0' : 'motion-safe:animate-pulse',
              )}
            />
            <img
              alt=""
              className={cn(
                'absolute inset-0 size-full object-contain transition-opacity ui-motion-m',
                loaded ? 'opacity-100' : 'opacity-0',
              )}
              onError={() => setState('failed')}
              onLoad={() => setState('loaded')}
              ref={watchImage}
              src={item.url}
            />
          </>
        )}
      </span>
      {inserted ? <CheckBadge /> : null}
    </button>
  )
}
