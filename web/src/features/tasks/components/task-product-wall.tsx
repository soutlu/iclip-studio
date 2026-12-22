import type { RefObject } from 'react'
import { MEDIA_IMAGE_ACCEPT } from '@/shared/api/media-upload'
import { Icon, type IconName } from '@/shared/icons'
import { imageThumbnailUrl } from '@/shared/lib/media-url'
import { TooltipContent, TooltipRoot, TooltipTrigger } from '@/shared/ui/tooltip'

/** 一张产品图的方格。 */
export const TILE = 'relative aspect-square overflow-hidden rounded-md'
/** 图上的小按钮组：悬停或键盘聚焦时出现；触屏和窄屏上常驻。面板里的素材、弹窗里的产品图与参考视频共用。 */
export const REVEAL =
  'opacity-0 transition-opacity ui-motion-s group-focus-within:opacity-100 group-hover:opacity-100 touch:opacity-100 max-sm:opacity-100'

/** 「品牌全名 · CT 编码」；两样都没有时不显示，只有一样就只显示那一样。 */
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
  multiple = true,
  onFiles,
}: {
  accept?: string
  multiple?: boolean
  fileRef: RefObject<HTMLInputElement | null>
  /** 读屏名是「上传」加上它。 */
  label: string
  /** 取消选择时不调。 */
  onFiles: (files: File[]) => void
}) {
  return (
    <input
      accept={accept}
      aria-label={`上传${label}`}
      className="hidden"
      multiple={multiple}
      onChange={(event) => {
        const files = [...(event.target.files ?? [])]
        event.target.value = ''
        if (files.length > 0) onFiles(files)
      }}
      ref={fileRef}
      type="file"
    />
  )
}

/** 点了放大看的产品图，铺满所在的格子。 */
export function ZoomImage({
  label,
  onView,
  url,
}: {
  label: string
  onView: () => void
  url: string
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
        src={imageThumbnailUrl(url, 'resize,m_fill,w_160,h_160/format,webp')}
      />
    </button>
  )
}

/** 默认封面：低饱和、半透明，左下角小字「默认」。 */
export function FallbackCover({ url }: { url: string }) {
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
