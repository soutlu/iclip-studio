import { Link } from '@tanstack/react-router'
import { useRef, useState } from 'react'
import { useMediaDownload } from '@/shared/api/media-download'
import { videoSnapshotUrl } from '@/shared/lib/media-url'
import { formatRelativeTime } from '@/shared/lib/relative-time'
import { cn } from '@/shared/lib/utils'
import { PublicationPanel, platformLabel, usePublicationsByDeliveries } from '@/shared/publications'
import { Button, IconButton } from '@/shared/ui/button'
import { DialogTitle } from '@/shared/ui/dialog'
import { MediaLightbox, type LightboxMedia } from '@/shared/ui/media-lightbox'
import { videoMetaText } from '@/shared/ui/media-preview'
import { PLACEHOLDER_VIDEO_RATIO } from '../library-layout'
import { filmTitleOf, type WholeFilm } from '../whole-films.api'
import { AuthorLine } from './author-avatar'
import { ViewerCloseButton, ViewerStage, ViewerVideo } from './library-viewer-stage'

const POSTER_WIDTH = 720

type WholeFilmViewerProps = {
  film: WholeFilm
  onClose: () => void
  /** 相邻两条的 id，没有就不能往那边翻。 */
  previous: string | undefined
  next: string | undefined
  onNavigate: (id: string) => void
}

/** 成片查看层：视频、这一版的文件与来源需求单，有发布记录的再显示发布情况。 */
export function WholeFilmViewer({
  film,
  onClose,
  previous,
  next,
  onNavigate,
}: WholeFilmViewerProps) {
  // 共用的 VideoDownload 绑着生成记录（下载埋点、超分菜单），交付视频不是生成记录，这里只直接下载
  const { download, downloading } = useMediaDownload()
  const [preview, setPreview] = useState<LightboxMedia | null>(null)
  const playerRef = useRef<HTMLVideoElement>(null)
  const publication = usePublicationsByDeliveries([[film.deliveryId]]).byDelivery.get(
    film.deliveryId,
  )
  const postUrl = publication?.status === 'published' ? publication.externalUrl : null
  const title = filmTitleOf(film)
  const poster = videoSnapshotUrl(film.url, POSTER_WIDTH)
  return (
    <>
      <ViewerStage label="成片播放" onClose={onClose}>
        <ViewerVideo
          fallbackRatio={PLACEHOLDER_VIDEO_RATIO}
          label={title}
          onExpand={(startAt) =>
            setPreview({ kind: 'video', name: title, poster, startAt, url: film.url })
          }
          playerRef={playerRef}
          poster={poster}
          src={film.url}
        />
      </ViewerStage>
      <section
        aria-label="成片信息"
        className="flex min-h-0 w-full flex-col bg-surface max-md:flex-auto max-md:shrink-0 md:w-80 md:shrink-0 md:border-l md:border-hairline"
      >
        {/* 发布数据较长时只滚信息区，翻页与底栏留在原处 */}
        <header className="min-h-0 overflow-x-hidden overflow-y-auto px-4 pt-4 pb-2 max-md:overflow-visible">
          <div className="flex min-w-0 items-center gap-2">
            {film.userName === null ? (
              <p className="py-1 text-body-sm text-on-surface-variant">
                未知作者 · {formatRelativeTime(film.deliveredAt)}
              </p>
            ) : (
              <div className="-ml-1 inline-flex max-w-full items-center gap-2.5 py-1 pr-3 pl-1">
                <AuthorLine at={film.deliveredAt} author={film.userName} />
              </div>
            )}
            <ViewerCloseButton onClose={onClose} />
          </div>
          {/* 需求单标题用下划线连成一长串，没有可折行的位置，按字符折 */}
          <DialogTitle className="mt-3 text-title-lg font-semibold break-all">{title}</DialogTitle>
          <p className="mt-1 text-body-sm break-all text-on-surface-variant tabular-nums">
            V{film.version} · {film.fileName} · {videoMetaText(film.durationMs, film.sizeBytes)}
          </p>
          <p className="mt-3 flex gap-3 text-body-sm">
            <span className="text-on-surface-variant">来源</span>
            <Link
              className="text-on-surface underline decoration-hairline underline-offset-4 ui-focus hover:decoration-on-surface"
              search={{ task: film.taskId }}
              to="/tasks"
            >
              需求单 #{film.taskNumber}
            </Link>
          </p>
          {publication === undefined ? null : (
            <div className="mt-4 border-t border-hairline pt-4">
              <PublicationPanel publication={publication} />
            </div>
          )}
        </header>
        <div className="mt-auto flex justify-between gap-2 px-4 pt-6 pb-3">
          <Button
            size="md"
            variant="ghost"
            disabled={previous === undefined}
            onClick={() => {
              if (previous !== undefined) onNavigate(previous)
            }}
          >
            上一条
          </Button>
          <Button
            size="md"
            variant="ghost"
            disabled={next === undefined}
            onClick={() => {
              if (next !== undefined) onNavigate(next)
            }}
          >
            下一条
          </Button>
        </div>
        <footer className="flex shrink-0 items-center gap-2 border-t border-hairline bg-surface px-4 py-3 max-md:sticky max-md:bottom-0 max-md:pb-[calc(12px+env(safe-area-inset-bottom))]">
          {publication === undefined || postUrl === null ? null : (
            <Button
              className="min-w-0 flex-1"
              leadingIcon="external"
              onClick={() => window.open(postUrl, '_blank', 'noopener,noreferrer')}
              variant="outlined"
            >
              在 {platformLabel(publication)} 打开
            </Button>
          )}
          <IconButton
            aria-busy={downloading}
            className={cn('ml-auto shrink-0', downloading && '[&>svg]:animate-spin')}
            disabled={downloading}
            label={downloading ? '正在准备下载…' : '下载视频'}
            name={downloading ? 'loading' : 'download'}
            // 存成交付时的文件名，不用地址里的上传编号
            onClick={() => void download(film.url, film.fileName, film.fileName)}
            size="lg"
            variant="outlined"
          />
        </footer>
      </section>
      <MediaLightbox
        media={preview}
        onClose={(startAt) => {
          setPreview(null)
          if (startAt !== undefined && playerRef.current !== null)
            playerRef.current.currentTime = startAt
        }}
      />
    </>
  )
}
