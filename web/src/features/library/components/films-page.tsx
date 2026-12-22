import type { ReactNode } from 'react'
import { errorMessageOf } from '@/shared/api/client'
import { Button } from '@/shared/ui/button'
import { DialogTitle } from '@/shared/ui/dialog'
import { ListEmpty, ListError, ListPending } from '@/shared/ui/list-state'
import type { PickerSource } from '@/shared/ui/search-picker'
import { isDefaultScope } from '../library.api'
import { placeholderCardHeightFor } from '../library-layout'
import type { WholeFilm, WholeFilmScope } from '../whole-films.api'
import { focusCardOpener } from './card-focus'
import { FilmCard } from './film-card'
import { LibraryFilters } from './library-filters'
import { LibraryList, type LibraryListQuery } from './library-list'
import { LibraryPageHeader } from './library-page-header'
import { useLibraryPageScroll } from './library-page-scroll'
import { LibraryPageShell } from './library-page-shell'
import { LibraryViewerFrame } from './library-viewer-frame'
import { WholeFilmViewer } from './whole-film-viewer'

/** 成片与爆款素材两页由路由给的参数。 */
export type FilmsRouteProps = {
  tabs: ReactNode
  scope: WholeFilmScope
  onScopeChange: (scope: WholeFilmScope) => void
  myUserName: string | null
  /** 打开查看层的成片，即需求单 id。 */
  filmId: string | null
  onFilmChange: (id: string | null, replace: boolean) => void
}

type FilmsPageProps = FilmsRouteProps & {
  query: LibraryListQuery
  films: readonly WholeFilm[]
  /** 符合筛选的总条数，还没取到时为 undefined。 */
  total: number | undefined
  authors: PickerSource
  /** 这一页条目的叫法，用在搜索框与读取、空列表的提示里。 */
  noun: string
  /** 没有筛选时空列表的提示。 */
  emptyText: string
  /** 筛选行条数前的说明。 */
  note?: string
  showMultiple: boolean
}

/** 成片与爆款素材共用的页面：搜索、筛选、卡片列表与查看层。 */
export function FilmsPage({
  tabs,
  scope,
  onScopeChange,
  myUserName,
  filmId,
  onFilmChange,
  query,
  films,
  total,
  authors,
  noun,
  emptyText,
  note,
  showMultiple,
}: FilmsPageProps) {
  const { mainRef, getScrollElement } = useLibraryPageScroll()
  const filtered = !isDefaultScope(scope)
  const counter = total === undefined ? undefined : `${filtered ? '找到' : '共'} ${total} 条`
  const trailing = [note, counter].filter((text) => text !== undefined).join(' · ')
  const index = films.findIndex((film) => film.taskId === filmId)
  const selected = films[index]
  const errorMessage = `读取${noun}失败`

  const close = () => onFilmChange(null, true)
  return (
    <LibraryPageShell
      label="资料库"
      mainRef={mainRef}
      header={
        <LibraryPageHeader
          search={{
            label: `搜索${noun}`,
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
          mineLabel="我的"
          myUserName={myUserName}
          scope={scope}
          onChange={onScopeChange}
          trailing={trailing === '' ? undefined : trailing}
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
                    message={errorMessageOf(query.error, errorMessage)}
                    onRetry={() => void query.refetch()}
                  />
                ) : query.isPending || ('hasNextPage' in query && query.hasNextPage) ? (
                  <ListPending label={`正在读取${noun}…`} />
                ) : (
                  <ListEmpty>该成片不在当前筛选范围内，无法显示；请关闭详情后清除筛选</ListEmpty>
                )}
                <Button onClick={close} variant="ghost">
                  关闭
                </Button>
              </div>
            ) : (
              <WholeFilmViewer
                key={selected.taskId}
                film={selected}
                onClose={close}
                previous={films[index - 1]?.taskId}
                next={films[index + 1]?.taskId}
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
        skeletonLabel={`正在读取${noun}`}
        errorMessage={errorMessage}
        empty={
          <ListEmpty>
            {filtered ? `暂无匹配的${noun}，请更换关键词或清除筛选` : emptyText}
          </ListEmpty>
        }
        items={films}
        keyOf={(film) => film.taskId}
        estimateHeight={(_, width) => placeholderCardHeightFor(width)}
        renderItem={(film, width) => (
          <FilmCard
            film={film}
            showMultiple={showMultiple}
            width={width}
            onOpen={() => onFilmChange(film.taskId, false)}
            onAuthor={(userName) => onScopeChange({ ...scope, userName })}
          />
        )}
        shown={films.length}
        total={total}
      />
    </LibraryPageShell>
  )
}
