import { Link, useNavigate } from '@tanstack/react-router'
import { useRef, useState } from 'react'
import { errorMessageOf } from '@/shared/api/client'
import { aspectValueOf } from '@/shared/lib/aspect-ratio'
import { copyText } from '@/shared/lib/clipboard'
import { videoSnapshotUrl } from '@/shared/lib/media-url'
import { Button, IconButton } from '@/shared/ui/button'
import { useCopyFeedback } from '@/shared/ui/copy-feedback'
import { MediaLightbox, type LightboxMedia } from '@/shared/ui/media-lightbox'
import { MenuItem, MenuRoot, MenuSurface, MenuTrigger } from '@/shared/ui/menu'
import { toast } from '@/shared/ui/toast'
import { TooltipContent, TooltipRoot, TooltipTrigger } from '@/shared/ui/tooltip'
import { VideoDownload, VideoSaveMenu } from '@/shared/ui/video-download'
import { useLibraryVideo, type LibraryVideo, type LibraryVideoDetail } from '../library.api'
import { cardTitleOf, durationSecondsOf, formatSecond, versionsOf } from '../library-media'
import { LibraryScript } from './library-script'
import { LibraryVersionSwitch, LibraryVersionSwitchSkeleton } from './library-version-switch'
import {
  LibraryWindow,
  WINDOW_LINK_CLASS,
  WindowHead,
  WindowPanes,
  WindowPending,
  WindowVideo,
} from './library-window'
import { useVideoMeasure } from './use-video-measure'

const SEEK_NUDGE_S = 0.05

type LibraryViewerProps = {
  videoId: string
  listed: LibraryVideo | undefined
  startAt: number | null
  prevId: string | null
  nextId: string | null
  shareLink: string
  onNavigate: (id: string) => void
  onClose: () => void
  onAuthor: (userName: string) => void
  onRestoreFocus: () => boolean
}

/** 成片素材的详情。 */
export function LibraryViewer({
  videoId,
  listed,
  startAt,
  prevId,
  nextId,
  shareLink,
  onNavigate,
  onClose,
  onAuthor,
  onRestoreFocus,
}: LibraryViewerProps) {
  const detail = useLibraryVideo(videoId)
  const video = detail.data?.video ?? listed

  return (
    <LibraryWindow
      cardId={videoId}
      nextId={nextId}
      onClose={onClose}
      onNavigate={onNavigate}
      onRestoreFocus={onRestoreFocus}
      previousId={prevId}
    >
      {video === undefined ? (
        <WindowPending
          error={detail.isError ? errorMessageOf(detail.error, '读取该视频失败') : null}
          onRetry={() => void detail.refetch()}
          title="资料库详情"
        />
      ) : (
        <ViewerBody
          detail={detail.data}
          detailError={
            detail.isError ? errorMessageOf(detail.error, '读取该视频的全部版本失败') : null
          }
          key={videoId}
          onAuthor={onAuthor}
          onRetry={() => void detail.refetch()}
          shareLink={shareLink}
          startAt={startAt}
          video={video}
        />
      )}
    </LibraryWindow>
  )
}

type ViewerBodyProps = {
  video: LibraryVideo
  detail: LibraryVideoDetail | undefined
  detailError: string | null
  startAt: number | null
  shareLink: string
  onAuthor: (userName: string) => void
  onRetry: () => void
}

