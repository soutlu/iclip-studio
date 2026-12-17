import { useInfiniteQuery } from '@tanstack/react-query'
import type { z } from 'zod'
import { apiFetch } from '@/shared/api/client'
import { zWholeFilmCardsOut } from '@/shared/api/generated/zod.gen'
import { UNBOUNDED_RANGE } from '@/shared/lib/date-range'
import type { PickerSource } from '@/shared/ui/search-picker'
import { librarySearchParams, useAuthorSource, type LibraryBaseScope } from './library.api'

export type WholeFilmScope = LibraryBaseScope
export type WholeFilmsPage = z.output<typeof zWholeFilmCardsOut>
/**
 * 成片的一张卡：`source` 为 `export` 是一段对话导出的成片，`delivery` 是一张需求单交付的各版视频；
 * 两种卡的 `versions` 都是旧的在前，`face` 是最新一版；一律以 `id` 为键。
 */
export type WholeFilmCard = WholeFilmsPage['items'][number]
export type ExportFilmCard = Extract<WholeFilmCard, { source: 'export' }>
export type DeliveryFilmCard = Extract<WholeFilmCard, { source: 'delivery' }>

export const filmTitleOf = (film: WholeFilmCard) => film.title?.trim() || '未命名成片'
export const DEFAULT_WHOLE_FILM_SCOPE: WholeFilmScope = {
  ...UNBOUNDED_RANGE,
  q: '',
  userName: null,
}

export const useLibraryWholeFilms = (scope: WholeFilmScope) =>
  useInfiniteQuery({
    gcTime: 30 * 60_000,
    // 导出、交付、撤回交付都发生在别的页面，回到这一页就重新取，不等缓存过期
    refetchOnMount: 'always',
    queryKey: ['library', 'whole-films', scope],
    queryFn: ({ pageParam, signal }) =>
      apiFetch(
        `/library/whole-films?${librarySearchParams(scope, pageParam).toString()}`,
        zWholeFilmCardsOut,
        { fallbackErrorMessage: '读取成片失败', signal },
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (last: WholeFilmsPage) => last.nextCursor,
  })

export const useWholeFilmAuthorSource = (): PickerSource =>
  useAuthorSource('/library/whole-films/authors')
