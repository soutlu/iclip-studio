import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query'
import type { z } from 'zod'
import { apiFetch } from '@/shared/api/client'
import type { PublishIn } from '@/shared/api/generated/types.gen'
import {
  zCancelPublicationPublicationsPublicationIdCancelPostResponse,
  zPublicationEnvelope,
  zPublicationListOut,
  zPublishingChannelListOut,
} from '@/shared/api/generated/zod.gen'

export type Publication = z.output<typeof zPublicationListOut>['items'][number]
export type PublicationDaily = Publication['daily'][number]
export type MetricValues = PublicationDaily['values']
export type MetricKey = keyof MetricValues
export type PublishingChannel = z.output<typeof zPublishingChannelListOut>['items'][number]

const publicationsKey = ['publications'] as const
const POLL_MS = 3000

/** 重取全部发布记录，用于别处得知发布有了结果（如一张单的记录轮询到了新状态）。 */
export const refreshPublications = (queryClient: QueryClient) =>
  queryClient.invalidateQueries({ queryKey: publicationsKey })

const fetchPublications = (params: URLSearchParams, signal: AbortSignal) =>
  apiFetch(`/publications?${params.toString()}`, zPublicationListOut, {
    cache: 'no-store',
    fallbackErrorMessage: '读取发布情况失败',
    signal,
  })

/** 还在等结果：正在发布，或排期已到点还没有结果。 */
const awaitsOutcome = (items: readonly Publication[], now: number) =>
  items.some(
    (item) =>
      item.status === 'publishing' ||
      (item.status === 'scheduled' &&
        item.scheduledAt !== null &&
        Date.parse(item.scheduledAt) <= now),
  )

/** 一张单的全部发布记录；`taskId` 为 null 时不取。有还在等结果的记录时每隔几秒重取，出结果后停。 */
export const useTaskPublications = (taskId: string | null) =>
  useQuery({
    enabled: taskId !== null,
    queryFn: ({ signal }) =>
      fetchPublications(new URLSearchParams({ taskId: taskId ?? '' }), signal),
    queryKey: [...publicationsKey, 'task', taskId],
    refetchInterval: ({ state }) =>
      awaitsOutcome(state.data?.items ?? [], Date.now()) ? POLL_MS : false,
    select: (page) => page.items,
  })

/** 按交付版本批量取回的发布记录。 */
export type PublicationsByDelivery = {
  /** 以交付版本 id 为键的发布记录；还没读回来的组不在里面。 */
  byDelivery: ReadonlyMap<string, Publication>
  /** 还有组没读回来：这时不在 `byDelivery` 里不等于没发布过。 */
  pending: boolean
}

/** 按交付版本 id 批量取发布记录，每组一个请求（一组不超过 100 个，比如列表的一页），空组不发请求。 */
export const usePublicationsByDeliveries = (
  groups: readonly (readonly string[])[],
): PublicationsByDelivery =>
  useQueries({
    combine: (results) => ({
      byDelivery: new Map(
        results.flatMap((result) =>
          (result.data?.items ?? []).map((item) => [item.deliveryId, item] as const),
        ),
      ),
      pending: results.some((result) => result.isPending && result.fetchStatus !== 'idle'),
    }),
    queries: groups.map((ids) => ({
      enabled: ids.length > 0,
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        fetchPublications(new URLSearchParams(ids.map((id) => ['deliveryId', id])), signal),
      queryKey: [...publicationsKey, 'deliveries', ids],
    })),
  })

/** 可以发布到的 TikTok 账号；`enabled` 为假时不取。Buffer 不通或未配置时报错，由调用方显示并重试。 */
export const usePublishingChannels = (enabled: boolean) =>
  useQuery({
    enabled,
    queryFn: ({ signal }) =>
      apiFetch('/publishing/channels', zPublishingChannelListOut, {
        cache: 'no-store',
        fallbackErrorMessage: '读取 TikTok 账号失败',
        signal,
      }),
    queryKey: ['publishing', 'channels'],
    retry: false,
    select: (page) => page.items,
  })

/**
 * 把一版交付发布到 TikTok（不给 `scheduledAt` 即立即发布）。成功与失败都刷新发布记录：失败多半是这一版
 * 已被别人发布，界面跟上后端。
 */
export const usePublish = () => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (body: PublishIn) =>
      apiFetch('/publications', zPublicationEnvelope, {
        body,
        fallbackErrorMessage: '发布失败',
        method: 'POST',
      }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: publicationsKey }),
  })
}

/** 取消已排期的发布：记录随之删除，这一版回到没发布过的状态。成功与失败都刷新发布记录。 */
export const useCancelPublication = () => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (publicationId: string) =>
      apiFetch(
        `/publications/${encodeURIComponent(publicationId)}/cancel`,
        zCancelPublicationPublicationsPublicationIdCancelPostResponse,
        { fallbackErrorMessage: '取消排期失败', method: 'POST' },
      ),
    onSettled: () => queryClient.invalidateQueries({ queryKey: publicationsKey }),
  })
}

/** 待验收的那一版正在发布、已排期或已发布时，这张单就不能撤回交付；和后端的判定一致。 */
export const blocksWithdrawal = (
  publications: readonly Pick<Publication, 'deliveryId' | 'status'>[],
  deliveryId: string,
): boolean =>
  publications.some((item) => item.status !== 'failed' && item.deliveryId === deliveryId)

export const WITHDRAW_BLOCKED = '视频正在发布、已排期或已发布，无法撤回交付'
