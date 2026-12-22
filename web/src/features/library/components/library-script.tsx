import type { RefObject } from 'react'
import { imageThumbnailUrl } from '@/shared/lib/media-url'
import type { LightboxMedia } from '@/shared/ui/media-lightbox'
import type { LibraryTake } from '../library.api'
import { promptSegmentsOf } from '../library-media'
import { takeShotsOf } from '../library-shots'
import { ShotList } from './library-shot-list'

function PromptText({ text, take }: { text: string; take: LibraryTake }) {
  return promptSegmentsOf(text, take.referenceImageUrls).map((segment) =>
    segment.kind === 'text' ? (
      <span key={segment.start}>{segment.text}</span>
    ) : (
      <span
        className="mx-0.5 inline-flex h-5 items-center gap-1 rounded-xs bg-surface-container px-1.5 align-middle text-caption text-on-surface-variant"
        key={segment.start}
      >
        <img
          alt=""
          className="h-4 rounded-xs object-contain"
          src={imageThumbnailUrl(segment.url, 'resize,l_80')}
        />
        图{segment.number}
      </span>
    ),
  )
}

const PROSE_CLASS = 'text-ui text-pretty break-words whitespace-pre-wrap text-on-surface-variant'

type LibraryScriptProps = {
  take: LibraryTake
  videoUrl: string
  seconds: number | null
  playerRef: RefObject<HTMLVideoElement | null>
  onSeek: (seconds: number) => void
  onPreviewImage: (media: LightboxMedia) => void
}

/** 成片素材的正文：参考图、全局设定与逐镜脚本；不是分镜写的，只有一整段提示词。 */
export function LibraryScript({
  take,
  videoUrl,
  seconds,
  playerRef,
  onSeek,
  onPreviewImage,
}: LibraryScriptProps) {
  const { script } = take
  return (
    <div className="grid gap-4">
      {take.referenceImageUrls.length === 0 ? null : (
        <ul aria-label="参考图" className="flex flex-wrap gap-2">
          {take.referenceImageUrls.map((url, order) => (
            <li key={url}>
              <button
                aria-label={`查看参考图 ${order + 1}`}
                className="relative block size-18 cursor-zoom-in overflow-hidden rounded-sm bg-surface-container ui-focus"
                onClick={() => onPreviewImage({ kind: 'image', name: `参考图 ${order + 1}`, url })}
                type="button"
              >
                <img
                  alt=""
                  className="size-full object-contain"
                  loading="lazy"
                  src={imageThumbnailUrl(url, 'resize,l_160')}
                />
                <span className="library-card-badge absolute top-1 left-1">图{order + 1}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {script === null ? (
        <section aria-label="提示词">
          <p className={PROSE_CLASS}>
            <PromptText take={take} text={take.prompt} />
          </p>
          <p className="mt-3 text-body-sm text-on-surface-faint">纯文本，没有分镜结构</p>
        </section>
      ) : (
        <>
          <section aria-label="全局设定">
            <p className={PROSE_CLASS}>
              <PromptText take={take} text={script.globalSettings} />
            </p>
          </section>
          <section aria-label="分镜">
            <ShotList
              onSeek={onSeek}
              playerRef={playerRef}
              shots={takeShotsOf(take, seconds).map((shot, order) => ({
                ...shot,
                description: <PromptText take={take} text={script.timeline[order]?.prompt ?? ''} />,
              }))}
              videoUrl={videoUrl}
            />
          </section>
        </>
      )}
    </div>
  )
}