function ViewerBody({
  video,
  detail,
  detailError,
  startAt,
  shareLink,
  onAuthor,
  onRetry,
}: ViewerBodyProps) {
  const playerRef = useRef<HTMLVideoElement>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [preview, setPreview] = useState<LightboxMedia | null>(null)
  const { copied, copy } = useCopyFeedback()

  const groups = detail?.groups ?? [
    { shotIndex: null, versions: [{ ...video.face, take: video.take }] },
  ]
  const wanted = selectedId ?? video.face.jobId
  const group =
    groups.find((item) => item.versions.some((entry) => entry.jobId === wanted)) ?? groups[0]
  const versions = group === undefined ? [] : versionsOf(group)
  const version = versions.find((item) => item.jobId === wanted) ?? versions.at(-1)
  const { onMeasured, ratio } = useVideoMeasure(
    version?.outputUrl ?? '',
    aspectValueOf(version?.take.aspectRatio ?? null),
  )
  if (group === undefined || version === undefined) return null

  const { take } = version
  const title = cardTitleOf(video)
  const seconds = durationSecondsOf(version.durationMs, take)
  const poster = videoSnapshotUrl(version.outputUrl, 720)
  const seek = (at: number) => {
    const player = playerRef.current
    if (player === null) return
    player.currentTime = at + SEEK_NUDGE_S
    void player.play().catch(() => undefined)
  }

  return (
    <>
      <WindowPanes
        actions={
          <>
            <MakeSameButton canMakeSame={detail?.canMakeSame ?? null} cardId={video.id} />
            <IconButton
              label={copied ? '已复制' : '复制提示词'}
              name={copied ? 'check' : 'copy'}
              onClick={() => void copy(take.prompt)}
              size="md"
            />
            <VideoDownload
              durationMs={seconds === null ? null : seconds * 1000}
              enhanceSourceId={version.jobId}
              iconSize="md"
              iconVariant="standard"
              jobId={version.jobId}
              url={version.outputUrl}
              watermarkUrl={version.watermarkOutputUrl}
            />
            <MoreMenu
              conversationId={video.canOpenConversation ? video.conversationId : null}
              shareLink={shareLink}
            />
          </>
        }
        body={
          <LibraryScript
            key={version.jobId}
            onPreviewImage={setPreview}
            onSeek={seek}
            playerRef={playerRef}
            seconds={seconds}
            take={take}
            videoUrl={version.outputUrl}
          />
        }
        contentKey={`${version.jobId}:${detail === undefined}:${detailError === null}`}
        head={
          <WindowHead
            at={version.finishedAt}
            author={version.userName}
            facts={[
              take.model,
              take.aspectRatio,
              take.resolution,
              seconds === null ? null : `${formatSecond(seconds)} 秒`,
              take.generateAudio === null ? null : take.generateAudio ? '生成音频' : '不生成音频',
            ]}
            itemNoun="视频"
            onAuthor={onAuthor}
            source={
              video.canOpenConversation && video.conversationId !== null ? (
                <Link
                  className={WINDOW_LINK_CLASS}
                  params={{ conversationId: video.conversationId }}
                  to="/c/$conversationId"
                >
                  来源任务
                </Link>
              ) : undefined
            }
            title={title}
          >
            {detail !== undefined ? (
              <LibraryVersionSwitch
                group={group}
                groups={detail.groups}
                onSelect={setSelectedId}
                version={version}
                versions={versions}
              />
            ) : detailError === null ? (
              <LibraryVersionSwitchSkeleton versionCount={video.versionCount} />
            ) : (
              <p className="mt-3 flex items-center gap-2 text-body-sm text-error" role="alert">
                {detailError}
                <Button onClick={onRetry} size="compact" variant="ghost">
                  重试
                </Button>
              </p>
            )}
          </WindowHead>
        }
        ratio={ratio}
        screens={
          <VideoSaveMenu jobId={version.jobId} url={version.outputUrl}>
            <WindowVideo
              autoPlay
              key={version.jobId}
              label={title}
              onExpand={(at) =>
                setPreview({
                  kind: 'video',
                  name: title,
                  poster,
                  startAt: at,
                  url: version.outputUrl,
                })
              }
              onMeasured={onMeasured}
              playerRef={playerRef}
              poster={poster}
              src={version.outputUrl}
              startAt={selectedId === null && startAt !== null ? startAt + SEEK_NUDGE_S : undefined}
            />
          </VideoSaveMenu>
        }
      />
      <VideoSaveMenu
        disabled={preview?.kind !== 'video'}
        jobId={version.jobId}
        url={version.outputUrl}
      >
        <MediaLightbox
          media={preview}
          onClose={(at) => {
            setPreview(null)
            if (at !== undefined && playerRef.current !== null) playerRef.current.currentTime = at
          }}
        />
      </VideoSaveMenu>
    </>
  )
}

function MakeSameButton({ cardId, canMakeSame }: { cardId: string; canMakeSame: boolean | null }) {
  const navigate = useNavigate()
  const [hint, setHint] = useState(false)
  if (canMakeSame === true) {
    return (
      <Button
        leadingIcon="edit-image"
        onClick={() => void navigate({ search: { same: cardId }, to: '/' })}
        size="md"
        variant="inverted"
      >
        做同款
      </Button>
    )
  }
  const button = (
    <Button aria-disabled="true" leadingIcon="edit-image" size="md" variant="inverted">
      做同款
    </Button>
  )
  if (canMakeSame === null) return button
  return (
    <TooltipRoot onOpenChange={setHint} open={hint}>
      <TooltipTrigger
        asChild
        onClick={(event) => {
          event.preventDefault()
          setHint(true)
        }}
      >
        {button}
      </TooltipTrigger>
      <TooltipContent side="top">该视频没有可用的制作文件，无法做同款</TooltipContent>
    </TooltipRoot>
  )
}

function MoreMenu({
  conversationId,
  shareLink,
}: {
  conversationId: string | null
  shareLink: string
}) {
  const navigate = useNavigate()
  const copyLink = async () => {
    try {
      await copyText(shareLink)
      toast.success('已复制链接')
    } catch {
      toast.error('复制失败，请重试')
    }
  }
  return (
    <MenuRoot>
      <MenuTrigger asChild>
        <IconButton label="更多操作" name="more" size="md" />
      </MenuTrigger>
      <MenuSurface align="end" side="top">
        <MenuItem icon="copy" onSelect={() => void copyLink()}>
          复制链接
        </MenuItem>
        {conversationId === null ? null : (
          <MenuItem
            icon="external"
            onSelect={() => void navigate({ params: { conversationId }, to: '/c/$conversationId' })}
          >
            打开来源任务
          </MenuItem>
        )}
      </MenuSurface>
    </MenuRoot>
  )
}
