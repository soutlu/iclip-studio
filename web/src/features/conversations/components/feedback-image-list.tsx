import { useState } from 'react'
import { Icon } from '@/shared/icons'
import { type LightboxMedia, MediaLightbox } from '@/shared/ui/media-lightbox'
import type { FeedbackImage } from './use-feedback-images'

type FeedbackImageListProps = {
  images: readonly FeedbackImage[]
  onRemove: (image: FeedbackImage) => void
}

/** 反馈里已添加的图片：点开放大，悬停出现移除。 */
export function FeedbackImageList({ images, onRemove }: FeedbackImageListProps) {
  const [viewing, setViewing] = useState<LightboxMedia | null>(null)
  return (
    <>
      <ul aria-label="已添加的图片" className="flex flex-wrap gap-2">
        {images.map((image, index) => {
          const name = `图片 ${index + 1}`
          return (
            <li
              className="group/image relative size-16 overflow-hidden rounded-md border border-hairline bg-card"
              key={image.key}
            >
              <button
                aria-label={`查看${name}`}
                className="block size-full cursor-zoom-in ui-focus ui-focus-inline"
                onClick={() => setViewing({ kind: 'image', name, url: image.previewUrl })}
                type="button"
              >
                <img
                  alt=""
                  className="size-full object-cover"
                  draggable={false}
                  src={image.previewUrl}
                />
              </button>
              {image.uploadId === null ? (
                <span className="pointer-events-none absolute inset-0 grid place-items-center bg-scrim/50 text-on-scrim">
                  <Icon
                    className="animate-spin"
                    label={`正在上传${name}`}
                    name="loading"
                    size="sm"
                  />
                </span>
              ) : null}
              <button
                aria-label={`移除${name}`}
                className="absolute top-1 right-1 grid size-6 cursor-pointer place-items-center rounded-sm bg-scrim/60 text-on-scrim opacity-0 ui-focus ui-motion-s group-focus-within/image:opacity-100 group-hover/image:opacity-100 hover:bg-scrim/80 touch:opacity-100"
                onClick={() => onRemove(image)}
                type="button"
              >
                <Icon decorative name="close" size="xs" />
              </button>
            </li>
          )
        })}
      </ul>
      <MediaLightbox media={viewing} onClose={() => setViewing(null)} />
    </>
  )
}
