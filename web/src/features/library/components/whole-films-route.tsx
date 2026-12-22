import { useLibraryWholeFilms, useWholeFilmAuthorSource } from '../whole-films.api'
import { FilmsPage, type FilmsRouteProps } from './films-page'
import { useLoadNextPageWhen } from './library-next-page'

export function WholeFilmsRoute(props: FilmsRouteProps) {
  const query = useLibraryWholeFilms(props.scope)
  const authors = useWholeFilmAuthorSource()
  const films = query.data?.pages.flatMap((page) => page.items) ?? []
  // 查看层要的成片还没取到，或已是取到的最后一条，就接着取下一页
  useLoadNextPageWhen(
    query,
    props.filmId !== null && !films.slice(0, -1).some((film) => film.taskId === props.filmId),
  )
  return (
    <FilmsPage
      {...props}
      authors={authors}
      emptyText="暂无成片。需求单交付的视频验收通过后，会显示在这里"
      films={films}
      noun="成片"
      query={query}
      showMultiple={false}
      total={query.data?.pages[0]?.total ?? undefined}
    />
  )
}
