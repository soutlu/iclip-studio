import { useQuery } from '@tanstack/react-query'
import type { z } from 'zod'
import { apiFetch } from '@/shared/api/client'
import { zPublicationListOut } from '@/shared/api/generated/zod.gen'

export type Publication = z.output<typeof zPublicationListOut>['items'][number]
export type PublicationDaily = Publication['daily'][number]
export type MetricValues = PublicationDaily['values']
export type MetricKey = keyof MetricValues

/** 一张单的全部发布记录；`taskId` 为 null 时不取。 */
export const useTaskPublications = (taskId: string | null) =>
  useQuery({
    enabled: taskId !== null,
    queryFn: ({ signal }) =>
      apiFetch(
        `/publications?${new URLSearchParams({ taskId: taskId ?? '' }).toString()}`,
        zPublicationListOut,
        { cache: 'no-store', fallbackErrorMessage: '读取发布情况失败', signal },
      ),
    queryKey: ['publications', 'task', taskId],
    select: (page) => page.items,
  })
