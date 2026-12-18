import { useEffect, useState } from 'react'
import { cn } from '@/shared/lib/utils'
import { IconButton } from '@/shared/ui/button'
import { MediaLightbox } from '@/shared/ui/media-lightbox'
import type { Task } from '../tasks.api'
import { ProductImagePicker } from './task-product-picker'
import { ProductTab, ProductTabList } from './task-product-tabs'
import { FallbackCover, ProductFacts, ProductWall, TILE, ZoomImage } from './task-product-wall'
import { usePickerMemory } from './use-picker-memory'
import type { ProductImageEditing } from './use-product-image-drafts'

type TaskProduct = Task['products'][number]

const imagesLabel = (position: number) => `第 ${position + 1} 款商品的产品图`

// 后端的 coverUrl 在有产品图时就是第一张；只有这一款本来没有产品图时它才是系统取的默认封面
const fallbackOf = (product: TaskProduct) =>
  product.imageUrls.length === 0 ? product.coverUrl : null

// 一排最多四格，多出来的张数叠在第四格上
const SHOWN = 4

type TaskPanelProductsProps = {
  task: Task
  /** 给了（进行中单的制作人）就能切到编辑，改动先只存在前端；否则只读。 */
  editing: ProductImageEditing | null
  /** 当前款，从 0 起；需求信息里的商品一行跟着它。 */
  position: number
  onPositionChange: (position: number) => void
}

/**
 * 面板里的需求商品：多款时上方是款号切换，下面是当前款的产品图，一排最多四张方图，超出的叠「+N」，只有一张时
 * 放大显示。制作人点右上角「编辑产品图」切到图墙，加图、移除、设为首图、清空本款，规则同前。
 */
export function TaskPanelProducts({
  editing,
  onPositionChange,
  position,
  task,
}: TaskPanelProductsProps) {
  const [editMode, setEditMode] = useState(false)
  const imagesOf = (at: number) => editing?.imagesOf(at) ?? task.products[at]?.imageUrls ?? []
  const product = task.products[position]
  const urls = imagesOf(position)
  const edit = editMode && editing !== null

  return (
    <section aria-label="需求商品" className="flex min-w-0 flex-col gap-3">
      <div className="flex min-h-(--control-height-sm) items-center gap-2">
        <h3 className="text-body font-semibold text-on-surface">需求商品</h3>
        <span className="text-label text-on-surface-muted tabular-nums">{urls.length} 张图</span>
        {editing === null ? null : (
          <IconButton
            aria-pressed={editMode}
            className={cn('ml-auto', editMode && 'bg-state-active')}
            label="编辑产品图"
            name="edit-image"
            onClick={() => setEditMode((value) => !value)}
            size="sm"
          />
        )}
      </div>
      {task.products.length > 1 || edit ? (
        <ProductTabList label="需求商品款号">
          {task.products.map((each, at) => (
            <ProductTab
              active={at === position}
              count={imagesOf(at).length}
              index={at}
              key={each.styleNo}
              onSelect={() => onPositionChange(at)}
              styleNo={each.styleNo}
              thumbUrl={imagesOf(at)[0] ?? fallbackOf(each)}
            />
          ))}
        </ProductTabList>
      ) : null}
      {product === undefined ? null : edit ? (
        <ProducerWall editing={editing} key={position} position={position} product={product} />
      ) : (
        <ProductGallery
          fallbackUrl={urls.length > 0 ? null : fallbackOf(product)}
          key={position}
          label={imagesLabel(position)}
          urls={urls}
        />
      )}
    </section>
  )
}

/**
 * 当前款的产品图：点图放大看，放大后按左右方向键在这一款的图之间切换（共用放大层没有翻页按钮）。没有产品图时
 * 显示降权的默认封面或占位。
 */
