import { useQuery } from '@tanstack/react-query'
import { apiFetch } from '@/shared/api/client'
import { zHitCasesOut } from '@/shared/api/generated/zod.gen'
import type { PickerSource } from '@/shared/ui/search-picker'
import { filterSearchParams, useAuthorSource } from './library.api'
import type { WholeFilmScope } from './whole-films.api'

/** 播放数据达标的成片，接口一次全部返回，已按倍数与播放排好。 */
export const useHitCases = (scope: WholeFilmScope) =>
  useQuery({
    gcTime: 30 * 60_000,
    // 验收与发布都发生在别的页面，回到这一页就重新取，不等缓存过期
    refetchOnMount: 'always',
    queryKey: ['library', 'hit-cases', scope],
    queryFn: ({ signal }) =>
      apiFetch(`/library/hit-cases?${filterSearchParams(scope).toString()}`, zHitCasesOut, {
        fallbackErrorMessage: '读取爆款素材失败',
        signal,
      }),
  })

export const useHitCaseAuthorSource = (): PickerSource =>
  useAuthorSource('/library/hit-cases/authors')
