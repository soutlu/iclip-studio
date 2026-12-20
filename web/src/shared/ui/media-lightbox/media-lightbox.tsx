import { Dialog as DialogPrimitive } from 'radix-ui'
import { useRef, useState } from 'react'
import { Icon } from '@/shared/icons'
import { useOpenerFocus } from '@/shared/ui/dialog'
import { refuseFileDropProps } from '@/shared/ui/file-drop'
import { VIDEO_PLAYER_SELECTOR, VideoPlayer } from '@/shared/ui/video-player'
import { type GalleryImage, MediaGallery } from './media-gallery'

export type LightboxMedia = {
  kind: 'image' | 'video'
  url: string
  name: string
  startAt?: number | undefined
  poster?: string | undefined
}

/** 一组图片：从第 `start` 张（从 0 数）开始看，可在组内前后切换。 */
export type LightboxGallery = {
  kind: 'gallery'
  name: string
  images: readonly GalleryImage[]
  start: number
}

type MediaLightboxProps = {
  media: LightboxMedia | LightboxGallery | null
  onClose: (currentTime?: number) => void
}

export function MediaLightbox({ media, onClose }: MediaLightboxProps) {
  const closeRef = useRef<HTMLButtonElement | null>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const opener = useOpenerFocus()
  return (
    <DialogPrimitive.Root
      open={media !== null}
      onOpenChange={(open) => {
        if (!open) onClose(videoRef.current?.currentTime)
      }}
    >
      {media === null ? null : (
        <DialogPrimitive.Portal>
          <DialogPrimitive.Content
            aria-describedby={undefined}
            className="media-lightbox layer-popup fixed inset-0 grid animate-in place-items-center p-6 duration-(--dur-m) fade-in"
            onOpenAutoFocus={(event) => {
              opener.remember()
              event.preventDefault()
              // 一组图片时由浏览区自己接住焦点
              if (media.kind === 'gallery') return
              const player = videoRef.current?.closest<HTMLElement>(VIDEO_PLAYER_SELECTOR)
              if (player) player.focus({ focusVisible: false })
              else closeRef.current?.focus()
            }}
            onCloseAutoFocus={opener.restore}
            {...refuseFileDropProps}
          >
            <DialogPrimitive.Title className="sr-only">{media.name}</DialogPrimitive.Title>
            {media.kind === 'gallery' ? (
              <GalleryBody
                gallery={media}
                key={`${media.name}:${media.start}`}
                onClose={() => onClose()}
              />
            ) : (
              <>
                <DialogPrimitive.Close
                  aria-label="关闭预览"
                  className="absolute inset-0 cursor-zoom-out"
                  type="button"
                />
                {media.kind === 'video' ? (
                  <VideoPlayer
                    autoPlay
                    className="animate-in duration-(--dur-m) zoom-in-95"
                    label={media.name}
                    poster={media.poster}
                    ref={videoRef}
                    src={media.url}
                    startAt={media.startAt}
                    videoClassName="media-lightbox-media size-auto"
                  />
                ) : (
                  <img
                    alt={media.name}
                    className="media-lightbox-media relative animate-in duration-(--dur-m) zoom-in-95"
                    src={media.url}
                  />
                )}
                <DialogPrimitive.Close
                  aria-label="关闭"
                  className="absolute top-4 right-6 grid size-(--control-height-md) cursor-pointer place-items-center rounded-full text-on-scrim ui-focus ui-motion-s hover:opacity-70"
                  ref={closeRef}
                  type="button"
                >
                  <Icon decorative name="close" size="lg" />
                </DialogPrimitive.Close>
              </>
            )}
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      )}
    </DialogPrimitive.Root>
  )
}

/**
 * 放大层里的一组图片：切到第几张只在这次打开期间有效。
 * 标题与缩略图条铺在整个遮罩上，再叠一层遮罩压暗底下的页面，文字和缩略图才看得清。
 */
function GalleryBody({ gallery, onClose }: { gallery: LightboxGallery; onClose: () => void }) {
  const [index, setIndex] = useState(gallery.start)
  return (
    <MediaGallery
      className="absolute inset-0 animate-in bg-scrim/60 p-6 text-on-scrim duration-(--dur-m) fade-in"
      closeLabel="关闭"
      images={gallery.images}
      index={index}
      name={gallery.name}
      onClose={onClose}
      onIndexChange={setIndex}
      stageClassName="min-h-0 w-full flex-1"
    />
  )
}
