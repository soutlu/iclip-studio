import type { ReactNode } from 'react'
import { errorMessageOf } from '@/shared/api/client'
import { Icon } from '@/shared/icons'
import {
  compactCount,
  countText,
  platformLabel,
  usePublicationsByDeliveries,
  type Publication,
} from '@/shared/publications'
import { Button } from '@/shared/ui/button'
import { DialogTitle } from '@/shared/ui/dialog'
import { ListEmpty, ListError, ListPending } from '@/shared/ui/list-state'
import { isDefaultScope } from '../library.api'
import { placeholderCardHeightFor } from '../library-layout'
import {
  filmTitleOf,
  useLibraryWholeFilms,
  useWholeFilmAuthorSource,
  type WholeFilmCard,
  type WholeFilmScope,
} from '../whole-films.api'
import { CardByline } from './card-byline'
import { focusCardOpener } from './card-focus'
import { LibraryFilters } from './library-filters'
import { LibraryList } from './library-list'
import { useLoadNextPageWhen } from './library-next-page'
import { LibraryPageHeader } from './library-page-header'
import { useLibraryPageScroll } from './library-page-scroll'
import { LibraryPageShell } from './library-page-shell'
import { LibraryViewerFrame } from './library-viewer-frame'
import { PlaceholderRatioCard } from './placeholder-ratio-card'
import { WholeFilmViewer } from './whole-film-viewer'

type Props = {
  tabs: ReactNode
  scope: WholeFilmScope
  onScopeChange: (scope: WholeFilmScope) => void
  myUserName: string | null
  filmId: string | null
  onFilmChange: (id: string | null, replace: boolean) => void
}

export function WholeFilmsRoute({
  tabs,
  scope,
  onScopeChange,
  myUserName,
  filmId,
  onFilmChange,
}: Props) {
  const { mainRef, getScrollElement } = useLibraryPageScroll()
  const query = useLibraryWholeFilms(scope)
  const authors = useWholeFilmAuthorSource()
  const loaded = query.data?.pages.flatMap((page) => page.items) ?? []
  // 每页的交付卡一次取齐发布记录，页数增加时只补新的一页。只有验收通过的版本能发布，而验收通过的
  // 一定是最新一版，所以每张卡只取 face 那一版的
  const publications = usePublicationsByDeliveries(
    query.data?.pages.map((page) =>
      page.items.flatMap((film) => (film.source === 'delivery' ? [film.face.deliveryId] : [])),
    ) ?? [],
  ).byDelivery
  const total = query.data?.pages[0]?.total ?? undefined
  const selected = loaded.find((film) => film.id === filmId)
  const filtered = !isDefaultScope(scope)
  const index = selected === undefined ? -1 : loaded.indexOf(selected)
  const needsPage = filmId !== null && (selected === undefined || index === loaded.length - 1)
  useLoadNextPageWhen(query, needsPage)

  const close = () => onFilmChange(null, true)
  return (
    <LibraryPageShell
      label="资料库"
      mainRef={mainRef}
      header={
        <LibraryPageHeader
          search={{
            label: '搜索成片',
            placeholder: '搜索标题或文件名…',
            value: scope.q,
            onSearch: (q) => onScopeChange({ ...scope, q }),
          }}
          tabs={tabs}
        />
      }
      filters={
        <LibraryFilters
          authors={authors}
          myUserName={myUserName}
          scope={scope}
          onChange={onScopeChange}
          trailing={total === undefined ? undefined : `${filtered ? '找到' : '共'} ${total} 条`}
        />
      }
      attachments={
        filmId === null ? null : (
          <LibraryViewerFrame
            onClose={close}
            onRestoreFocus={() => focusCardOpener(mainRef.current, filmId)}
          >
            {selected === undefined ? (
              <div className="flex flex-1 flex-col items-center justify-center p-6">
                <DialogTitle className="sr-only">成片详情</DialogTitle>
                {query.isError ? (
                  <ListError
                    message={errorMessageOf(query.error, '读取成片失败')}
                    onRetry={() => void query.refetch()}
                  />
                ) : query.isPending || query.hasNextPage ? (
                  <ListPending label="正在读取成片…" />
                ) : (
                  <ListEmpty>该成片不在当前筛选范围内，无法显示；请关闭详情后清除筛选</ListEmpty>
                )}
                <Button onClick={close} variant="ghost">
                  关闭
                </Button>
              </div>
            ) : (
              <WholeFilmViewer
                key={selected.id}
                film={selected}
                publications={publications}
                onClose={close}
                previous={loaded[index - 1]?.id}
                next={loaded[index + 1]?.id}
                onNavigate={(id) => onFilmChange(id, true)}
              />
            )}
          </LibraryViewerFrame>
        )
      }
    >
      <LibraryList
        query={query}
        getScrollElement={getScrollElement}
        skeletonLabel="正在读取成片"
        errorMessage="读取成片失败"
        empty={
          <ListEmpty>
            {filtered
              ? '暂无匹配的成片，请更换关键词或清除筛选'
              : '暂无成片。在任务的 final-cut 编辑器中导出，或在需求单交付视频后，会显示在这里'}
          </ListEmpty>
        }
        items={loaded}
        keyOf={(film) => film.id}
        estimateHeight={(_, width) => placeholderCardHeightFor(width)}
        renderItem={(film, width) => (
          <FilmCard
            film={film}
            publication={
              film.source === 'delivery' ? publications.get(film.face.deliveryId) : undefined
            }
            width={width}
            onOpen={() => onFilmChange(film.id, false)}
            onAuthor={(userName) => onScopeChange({ ...scope, userName })}
          />
        )}
        shown={loaded.length}
        total={total}
      />
    </LibraryPageShell>
  )
}

/** 导出卡角标是版本数，交付卡是需求单编号与最新版本号，标题下加一行最新一版的文件名。 */
function FilmCard({
  film,
  publication,
  width,
  onOpen,
  onAuthor,
}: {
  film: WholeFilmCard
  publication: Publication | undefined
  width: number
  onOpen: () => void
  onAuthor: (name: string) => void
}) {
  const title = filmTitleOf(film)
  const exported = film.source === 'export'
  const views = publication?.status === 'published' ? publication.metrics?.values.views : undefined
  return (
    <PlaceholderRatioCard
      badges={
        <span className="library-card-badge pointer-events-none absolute top-2 left-2">
          {exported ? `V${film.versions.length}` : `#${film.taskNumber} · V${film.face.version}`}
        </span>
      }
      cardId={film.id}
      label={title}
      onOpen={onOpen}
      openLabel={`查看成片：${title}`}
      videoUrl={exported ? film.face.outputUrl : film.face.url}
      width={width}
    >
      <h3 className="line-clamp-2 text-body font-medium">{title}</h3>
      {exported ? null : (
        <p
          className="mt-0.5 truncate text-body-sm text-on-surface-variant"
          title={film.face.fileName}
        >
          {film.face.fileName}
        </p>
      )}
      <CardByline
        at={exported ? film.face.finishedAt : film.face.deliveredAt}
        author={film.userName}
        itemNoun="成片"
        onAuthor={onAuthor}
        trailing={
          views === undefined || publication === undefined ? undefined : (
            <span
              aria-label={`${platformLabel(publication)} 播放 ${countText(views)}`}
              className="ml-auto inline-flex shrink-0 items-center gap-1 tabular-nums"
              title={`${platformLabel(publication)} 播放 ${countText(views)}`}
            >
              <Icon decorative name="play" size="xs" />
              {compactCount(views)}
            </span>
          )
        }
      />
    </PlaceholderRatioCard>
  )
}
