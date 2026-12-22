import { useEffect, useRef, useState } from 'react'
import { IconButton } from '@/shared/ui/button'
import { MediaGallery, type LightboxGallery, type LightboxMedia } from '@/shared/ui/media-lightbox'
import { VideoPlayer } from '@/shared/ui/video-player'
import type { PanelViewer } from './use-panel-viewer'

// 竖屏视频按这个高度收窄；卡片随内容定高，不能用视口单位
const VIDEO_MAX_HEIGHT = 480

export function InlineViewer({ viewer }: { viewer: PanelViewer }) {
  const { close, media } = viewer
  if (media === null) return null
  return media.kind === 'gallery' ? (
    <InlineGallery gallery={media} key={media.images[media.start]?.url} onClose={close} />
  ) : (
    <InlineVideo key={media.url} media={media} onClose={close} />
  )
}

function InlineGallery({ gallery, onClose }: { gallery: LightboxGallery; onClose: () => void }) {
  const [index, setIndex] = useState(gallery.start)
  return (
    <MediaGallery
      className="rounded-md bg-surface-container-low p-3 text-on-surface"
      closeLabel="收起"
      images={gallery.images}
      index={index}
      name={gallery.name}
      onClose={onClose}
      onIndexChange={setIndex}
      stageClassName="mx-auto aspect-square w-full max-w-md"
    />
  )
}

function InlineVideo({ media, onClose }: { media: LightboxMedia; onClose: () => void }) {
  const rootRef = useRef<HTMLDivElement>(null)
  const [ratio, setRatio] = useState(16 / 9)
  useEffect(() => {
    void rootRef.current?.scrollIntoView({ block: 'nearest' })
  }, [])
  return (
    <div className="flex flex-col gap-2 rounded-md bg-surface-container-low p-3" ref={rootRef}>
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-label text-on-surface-variant">{media.name}</span>
        <IconButton label="收起" name="close" onClick={onClose} size="xs" />
      </div>
      <VideoPlayer
        autoPlay
        className="mx-auto max-w-full"
        label={media.name}
        onLoadedMetadata={({ currentTarget: { videoHeight, videoWidth } }) => {
          if (videoWidth > 0 && videoHeight > 0) setRatio(videoWidth / videoHeight)
        }}
        poster={media.poster}
        src={media.url}
        style={{ aspectRatio: ratio, width: `min(100%, ${VIDEO_MAX_HEIGHT * ratio}px)` }}
      />
    </div>
  )
}