function ProductGallery({
  fallbackUrl,
  label,
  urls,
}: {
  label: string
  urls: readonly string[]
  fallbackUrl: string | null
}) {
  const [viewing, setViewing] = useState<number | null>(null)
  const [fallbackOpen, setFallbackOpen] = useState(false)
  const count = urls.length
  useEffect(() => {
    if (viewing === null || count < 2) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
      event.preventDefault()
      const step = event.key === 'ArrowLeft' ? -1 : 1
      setViewing((at) => (at === null ? at : (at + step + count) % count))
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [count, viewing])

  if (count === 0) {
    return (
      <div className="grid grid-cols-2 gap-2 @lg/panel:grid-cols-4">
        {fallbackUrl === null ? (
          <div
            className={cn(
              TILE,
              'grid place-items-center border border-hairline bg-surface-container-lowest text-on-surface-muted',
            )}
          >
            <span className="text-label">暂无产品图</span>
          </div>
        ) : (
          <button
            aria-label={`查看${label.replace(/的产品图$/, '')}的默认封面`}
            className={cn(
              TILE,
              'block cursor-zoom-in border border-dashed border-outline-variant ui-focus',
            )}
            onClick={() => setFallbackOpen(true)}
            type="button"
          >
            <FallbackCover url={fallbackUrl} withAdd={false} />
          </button>
        )}
        <MediaLightbox
          media={
            fallbackOpen && fallbackUrl !== null
              ? { kind: 'image', name: '默认封面', url: fallbackUrl }
              : null
          }
          onClose={() => setFallbackOpen(false)}
        />
      </div>
    )
  }

  const extra = count - SHOWN
  const current = viewing === null ? undefined : urls[viewing]
  return (
    <>
      <ul
        aria-label={label}
        className={cn('grid gap-2', count <= 2 ? 'grid-cols-2' : 'grid-cols-4')}
      >
        {urls.slice(0, SHOWN).map((url, index) => {
          const more = index === SHOWN - 1 && extra > 0
          return (
            <li className={cn(TILE, 'border border-hairline bg-card')} key={url}>
              <ZoomImage
                label={`查看${label} ${index + 1}${more ? `，另有 ${extra} 张` : ''}`}
                onView={() => setViewing(index)}
                url={url}
                wide={count <= 2}
              />
              {more ? (
                <span
                  aria-hidden
                  className="pointer-events-none absolute inset-0 grid place-items-center bg-scrim/60 text-title font-semibold text-on-scrim tabular-nums"
                >
                  +{extra}
                </span>
              ) : null}
            </li>
          )
        })}
      </ul>
      <MediaLightbox
        media={
          viewing === null || current === undefined
            ? null
            : { kind: 'image', name: `${label} ${viewing + 1}`, url: current }
        }
        onClose={() => setViewing(null)}
      />
    </>
  )
}

/** 图墙右侧：「品牌 · CT」，有颜色时下面一个静态的颜色小标签（颜色选填，没填就不显示）。 */
function ProductDetails({ product }: { product: TaskProduct }) {
  const color = product.color.trim()
  return (
    <>
      <ProductFacts brandName={product.brand?.name} ctName={product.ct?.name} />
      {color === '' ? null : (
        <span className="inline-flex h-(--control-height-sm) items-center self-start rounded-full border border-chip-border px-3 text-body-sm text-on-surface-variant">
          {color}
        </span>
      )}
    </>
  )
}

type ProducerWallProps = {
  editing: ProductImageEditing
  position: number
  product: TaskProduct
}

function ProducerWall({ editing, position, product }: ProducerWallProps) {
  const picker = usePickerMemory()
  const slot = editing.slot(position)
  const urls = editing.imagesOf(position)
  return (
    <ProductWall
      details={<ProductDetails product={product} />}
      edit={{
        onChange: (next) => editing.change(position, next),
        onClear: () => editing.change(position, []),
        onPickerOpen: () => picker.reset(product.styleNo, product.color),
        picker: <ProductImagePicker picker={picker} slot={slot} />,
        slot,
      }}
      fallbackUrl={urls.length > 0 ? null : fallbackOf(product)}
      label={imagesLabel(position)}
      urls={urls}
    />
  )
}
