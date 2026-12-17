import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react'
import { errorMessageOf } from '@/shared/api/client'
import { MEDIA_IMAGE_ACCEPT, uploadMediaFile } from '@/shared/api/media-upload'
import { Icon } from '@/shared/icons'
import { imageThumbnailUrl } from '@/shared/lib/media-url'
import { cn } from '@/shared/lib/utils'
import {
  catalogReadError,
  colorOptionsOf,
  importCatalogImage,
  StyleColorSwatches,
  StyleImageGrid,
  useCatalogImages,
  type StyleImageTileItem,
} from '@/shared/style-images'
import { Button } from '@/shared/ui/button'
import { MediaLightbox, type LightboxMedia } from '@/shared/ui/media-lightbox'
import { PopupRoot, PopupSurface, PopupTrigger } from '@/shared/ui/popup'
import { MAX_PRODUCT_IMAGES } from '../task-form'

const TILE = 'relative size-14 shrink-0 overflow-hidden rounded-sm'

type TaskProductImagesProps = {
  /** 产品图地址（本系统地址），按顺序；第一张是封面。 */
  value: readonly string[]
  onChange: (urls: string[]) => void
  /** 该款的款号（已去空格转大写）；为空时不能从商品图里选。 */
  styleNo: string
  /** 读屏用的名字，如「第 1 款商品的产品图」。 */
  label: string
  disabled?: boolean
  /** 有图正在上传或转存时为真；调用方据此暂缓保存，免得丢图。 */
  onBusyChange?: (busy: boolean) => void
}

/**
 * 一款商品的产品图：一排小方图加一个添加入口，最多 16 张。添加可以从电脑上传，也可以从该款商品图里勾选
 * （勾选的转存为本系统地址）；点图放大，可移除。
 */
export function TaskProductImages({
  disabled = false,
  label,
  onBusyChange,
  onChange,
  styleNo,
  value,
}: TaskProductImagesProps) {
  // 上传和转存是异步的，回来时要接在最新的一组后面，不能用点下去那一刻的 value
  const latestRef = useRef({ onChange, value })
  useEffect(() => {
    latestRef.current = { onChange, value }
  }, [onChange, value])
  const inputRef = useRef<HTMLInputElement>(null)
  const [open, setOpen] = useState(false)
  const [importing, setImporting] = useState<ReadonlyMap<string, true>>(() => new Map())
  const [imported, setImported] = useState<ReadonlyMap<string, string>>(() => new Map())
  const [uploading, setUploading] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [preview, setPreview] = useState<LightboxMedia | null>(null)
  const inFlight = importing.size + uploading
  const room = MAX_PRODUCT_IMAGES - value.length - inFlight

  const reportBusy = useEffectEvent((busy: boolean) => onBusyChange?.(busy))
  useEffect(() => reportBusy(inFlight > 0), [inFlight])

  const commit = (next: string[]) => {
    latestRef.current = { ...latestRef.current, value: next }
    latestRef.current.onChange(next)
  }
  const append = (url: string) => {
    const current = latestRef.current.value
    if (current.includes(url) || current.length >= MAX_PRODUCT_IMAGES) return
    commit([...current, url])
  }
  const remove = (url: string) => commit(latestRef.current.value.filter((each) => each !== url))
  const addError = (line: string) => setError((prev) => (prev === null ? line : `${prev}；${line}`))

  // 请求立即发出，结果按添加的先后接上：第一张是封面，不能由哪张先回来决定
  const queueRef = useRef<Promise<void>>(Promise.resolve())
  const enqueue = (
    request: Promise<string>,
    onFail: (cause: unknown) => void,
    onSettled: () => void,
  ) => {
    queueRef.current = queueRef.current.then(() => request.then(append, onFail).finally(onSettled))
  }

  const insertedUrl = (path: string) => {
    const url = imported.get(path)
    return url !== undefined && value.includes(url) ? url : undefined
  }

  const toggle = (item: StyleImageTileItem) => {
    if (importing.has(item.path)) return
    const url = insertedUrl(item.path)
    if (url !== undefined) {
      remove(url)
      return
    }
    if (room <= 0) {
      setError(`每款最多 ${MAX_PRODUCT_IMAGES} 张产品图`)
      return
    }
    setError(null)
    setImporting((prev) => new Map(prev).set(item.path, true))
    enqueue(
      importCatalogImage(styleNo, item.path).then((saved) => {
        setImported((prev) => new Map(prev).set(item.path, saved))
        return saved
      }),
      (cause) => addError(errorMessageOf(cause, '商品图转存失败')),
      () =>
        setImporting((prev) => {
          const next = new Map(prev)
          next.delete(item.path)
          return next
        }),
    )
  }

  const upload = (files: readonly File[]) => {
    if (files.length === 0) return
    if (files.length > room) {
      setError(`每款最多 ${MAX_PRODUCT_IMAGES} 张产品图，还可添加 ${Math.max(room, 0)} 张`)
      return
    }
    setError(null)
    setUploading((count) => count + files.length)
    for (const file of files) {
      enqueue(
        uploadMediaFile(file, 'image').then((uploaded) => uploaded.url),
        (cause) => addError(`${file.name}：${errorMessageOf(cause, '上传失败')}`),
        () => setUploading((count) => count - 1),
      )
    }
  }

  const inserted = (path: string) => importing.has(path) || insertedUrl(path) !== undefined

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div aria-label={label} className="flex flex-wrap gap-2" role="group">
        {value.map((url, index) => (
          <div className={cn(TILE, 'border-[0.5px] border-border bg-surface-container')} key={url}>
            <button
              aria-label={`查看${label} ${index + 1}`}
              className="block size-full cursor-zoom-in ui-focus ui-focus-inline"
              onClick={() => setPreview({ kind: 'image', name: `${label} ${index + 1}`, url })}
              type="button"
            >
              <img
                alt=""
                className="size-full object-cover"
                draggable={false}
                src={imageThumbnailUrl(url, 'resize,m_fill,w_112,h_112/format,webp')}
              />
            </button>
            {disabled ? null : (
              <button
                aria-label={`移除${label} ${index + 1}`}
                className="absolute top-0 right-0 grid size-6 cursor-pointer place-items-center ui-focus ui-focus-inline"
                onClick={() => remove(url)}
                type="button"
              >
                <span className="grid size-4 place-items-center rounded-full border border-border bg-surface text-on-surface">
                  <Icon decorative name="close" size="xs" />
                </span>
              </button>
            )}
          </div>
        ))}
        {Array.from({ length: inFlight }, (_, index) => (
          <span
            className={cn(TILE, 'grid place-items-center bg-surface-container-low')}
            key={`busy-${index}`}
          >
            <Icon
              className="animate-spin text-on-surface-variant"
              label="正在添加图片"
              name="loading"
            />
          </span>
        ))}
        {disabled ? null : (
          <PopupRoot onOpenChange={setOpen} open={open}>
            <PopupTrigger asChild>
              <button
                aria-label={`添加${label}`}
                className={cn(
                  TILE,
                  'grid ui-state cursor-pointer place-items-center border border-dashed border-outline-variant text-on-surface-variant ui-focus disabled:cursor-not-allowed disabled:text-disabled-text',
                )}
                disabled={room <= 0}
                type="button"
              >
                <Icon decorative name="add" size="md" />
              </button>
            </PopupTrigger>
            <PopupSurface
              align="start"
              aria-label={`添加${label}`}
              className="flex max-h-(--radix-popover-content-available-height) w-90 max-w-[calc(100vw-32px)] flex-col gap-2 p-2 text-on-surface"
              collisionPadding={12}
              sideOffset={6}
            >
              <CatalogImageChooser inserted={inserted} onToggle={toggle} styleNo={styleNo} />
              <div className="shrink-0">
                <div className="mx-1.5 mb-1 h-px bg-outline-variant" role="presentation" />
                <button
                  className="flex h-9 w-full ui-state cursor-pointer items-center gap-2 rounded-sm px-2.5 text-body-sm text-on-surface ui-focus"
                  onClick={() => {
                    setOpen(false)
                    inputRef.current?.click()
                  }}
                  type="button"
                >
                  <Icon decorative name="add-file" size="sm" />
                  从电脑上传
                </button>
              </div>
            </PopupSurface>
          </PopupRoot>
        )}
      </div>
      <input
        accept={MEDIA_IMAGE_ACCEPT}
        aria-label={`上传${label}`}
        className="hidden"
        multiple
        onChange={(event) => {
          const files = [...(event.target.files ?? [])]
          event.target.value = ''
          upload(files)
        }}
        ref={inputRef}
        type="file"
      />
      {error === null ? null : (
        <p className="text-caption break-all text-error" role="alert">
          {error}
        </p>
      )}
      <MediaLightbox media={preview} onClose={() => setPreview(null)} />
    </div>
  )
}

