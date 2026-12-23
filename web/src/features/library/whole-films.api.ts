import { useInfiniteQuery } from '@tanstack/react-query'
import type { z } from 'zod'
import { apiFetch } from '@/shared/api/client'
import { zWholeFilmsOut } from '@/shared/api/generated/zod.gen'
import { UNBOUNDED_RANGE } from '@/shared/lib/date-range'
import type { PickerSource } from '@/shared/ui/search-picker'
import { librarySearchParams, useAuthorSource, type LibraryBaseScope } from './library.api'

export type WholeFilmScope = LibraryBaseScope
export type WholeFilmsPage = z.output<typeof zWholeFilmsOut>
/** 一条成片：一张需求单最后验收通过的那一版，以 `taskId` 为键；成片与爆款素材是同一种条目。 */
export type WholeFilm = WholeFilmsPage['items'][number]

export const filmTitleOf = (film: WholeFilm) => film.title?.trim() || '未命名成片'

/** 播放是账号平时的多少倍：10 倍及以上取整，以下保留一位小数。 */
export const multipleText = (multiple: number) => {
  const rounded = multiple.toFixed(1)
  return `${Number(rounded) >= 10 ? Math.round(multiple) : rounded} 倍`
}

export const DEFAULT_WHOLE_FILM_SCOPE: WholeFilmScope = {
  ...UNBOUNDED_RANGE,
  q: '',
  userName: null,
}

export const useLibraryWholeFilms = (scope: WholeFilmScope) =>
  useInfiniteQuery({
    gcTime: 30 * 60_000,
    // 验收与发布都发生在别的页面，回到这一页就重新取，不等缓存过期
    refetchOnMount: 'always',
    queryKey: ['library', 'whole-films', scope],
    queryFn: ({ pageParam, signal }) =>
      apiFetch(
        `/library/whole-films?${librarySearchParams(scope, pageParam).toString()}`,
        zWholeFilmsOut,
        { fallbackErrorMessage: '读取成片失败', signal },
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (last: WholeFilmsPage) => last.nextCursor,
  })

export const useWholeFilmAuthorSource = (): PickerSource =>
  useAuthorSource('/library/whole-films/authors')
