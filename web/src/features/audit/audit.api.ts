import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query'
import type { z } from 'zod'
import { apiFetch } from '@/shared/api/client'
import { useBusinessToday } from '@/shared/lib/date-time'
import {
  zAuditExecutionsOut,
  zAuditPeopleOut,
  zOverviewOut,
  type zExecutionsAuditExecutionsGetQuery,
  type zMetricsOut,
} from '@/shared/api/generated/zod.gen'
import { overviewWindow, type OverviewRange } from './overview-range'

export type Metrics = z.output<typeof zMetricsOut>
export type Overview = z.output<typeof zOverviewOut>
export type TrendPoint = Overview['series'][number]
export type MovingAverages = NonNullable<TrendPoint['ma7']>
export type OverviewBucket = Overview['window']['bucket']
export type PeopleReport = z.output<typeof zAuditPeopleOut>
export type Person = PeopleReport['items'][number]
export type ExecutionsPage = z.output<typeof zAuditExecutionsOut>
export type Execution = ExecutionsPage['items'][number]
export type ExecutionShot = Execution['shots'][number]
export type ExecutionThresholds = ExecutionsPage['thresholds']
export type ExecutionAnomalyKind = Execution['anomalies'][number]

type ExecutionsQuery = z.input<typeof zExecutionsAuditExecutionsGetQuery>
export type ExecutionSortKey = NonNullable<ExecutionsQuery['sort']>
export type SortOrder = NonNullable<ExecutionsQuery['order']>

export type ExecutionSort = { key: ExecutionSortKey; order: SortOrder }

export const DEFAULT_EXECUTION_SORT: ExecutionSort = { key: 'start', order: 'desc' }

const EXECUTIONS_PAGE = 50

/** `today` 与查询键里的业务日相同，工具栏也按它显示；`now` 只用作截到此刻的 `until`。 */
export const overviewSearchParams = (
  range: OverviewRange,
  today: string,
  now: Date = new Date(),
): URLSearchParams => {
  const { since, until } = overviewWindow(range, today, now)
  return new URLSearchParams({
    since: since.toISOString(),
    until: until.toISOString(),
  })
}

const executionsSearchParams = (
  range: OverviewRange,
  today: string,
  userName: string | null,
  sort: ExecutionSort,
  cursor: string | null,
): URLSearchParams => {
  const { since, until } = overviewWindow(range, today, new Date())
  const params = new URLSearchParams({
    limit: String(EXECUTIONS_PAGE),
    order: sort.order,
    since: since.toISOString(),
    sort: sort.key,
    until: until.toISOString(),
  })
  if (userName !== null) params.set('userName', userName)
  if (cursor !== null) params.set('cursor', cursor)
  return params
}

export const auditQueryKeys = {
  all: ['audit'] as const,
  overview: (range: OverviewRange, today: string) => ['audit', 'overview', range, today] as const,
  people: (range: OverviewRange, today: string) => ['audit', 'people', range, today] as const,
  executions: (range: OverviewRange, today: string, userName: string | null, sort: ExecutionSort) =>
    ['audit', 'executions', range, today, userName, sort] as const,
}

export const useAuditOverview = (range: OverviewRange) => {
  const today = useBusinessToday()
  return useQuery({
    placeholderData: keepPreviousData,
    queryFn: ({ signal }) =>
      apiFetch(`/audit/overview?${overviewSearchParams(range, today).toString()}`, zOverviewOut, {
        fallbackErrorMessage: '读取审计总览失败',
        signal,
      }),
    queryKey: auditQueryKeys.overview(range, today),
    refetchOnWindowFocus: false,
  })
}

export const useAuditPeople = (range: OverviewRange) => {
  const today = useBusinessToday()
  return useQuery({
    placeholderData: keepPreviousData,
    queryFn: ({ signal }) =>
      apiFetch(`/audit/people?${overviewSearchParams(range, today).toString()}`, zAuditPeopleOut, {
        fallbackErrorMessage: '读取按人统计失败',
        signal,
      }),
    queryKey: auditQueryKeys.people(range, today),
    refetchOnWindowFocus: false,
  })
}

export const useAuditExecutions = (
  range: OverviewRange,
  userName: string | null,
  sort: ExecutionSort,
) => {
  const today = useBusinessToday()
  return useInfiniteQuery({
    gcTime: 30 * 60_000,
    placeholderData: keepPreviousData,
    queryFn: ({ pageParam, signal }) =>
      apiFetch(
        `/audit/executions?${executionsSearchParams(range, today, userName, sort, pageParam).toString()}`,
        zAuditExecutionsOut,
        { fallbackErrorMessage: '读取任务执行失败', signal },
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (last: ExecutionsPage) => last.nextCursor,
    queryKey: auditQueryKeys.executions(range, today, userName, sort),
    refetchOnWindowFocus: false,
  })
}
