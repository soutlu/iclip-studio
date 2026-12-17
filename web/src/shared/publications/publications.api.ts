import { useQueries, useQuery } from '@tanstack/react-query'
import type { z } from 'zod'
import { apiFetch } from '@/shared/api/client'
import { zPublicationListOut } from '@/shared/api/generated/zod.gen'

export type Publication = z.output<typeof zPublicationListOut>['items'][number]
export type PublicationDaily = Publication['daily'][number]
export type MetricValues = PublicationDaily['values']
export type MetricKey = keyof MetricValues

const fetchPublications = (params: URLSearchParams, signal: AbortSignal) =>
  apiFetch(`/publications?${params.toString()}`, zPublicationListOut, {
    cache: 'no-store',
    fallbackErrorMessage: '读取发布情况失败',
    signal,
  })

/** 一张单的全部发布记录；`taskId` 为 null 时不取。 */
export const useTaskPublications = (taskId: string | null) =>
  useQuery({
    enabled: taskId !== null,
    queryFn: ({ signal }) =>
      fetchPublications(new URLSearchParams({ taskId: taskId ?? '' }), signal),
    queryKey: ['publications', 'task', taskId],
    select: (page) => page.items,
  })

/**
 * 按交付视频 id 批量取发布记录，每组一个请求（一组不超过 100 个，比如列表的一页），空组不发请求。
 * 返回以交付视频 id 为键的发布记录；还没读回来的组不在里面。
 */
export const usePublicationsByVideos = (
  groups: readonly (readonly string[])[],
): ReadonlyMap<string, Publication> =>
  useQueries({
    combine: (results) =>
      new Map(
        results.flatMap((result) =>
          (result.data?.items ?? []).map((item) => [item.deliveryVideoId, item] as const),
        ),
      ),
    queries: groups.map((ids) => ({
      enabled: ids.length > 0,
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        fetchPublications(new URLSearchParams(ids.map((id) => ['deliveryVideoId', id])), signal),
      queryKey: ['publications', 'videos', ids],
    })),
  })

/** 当前交付的视频里有正在发布或已发布的，这张单就不能撤回交付；和后端的判定一致。 */
export const blocksWithdrawal = (
  publications: readonly Publication[],
  videoIds: readonly string[],
): boolean =>
  publications.some((item) => item.status !== 'failed' && videoIds.includes(item.deliveryVideoId))

export const WITHDRAW_BLOCKED = '有视频已发布，不能撤回交付'
