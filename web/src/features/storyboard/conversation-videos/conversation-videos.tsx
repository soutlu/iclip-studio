import { useRef, useState } from 'react'
import { errorMessageOf } from '@/shared/api/client'
import { cn } from '@/shared/lib/utils'
import { Button } from '@/shared/ui/button'
import { MediaLightbox, type LightboxMedia } from '@/shared/ui/media-lightbox'
import { VideoDownload, VideoSaveMenu } from '@/shared/ui/video-download'
import { VideoPlayer } from '@/shared/ui/video-player'
import { versionLabel } from '../editing/version-lineage'
import { useLiveGenerations } from '../use-live-generations'
import { useConversationVideos } from './conversation-videos.api'
import type { ConversationVideoGroup } from './video-groups'

type ConversationVideosProps = {
  conversationId: string
}

export function ConversationVideos({ conversationId }: ConversationVideosProps) {
  const query = useConversationVideos(conversationId)
  useLiveGenerations(conversationId)
  const contentRef = useRef<HTMLDivElement>(null)

  const pauseVideos = (playing?: EventTarget) => {
    contentRef.current?.querySelectorAll('video').forEach((video) => {
      if (video !== playing && !video.paused) video.pause()
    })
  }

  if (query.isPending) {
    return (
      <p className="py-3 text-body-sm text-on-surface-muted" role="status">
        正在读取视频…
      </p>
    )
  }

  return (
    <div
      className="flex min-w-0 flex-col gap-4"
      onPlayCapture={(event) => pauseVideos(event.target)}
      ref={contentRef}
    >
      {query.isError ? (
        <div className="flex flex-wrap items-center gap-2 text-body-sm text-error" role="alert">
          <p className="min-w-0 flex-1 break-words">
            {errorMessageOf(query.error, '读取视频记录失败')}
          </p>
          <Button
            loading={query.isFetching}
            onClick={() => void query.refetch()}
            size="md"
            variant="ghost"
          >
            重试
          </Button>
        </div>
      ) : null}
      {query.data?.map((group) => (
        <VideoGroup
          group={group}
          key={`${conversationId}-${group.id}`}
          onBeforeExpand={() => pauseVideos()}
        />
      ))}
      {!query.isError && query.data?.length === 0 ? (
        <p className="py-2 text-body-sm text-on-surface-muted">暂无视频产物</p>
      ) : null}
    </div>
  )
}

type VideoGroupProps = {
  group: ConversationVideoGroup
  onBeforeExpand: () => void
}

function VideoGroup({ group, onBeforeExpand }: VideoGroupProps) {
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [expanded, setExpanded] = useState<LightboxMedia | null>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const selected = group.videos.find((video) => video.id === selectedId) ?? group.videos.at(-1)
  if (selected === undefined) return null

  return (
    <section aria-label={group.label} className="flex min-w-0 flex-col gap-2">
      <div className="flex items-center gap-2">
        <h4 className="min-w-0 flex-1 text-label font-medium text-on-surface">{group.label}</h4>
        <VideoDownload
          durationMs={selected.durationMs}
          enhanceSourceId={selected.id}
          jobId={selected.id}
          url={selected.outputUrl}
          watermarkUrl={selected.watermarkOutputUrl}
        />
      </div>
      {group.videos.length > 1 ? (
        <div
          aria-label={`${group.label}版本`}
          className="flex gap-1 overflow-x-auto py-1"
          role="group"
        >
          {group.videos.toReversed().map((video) => (
            <button
              aria-label={`${group.label} ${versionLabel(video.version)}`}
              aria-pressed={video.id === selected.id}
              className={cn(
                'h-(--control-height-sm) shrink-0 ui-state cursor-pointer rounded-sm px-3 text-label ui-focus',
                video.id === selected.id
                  ? 'bg-secondary-container font-medium text-on-secondary-container'
                  : 'text-on-surface-muted',
              )}
              key={video.id}
              onClick={() => {
                videoRef.current?.pause()
                setSelectedId(video.id)
              }}
              type="button"
            >
              {versionLabel(video.version)}
            </button>
          ))}
        </div>
      ) : null}
      <VideoSaveMenu jobId={selected.id} url={selected.outputUrl}>
        <VideoPlayer
          className="h-60 rounded-sm"
          key={selected.id}
          label={`${group.label}视频`}
          onExpand={(at) => {
            onBeforeExpand()
            setExpanded({ kind: 'video', name: group.label, startAt: at, url: selected.outputUrl })
          }}
          ref={videoRef}
          src={selected.outputUrl}
        />
        <MediaLightbox
          media={expanded}
          onClose={(at) => {
            setExpanded(null)
            if (at !== undefined && videoRef.current !== null) videoRef.current.currentTime = at
          }}
        />
      </VideoSaveMenu>
    </section>
  )
}
