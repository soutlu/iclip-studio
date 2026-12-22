import { useState } from 'react'
import { aspectValueOf } from '@/shared/lib/aspect-ratio'
import { ChipGroup, FilterChip } from '@/shared/ui/chip'
import { ListEmpty } from '@/shared/ui/list-state'
import {
  DEFAULT_LIBRARY_SCOPE,
  isDefaultScope,
  useLibraryAuthorSource,
  useLibraryVideos,
  type LibraryScope,
  type LibraryVideo,
  type Orientation,
} from '../library.api'
import { cardHeightFor } from '../library-layout'
import { durationSecondsOf } from '../library-media'
import { hitShotOf, takeShotsOf } from '../library-shots'
import { focusCardOpener } from './card-focus'
import { LibraryCard } from './library-card'
import { LibraryFilters } from './library-filters'
import { LibraryList } from './library-list'
import { useLoadNextPageWhen } from './library-next-page'
import { LibraryNoMatch } from './library-no-match'
import { LibraryPageHeader } from './library-page-header'
import { useLibraryPageScroll } from './library-page-scroll'
import { LibraryPageShell } from './library-page-shell'
import { LibraryViewer } from './library-viewer'

const orientationOf = (value: string): Orientation | null =>
  value === 'portrait' || value === 'landscape' ? value : null

type LibraryRouteProps = {
  scope: LibraryScope
  onScopeChange: (next: LibraryScope) => void
  myUserName: string | null
  videoId: string | null
  onVideoChange: (id: string | null, replace: boolean) => void
  shareLinkOf: (id: string) => string
}

export function LibraryRoute({
  scope,
  onScopeChange,
  myUserName,
  videoId,
  onVideoChange,
  shareLinkOf,
}: LibraryRouteProps) {
  const { mainRef, getScrollElement } = useLibraryPageScroll()
  const videos = useLibraryVideos(scope)
  const authors = useLibraryAuthorSource()
  const loaded = videos.data?.pages.flatMap((page) => page.items) ?? []
  const total = videos.data?.pages[0]?.total ?? undefined

  const filtered = !isDefaultScope(scope)
  const clear = filtered ? () => onScopeChange(DEFAULT_LIBRARY_SCOPE) : undefined
  const mine = myUserName !== null && scope.userName === myUserName
  const heightOf = ({ face, take }: LibraryVideo, width: number) => {
    const shots = takeShotsOf(take, durationSecondsOf(face.durationMs, take))
    return cardHeightFor(width, aspectValueOf(take.aspectRatio), hitShotOf(shots, scope.q) !== null)
  }

  const [startAt, setStartAt] = useState<{ id: string; at: number } | null>(null)
  const openVideo = (id: string, at: number | null) => {
    setStartAt(at === null ? null : { at, id })
    onVideoChange(id, false)
  }
  const index = videoId === null ? -1 : loaded.findIndex((video) => video.id === videoId)
  const prevId = index > 0 ? (loaded[index - 1]?.id ?? null) : null
  const nextId = index >= 0 ? (loaded[index + 1]?.id ?? null) : null

  const atLoadedEnd = index >= 0 && index === loaded.length - 1
  useLoadNextPageWhen(videos, atLoadedEnd)

  return (
    <LibraryPageShell
      attachments={
        videoId === null ? null : (
          <LibraryViewer
            listed={index >= 0 ? loaded[index] : undefined}
            nextId={nextId}
            onAuthor={(userName) => onScopeChange({ ...scope, userName })}
            onClose={() => onVideoChange(null, true)}
            onNavigate={(id) => {
              setStartAt(null)
              onVideoChange(id, true)
            }}
            onRestoreFocus={() => focusCardOpener(mainRef.current, videoId)}
            prevId={prevId}
            shareLink={shareLinkOf(videoId)}
            startAt={startAt?.id === videoId ? startAt.at : null}
            videoId={videoId}
          />
        )
      }
      filters={
        <LibraryFilters
          mineLabel="我生成的"
          myUserName={myUserName}
          onChange={(patch) => onScopeChange({ ...scope, ...patch })}
          onClear={clear}
          scope={scope}
        >
          <ChipGroup
            aria-label="画幅"
            onValueChange={(value) =>
              onScopeChange({ ...scope, orientation: orientationOf(value) })
            }
            type="single"
            value={scope.orientation ?? ''}
          >
            <FilterChip leadingIcon="portrait" value="portrait">
              竖版
            </FilterChip>
            <FilterChip leadingIcon="landscape" value="landscape">
              横版
            </FilterChip>
          </ChipGroup>
        </LibraryFilters>
      }
      header={
        <LibraryPageHeader
          filtered={filtered}
          search={{
            label: '搜索脚本',
            onSearch: (q) => onScopeChange({ ...scope, q }),
            people: {
              onClear: () => onScopeChange({ ...scope, userName: null }),
              onPick: (userName) => onScopeChange({ ...scope, q: '', userName }),
              source: authors,
              value: mine ? null : scope.userName,
            },
            placeholder: '搜索场景、动作、镜头语言…',
            value: scope.q,
          }}
          total={total}
        />
      }
      label="资料库"
      mainRef={mainRef}
    >
      <LibraryList
        empty={
          clear === undefined ? (
            <ListEmpty>暂无成功生成的视频</ListEmpty>
          ) : (
            <LibraryNoMatch noun="视频" onClear={clear} />
          )
        }
        errorMessage="读取资料库失败"
        estimateHeight={heightOf}
        getScrollElement={getScrollElement}
        items={loaded}
        keyOf={(video) => video.id}
        query={videos}
        renderItem={(video, width) => (
          <LibraryCard
            onAuthor={(userName) => onScopeChange({ ...scope, userName })}
            onOpen={openVideo}
            q={scope.q}
            video={video}
            width={width}
          />
        )}
        shown={loaded.length}
        skeletonLabel="正在读取资料库"
        total={total}
      />
    </LibraryPageShell>
  )
}
