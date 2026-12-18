import { useCallback, useRef, useState } from 'react'
import { Icon } from '@/shared/icons'
import { cn } from '@/shared/lib/utils'
import {
  colorOptionsOf,
  StyleColorFilter,
  StyleImageResults,
  useCatalogImages,
  type StyleImageTileItem,
} from '@/shared/style-images'
import { Button } from '@/shared/ui/button'
import { useFileDropTarget } from '@/shared/ui/file-drop'
import { MediaLightbox, type LightboxMedia } from '@/shared/ui/media-lightbox'
import { PopupRoot, PopupSurface, PopupTrigger } from '@/shared/ui/popup'
import { sameColor } from '../task-form'
import { EntrySlot, MediaField, UploadEntry } from './task-media-field'
import { FileInput, OverlayButton, REVEAL, TILE, ZoomImage } from './task-product-wall'
import type { ProductImageSlot } from './use-product-image-queue'

type ProductImagesFieldProps = {
  /** 读屏用的名字，如「第 1 款商品的产品图」。 */
  label: string
  /** 这一款的款号（已转大写）；没填为空串。 */
  styleNo: string
  urls: readonly string[]
  slot: ProductImageSlot
  onChange: (urls: string[]) => void
}

/**
 * 弹窗里一款商品的产品图：左边是已选的图（第一张是首图，可设为首图、移除、点开放大），右边是「上传图片」与
 * 「图库选图」。图库选图按这一款的款号列商品图，多个颜色时可按颜色多选筛；点图转存后加入，再点移出。
 */
export function ProductImagesField({
  label,
  onChange,
  slot,
  styleNo,
  urls,
}: ProductImagesFieldProps) {
  const [preview, setPreview] = useState<LightboxMedia | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const drop = useFileDropTarget({
    blocked: slot.full,
    onDirectory: slot.upload,
    onFiles: slot.upload,
  })
  const removeAt = (index: number) => onChange(urls.filter((_, at) => at !== index))
  const makeFirst = (index: number) => {
    const url = urls[index]
    if (url !== undefined) onChange([url, ...urls.filter((_, at) => at !== index)])
  }

  const tiles = [
    ...urls.map((url, index) => (
      <li className={cn(TILE, 'group size-20 shrink-0 border border-hairline bg-card')} key={url}>
        <ZoomImage
          label={`查看${label} ${index + 1}`}
          onView={() => setPreview({ kind: 'image', name: `${label} ${index + 1}`, url })}
          url={url}
        />
        {index === 0 && urls.length > 1 ? (
          <span className="library-card-badge pointer-events-none absolute bottom-1 left-1 px-1">
            <Icon label="首图" name="make-default" size="xs" />
          </span>
        ) : null}
        <div className={cn('absolute top-1 right-1 flex gap-1', REVEAL)}>
          {index === 0 ? null : (
            <OverlayButton
              icon="make-default"
              label={`将${label} ${index + 1} 设为首图`}
              onClick={() => makeFirst(index)}
              tooltip="设为首图"
            />
          )}
          <OverlayButton
            icon="close"
            label={`移除${label} ${index + 1}`}
            onClick={() => removeAt(index)}
          />
        </div>
      </li>
    )),
    ...Array.from({ length: slot.inFlight }, (_, index) => (
      <li
        className={cn(TILE, 'grid size-20 shrink-0 place-items-center bg-surface-container-low')}
        key={`busy-${index}`}
      >
        <Icon
          className="animate-spin text-on-surface-variant"
          label="正在添加图片"
          name="loading"
        />
      </li>
    )),
  ]

  return (
    <>
      <MediaField
        drop={drop}
        entries={
          <>
            <UploadEntry
              disabled={slot.full}
              icon="image"
              label="上传图片"
              onClick={() => fileRef.current?.click()}
            />
            <EntrySlot>
              <CatalogPicker label={label} slot={slot} styleNo={styleNo} />
            </EntrySlot>
          </>
        }
        errors={slot.error === null ? [] : [slot.error]}
        label={label}
        tiles={tiles}
      />
      <FileInput fileRef={fileRef} label={label} onFiles={slot.upload} />
      <MediaLightbox media={preview} onClose={() => setPreview(null)} />
    </>
  )
}

type CatalogPickerProps = {
  label: string
  styleNo: string
  slot: ProductImageSlot
}

/** 「图库选图」与它的弹层。筛选的颜色和量到的图片比例在弹层关了之后还留着。 */
function CatalogPicker({ label, slot, styleNo }: CatalogPickerProps) {
  const [colors, setColors] = useState<string[]>([])
  const [ratios, setRatios] = useState<ReadonlyMap<string, number>>(() => new Map())
  const remember = useCallback(
    (found: ReadonlyMap<string, number>) => setRatios((prev) => new Map([...prev, ...found])),
    [],
  )
  const query = useCatalogImages(styleNo === '' ? null : styleNo)
  const images = query.data ?? []
  const options = colorOptionsOf(images)
  // 换过款号后，之前选的颜色可能已不在这一款里
  const chosen = colors.filter((color) => options.some((option) => sameColor(option.color, color)))
  const items = images.flatMap((image, index): StyleImageTileItem[] =>
    chosen.length === 0 || chosen.some((color) => sameColor(color, image.colorName))
      ? [{ name: `${styleNo}-${index + 1}`, path: image.path, url: image.url }]
      : [],
  )

  return (
    <PopupRoot>
      <PopupTrigger asChild>
        <Button
          className="max-w-full data-[state=open]:bg-state-active"
          leadingIcon="search"
          size="md"
          trailingIcon="dropdown"
          variant="ghost"
        >
          图库选图
        </Button>
      </PopupTrigger>
      <PopupSurface
        align="end"
        aria-label={`从图库选${label}`}
        className="flex max-h-(--radix-popover-content-available-height) w-90 max-w-[calc(100vw-32px)] flex-col gap-2 p-2 text-on-surface"
        collisionPadding={12}
        sideOffset={6}
      >
        {styleNo === '' ? (
          <p className="px-3 py-6 text-center text-body-sm text-on-surface-variant" role="status">
            填写款号后可从图库选图
          </p>
        ) : (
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
              <StyleColorFilter onValueChange={setColors} options={options} value={chosen} />
            )}
            <StyleImageResults
              full={slot.full}
              items={items}
              onMeasured={remember}
              onRetry={() => void query.refetch()}
              onToggle={(item) => slot.toggleCatalog(item.path, styleNo)}
              query={query}
              ratios={ratios}
              selected={slot.selected}
            />
          </>
        )}
      </PopupSurface>
    </PopupRoot>
  )
}