type CatalogImageChooserProps = {
  styleNo: string
  inserted: (path: string) => boolean
  onToggle: (item: StyleImageTileItem) => void
}

/** 该款的商品图：多色时先按颜色分，点图加入或移出产品图。 */
function CatalogImageChooser({ inserted, onToggle, styleNo }: CatalogImageChooserProps) {
  const query = useCatalogImages(styleNo === '' ? null : styleNo)
  const [color, setColor] = useState<string | null>(null)
  const [ratios, setRatios] = useState<ReadonlyMap<string, number>>(() => new Map())
  const rememberRatios = useCallback(
    (found: ReadonlyMap<string, number>) => setRatios((prev) => new Map([...prev, ...found])),
    [],
  )

  if (styleNo === '') {
    return (
      <p className="px-3 py-5 text-center text-body-sm text-on-surface-variant" role="status">
        填写款号后可从该款商品图里选
      </p>
    )
  }
  if (query.isPending) {
    return (
      <p className="px-3 py-5 text-center text-body-sm text-on-surface-variant" role="status">
        正在读取商品图…
      </p>
    )
  }
  if (query.isError) {
    return (
      <div className="px-3 py-5 text-center">
        <p className="text-body-sm text-error" role="alert">
          {catalogReadError(query.error)}
        </p>
        <Button className="mt-2" onClick={() => void query.refetch()} size="md" variant="tonal">
          重试
        </Button>
      </div>
    )
  }
  const colors = colorOptionsOf(query.data)
  const shown =
    color !== null && colors.some((option) => option.color === color) ? color : colors[0]?.color
  const items = query.data.flatMap((image, index): StyleImageTileItem[] =>
    colors.length < 2 || image.colorName === shown
      ? [{ name: `${styleNo}-${index + 1}`, path: image.path, url: image.url }]
      : [],
  )
  if (items.length === 0) {
    return (
      <p className="px-3 py-5 text-center text-body-sm text-on-surface-variant" role="status">
        暂无该款号的商品图
      </p>
    )
  }
  return (
    <>
      {colors.length < 2 || shown === undefined ? null : (
        <StyleColorSwatches onValueChange={setColor} options={colors} value={shown} />
      )}
      <StyleImageGrid
        inserted={inserted}
        items={items}
        onMeasured={rememberRatios}
        onToggle={onToggle}
        ratios={ratios}
      />
    </>
  )
}
