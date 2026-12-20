import { useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { MEDIA_IMAGE_ACCEPT } from '@/shared/api/media-upload'
import { Icon, type IconName } from '@/shared/icons'
import { imageThumbnailUrl } from '@/shared/lib/media-url'
import { cn } from '@/shared/lib/utils'
import { IconButton } from '@/shared/ui/button'
import { useFileDropTarget } from '@/shared/ui/file-drop'
import { MediaLightbox, type LightboxMedia } from '@/shared/ui/media-lightbox'
import { PopupAnchor, PopupRoot, PopupSurface, PopupTrigger } from '@/shared/ui/popup'
import { TooltipContent, TooltipRoot, TooltipTrigger } from '@/shared/ui/tooltip'
import type { ProductImageSlot } from './use-product-image-queue'

/** 一张产品图的方格；面板里的图廊与图墙共用。 */
export const TILE = 'relative aspect-square overflow-hidden rounded-md'
const DASHED =
  'border border-dashed border-outline-variant text-on-surface-muted ui-state cursor-pointer ui-focus hover:border-outline hover:text-on-surface'
/** 图上的小按钮组：悬停或键盘聚焦时出现；触屏和窄屏上常驻。弹窗里的产品图、参考视频共用。 */
export const REVEAL =
  'opacity-0 transition-opacity ui-motion-s group-focus-within:opacity-100 group-hover:opacity-100 touch:opacity-100 max-sm:opacity-100'

type WallEdit = {
  slot: ProductImageSlot
  onChange: (urls: string[]) => void
  /** 选图弹层上方的选图面板；底部的「从电脑上传」由图墙给。 */
  picker: ReactNode
  /** 弹层每次打开时调（回到当前款的款号）。 */
  onPickerOpen: () => void
  /** 给了就在右上角有「清空」。 */
  onClear?: (() => void) | undefined
}

type ProductWallProps = {
  /** 读屏用的名字，如「第 1 款商品的产品图」。 */
  label: string
  urls: readonly string[]
  /** 这一款没有产品图时降权显示的默认封面。 */
  fallbackUrl: string | null
  /** 右侧上方：品牌与 CT、颜色。 */
  details: ReactNode
  /** 不给就是只读。 */
  edit?: WallEdit | undefined
}

/**
 * 一款商品的图墙：左侧大图是第一张（封面），右侧上方是颜色，下方是其余附图和一个虚线「+」。没有图时只有左侧一个
 * 大的「+」；有默认封面时左侧显示它的降权样子，点它同样是添加。点图放大；可编辑时能拖入图片文件直接上传。
 */
export function ProductWall({ details, edit, fallbackUrl, label, urls }: ProductWallProps) {
  const [preview, setPreview] = useState<LightboxMedia | null>(null)
  const [open, setOpen] = useState(false)
  const [anchor, setAnchor] = useState<CSSProperties | undefined>(undefined)
  const wallRef = useRef<HTMLDivElement>(null)
  const addRef = useRef<HTMLButtonElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const slot = edit?.slot
  const drop = useFileDropTarget({
    blocked: slot === undefined || slot.full,
    onDirectory: (files) => slot?.upload(files),
    onFiles: (files) => slot?.upload(files),
  })

  const [cover, ...rest] = urls
  const view = (url: string, index: number) =>
    setPreview({ kind: 'image', name: `${label} ${index + 1}`, url })
  const removeAt = (index: number) => edit?.onChange(urls.filter((_, at) => at !== index))
  const makeFirst = (index: number) => {
    const url = urls[index]
    if (url !== undefined) edit?.onChange([url, ...urls.filter((_, at) => at !== index)])
  }

  // 弹层定位点在打开那一刻钉在「+」的位置：第一张图进来后「+」会从左侧挪到右侧，弹层不跟着跳
  const changeOpen = (next: boolean) => {
    const wall = wallRef.current?.getBoundingClientRect()
    const add = addRef.current?.getBoundingClientRect()
    if (next && wall !== undefined && add !== undefined) {
      setAnchor({
        height: add.height,
        left: add.left - wall.left,
        top: add.top - wall.top,
        width: add.width,
      })
      edit?.onPickerOpen()
    }
    setOpen(next)
  }

  const addTrigger = (content: ReactNode, className: string) => (
    <PopupTrigger asChild>
      <button aria-label={`添加${label}`} className={className} ref={addRef} type="button">
        {content}
      </button>
    </PopupTrigger>
  )

  const hero =
    cover !== undefined ? (
      <div className={cn(TILE, 'group size-full rounded-lg border border-hairline bg-card')}>
        <ZoomImage label={`查看${label} 1`} onView={() => view(cover, 0)} url={cover} wide />
        {edit === undefined ? null : (
          <div className={cn('absolute top-1.5 right-1.5', REVEAL)}>
            <OverlayButton icon="close" label={`移除${label} 1`} onClick={() => removeAt(0)} />
          </div>
        )}
      </div>
    ) : fallbackUrl !== null && edit !== undefined ? (
      addTrigger(
        <FallbackCover url={fallbackUrl} withAdd />,
        cn(TILE, DASHED, 'block size-full rounded-lg'),
      )
    ) : fallbackUrl !== null ? (
      <button
        aria-label={`查看${label.replace(/的产品图$/, '')}的默认封面`}
        className={cn(
          TILE,
          'block size-full cursor-zoom-in rounded-lg border border-dashed border-outline-variant ui-focus',
        )}
        onClick={() => setPreview({ kind: 'image', name: '默认封面', url: fallbackUrl })}
        type="button"
      >
        <FallbackCover url={fallbackUrl} withAdd={false} />
      </button>
    ) : edit !== undefined ? (
      addTrigger(
        <Icon decorative name="add" size="lg" />,
        cn(TILE, DASHED, 'grid size-full place-items-center rounded-lg'),
      )
    ) : (
      <div
        className={cn(
          TILE,
          'grid size-full place-items-center rounded-lg border border-hairline bg-surface-container-low text-outline-variant',
        )}
      >
        <Icon decorative name="image" size="lg" />
      </div>
    )

  const inFlight = slot?.inFlight ?? 0
  const showAdd = edit !== undefined && cover !== undefined && slot?.full === false
  const tiles = rest.length > 0 || inFlight > 0 || showAdd

  return (
    <PopupRoot onOpenChange={changeOpen} open={open}>
      <div
        aria-label={label}
        className={cn(
          'relative flex flex-col gap-2 rounded-xl border border-hairline bg-surface p-3 ui-motion-s',
          drop.dragOver && 'border-outline bg-state-hover',
        )}
        ref={wallRef}
        role="group"
        {...(edit === undefined ? {} : drop.dragHandlers)}
      >
        <div className="grid items-start gap-3 sm:grid-cols-[minmax(136px,184px)_minmax(0,1fr)]">
          <div className="aspect-square w-full max-sm:max-w-50">{hero}</div>
          <div className="flex min-w-0 flex-col gap-2.5">
            <div className="flex min-w-0 items-start gap-2">
              <div className="flex min-w-0 flex-1 flex-col gap-2">{details}</div>
              {edit?.onClear === undefined || urls.length === 0 ? null : (
                <IconButton
                  className="-mt-0.5 -mr-0.5"
                  label={`清空${label}`}
                  name="delete"
                  onClick={edit.onClear}
                  size="sm"
                  tooltip="清空本款产品图"
                />
              )}
            </div>
            {tiles ? (
              <ul className="grid grid-cols-[repeat(auto-fill,minmax(64px,1fr))] gap-2">
                {rest.map((url, offset) => {
                  const index = offset + 1
                  return (
                    <li className={cn(TILE, 'group border border-hairline bg-card')} key={url}>
                      <ZoomImage
                        label={`查看${label} ${index + 1}`}
                        onView={() => view(url, index)}
                        url={url}
                      />
                      {edit === undefined ? null : (
                        <div className={cn('absolute top-1 right-1 flex gap-1', REVEAL)}>
                          <OverlayButton
                            icon="make-default"
                            label={`将${label} ${index + 1} 设为首图`}
                            onClick={() => makeFirst(index)}
                            tooltip="设为首图"
                          />
                          <OverlayButton
                            icon="close"
                            label={`移除${label} ${index + 1}`}
                            onClick={() => removeAt(index)}
                          />
                        </div>
                      )}
                    </li>
                  )
                })}
                {Array.from({ length: inFlight }, (_, index) => (
                  <li
                    className={cn(TILE, 'grid place-items-center bg-surface-container-low')}
                    key={`busy-${index}`}
                  >
                    <Icon
                      className="animate-spin text-on-surface-variant"
                      label="正在添加图片"
                      name="loading"
                    />
                  </li>
                ))}
                {showAdd ? (
                  <li className={TILE}>
                    {addTrigger(
                      <Icon decorative name="add" size="md" />,
                      cn(DASHED, 'grid size-full place-items-center rounded-md'),
                    )}
                  </li>
                ) : null}
              </ul>
            ) : null}
          </div>
        </div>
        {slot?.error == null ? null : (
          <p className="text-caption break-all text-error" role="alert">
            {slot.error}
          </p>
        )}
        {/* 必须排在「+」之后：Radix 发现自定锚点后会把「+」去掉自带锚点重挂一次，锚点的 ref 要晚于它生效，否则弹层锚在已卸下的旧节点上 */}
        <PopupAnchor className="pointer-events-none absolute" style={anchor} />
      </div>
      {edit === undefined ? null : (
        <>
          <PopupSurface
            align="start"
            aria-label={`添加${label}`}
            className="flex max-h-(--radix-popover-content-available-height) w-90 max-w-[calc(100vw-32px)] flex-col gap-2 p-2 text-on-surface"
            collisionPadding={12}
            sideOffset={6}
          >
            {edit.picker}
            <div className="shrink-0">
              <div className="mx-1.5 mb-1 h-px bg-outline-variant" role="presentation" />
              <button
                className="flex h-9 w-full ui-state cursor-pointer items-center gap-2 rounded-sm px-2.5 text-body-sm text-on-surface ui-focus disabled:cursor-not-allowed disabled:text-disabled-text"
                disabled={edit.slot.full}
                onClick={() => {
                  setOpen(false)
                  fileRef.current?.click()
                }}
                type="button"
              >
                <Icon decorative name="upload" size="sm" />
                从电脑上传
              </button>
            </div>
          </PopupSurface>
          <FileInput fileRef={fileRef} label={label} onFiles={(files) => slot?.upload(files)} />
        </>
      )}
      <MediaLightbox media={preview} onClose={() => setPreview(null)} />
    </PopupRoot>
  )
}

/** 图墙右侧最上方的「品牌全名 · CT 编码」；两样都没有时不显示，只有一样就只显示那一样。 */
export function ProductFacts({
  brandName,
  ctCode,
}: {
  brandName: string | null | undefined
  ctCode: string | null | undefined
}) {
  const parts = [brandName, ctCode].filter(
    (part): part is string => part !== null && part !== undefined && part !== '',
  )
  if (parts.length === 0) return null
  const line = parts.join(' · ')
  return (
    <p className="truncate text-body-sm text-on-surface-variant" title={line}>
      {line}
    </p>
  )
}

/** 藏起来的选文件框，由别的按钮点开；`accept` 缺省是图片。 */
export function FileInput({
  accept = MEDIA_IMAGE_ACCEPT,
  fileRef,
  label,
  onFiles,
}: {
  accept?: string
  fileRef: RefObject<HTMLInputElement | null>
  /** 读屏名是「上传」加上它。 */
  label: string
  onFiles: (files: File[]) => void
}) {
  return (
    <input
      accept={accept}
      aria-label={`上传${label}`}
      className="hidden"
      multiple
      onChange={(event) => {
        const files = [...(event.target.files ?? [])]
        event.target.value = ''
        onFiles(files)
      }}
      ref={fileRef}
      type="file"
    />
  )
}

/** 点了放大看的产品图，铺满所在的格子；`wide` 时取大一档的缩略图。面板里的图廊与图墙共用。 */
export function ZoomImage({
  label,
  onView,
  url,
  wide = false,
}: {
  label: string
  onView: () => void
  url: string
  wide?: boolean
}) {
  return (
    <button
      aria-label={label}
      className="block size-full cursor-zoom-in ui-focus ui-focus-inline"
      onClick={onView}
      type="button"
    >
      <img
        alt=""
        className="size-full object-cover"
        draggable={false}
        src={imageThumbnailUrl(
          url,
          wide ? 'resize,m_fill,w_400,h_400/format,webp' : 'resize,m_fill,w_160,h_160/format,webp',
        )}
      />
    </button>
  )
}

/** 默认封面：低饱和、半透明，左下角小字「默认」；可添加时中间一个「+」。 */
export function FallbackCover({ url, withAdd }: { url: string; withAdd: boolean }) {
  return (
    <span className="relative block size-full">
      <img
        alt=""
        className="size-full object-cover opacity-60 saturate-50"
        draggable={false}
        src={imageThumbnailUrl(url, 'resize,m_fill,w_400,h_400/format,webp')}
      />
      <span className="absolute bottom-1.5 left-1.5 rounded-xs bg-surface px-1.5 text-caption text-on-surface-muted">
        默认
      </span>
      {withAdd ? (
        <span className="absolute inset-0 grid place-items-center">
          <span className="grid size-9 place-items-center rounded-full bg-surface text-on-surface shadow-[var(--shadow-1)]">
            <Icon decorative name="add" size="md" />
          </span>
        </span>
      ) : null}
    </span>
  )
}

/** 压在图上的小方按钮（设为首图、移除）；给了 `tooltip` 就带提示。 */
export function OverlayButton({
  icon,
  label,
  onClick,
  tooltip,
}: {
  icon: IconName
  label: string
  onClick: () => void
  tooltip?: string
}) {
  const button = (
    <button
      aria-label={label}
      className="grid size-6 cursor-pointer place-items-center rounded-sm bg-scrim/60 text-on-scrim ui-focus ui-motion-s hover:bg-scrim/80"
      onClick={onClick}
      type="button"
    >
      <Icon decorative name={icon} size="xs" />
    </button>
  )
  if (tooltip === undefined) return button
  return (
    <TooltipRoot>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent>{tooltip}</TooltipContent>
    </TooltipRoot>
  )
}
