import { Link } from '@tanstack/react-router'
import { useRef, useState } from 'react'
import { useMediaDownload } from '@/shared/api/media-download'
import { videoSnapshotUrl } from '@/shared/lib/media-url'
import { PublicationPanel, platformLabel, usePublicationsByDeliveries } from '@/shared/publications'
import { Button } from '@/shared/ui/button'
import { MediaLightbox, type LightboxMedia } from '@/shared/ui/media-lightbox'
import { videoMetaText } from '@/shared/ui/media-preview'
import { PLACEHOLDER_VIDEO_RATIO } from '../library-layout'
import { filmTitleOf, multipleText, type WholeFilm } from '../whole-films.api'
import { WINDOW_LINK_CLASS, WindowHead, WindowPanes, WindowVideo } from './library-window'
import { useVideoMeasure } from './use-video-measure'

const POSTER_WIDTH = 720

type WholeFilmViewerProps = {
  film: WholeFilm
  onAuthor: (userName: string) => void
}

/** 成片与爆款素材的详情：视频、这一版的文件与来源需求单，发布过的再显示发布情况与播放数据。 */
export function WholeFilmViewer({ film, onAuthor }: WholeFilmViewerProps) {
  // 共用的 VideoDownload 绑着生成记录（下载埋点、超分菜单），交付视频不是生成记录，这里只直接下载
  const { download, downloading } = useMediaDownload()
  const [preview, setPreview] = useState<LightboxMedia | null>(null)
  const playerRef = useRef<HTMLVideoElement>(null)
  const { onMeasured, ratio, seconds } = useVideoMeasure(film.url, PLACEHOLDER_VIDEO_RATIO)
  const publication = usePublicationsByDeliveries([[film.deliveryId]]).byDelivery.get(
    film.deliveryId,
  )
  const postUrl = publication?.status === 'published' ? publication.externalUrl : null
  const multiple = film.performance?.multiple ?? null
  const title = filmTitleOf(film)
  const poster = videoSnapshotUrl(film.url, POSTER_WIDTH)
  const durationMs = film.durationMs ?? (seconds === null ? null : seconds * 1000)
  return (
    <>
      <WindowPanes
        actions={
          <>
            <Button
              aria-busy={downloading}
              disabled={downloading}
              leadingIcon="download"
              loading={downloading}
              // 存成交付时的文件名，不用地址里的上传编号
              onClick={() => void download(film.url, film.fileName, film.fileName)}
              size="md"
              variant="inverted"
            >
              {downloading ? '正在准备下载…' : '下载视频'}
            </Button>
            {publication === undefined || postUrl === null ? null : (
              <Button
                leadingIcon="external"
                onClick={() => window.open(postUrl, '_blank', 'noopener,noreferrer')}
                size="md"
                variant="tonal"
              >
                在 {platformLabel(publication)} 打开
              </Button>
            )}
          </>
        }
        body={
          publication === undefined ? undefined : (
            <PublicationPanel
              note={multiple === null ? undefined : `播放是账号平时的 ${multipleText(multiple)}`}
              publication={publication}
            />
          )
        }
        // 只有状态和文案时放右侧会空出一大片
        bodyUnderWide={publication?.metrics === null}
        contentKey={`${publication?.id}:${publication?.status}`}
        head={
          <WindowHead
            at={film.deliveredAt}
            author={film.userName}
            facts={[videoMetaText(durationMs, film.sizeBytes), `V${film.version}`]}
            itemNoun="成片"
            onAuthor={onAuthor}
            source={
              <Link className={WINDOW_LINK_CLASS} search={{ task: film.taskId }} to="/tasks">
                需求单 #{film.taskNumber}
              </Link>
            }
            title={title}
          >
            <p className="mt-1 truncate text-body-sm text-on-surface-faint" title={film.fileName}>
              {film.fileName}
            </p>
          </WindowHead>
        }
        ratio={ratio}
        screens={
          <WindowVideo
            autoPlay
            label={title}
            onExpand={(startAt) =>
              setPreview({ kind: 'video', name: title, poster, startAt, url: film.url })
            }
            onMeasured={onMeasured}
            playerRef={playerRef}
            poster={poster}
            src={film.url}
          />
        }
      />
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
