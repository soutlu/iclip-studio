import {
  queryOptions,
  useMutation,
  useMutationState,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { z } from 'zod'
import { apiFetch, errorMessageOf } from '@/shared/api/client'
import type { VideoEnhanceIn } from '@/shared/api/generated/types.gen'
import {
  zGenerationEnvelope,
  zVideoEnhanceIn,
  zVideoEnhancementsOut,
} from '@/shared/api/generated/zod.gen'
import { toast } from '@/shared/ui/toast'

export type VideoEnhancements = z.output<typeof zVideoEnhancementsOut>
export type EnhanceResolution = VideoEnhanceIn['resolution']
type EnhanceJob = z.output<typeof zGenerationEnvelope>['generation']

/** 一档视频超分的叫法：有插帧帧率时写成「1080p 30fps」，没有时只写清晰度。 */
export const enhanceTierLabel = (resolution: EnhanceResolution, fps: number | null): string =>
  fps === null ? resolution : `${resolution} ${fps}fps`

const enhanceRequestSchema = z.object({
  fps: z.int().nullable(),
  resolution: zVideoEnhanceIn.shape.resolution,
})

/** 超分记录提交时的清晰度与插帧帧率；记录的 `request` 不是这个形状时抛错。 */
export const enhanceRequestOf = (job: EnhanceJob) => enhanceRequestSchema.parse(job.request)

const POLL_MS = 5000

const ROOT = 'video-enhancements'

export const videoEnhancementsKeys = {
  all: [ROOT] as const,
  source: (sourceId: string) => [ROOT, sourceId] as const,
  submit: [ROOT, 'submit'] as const,
}

const isRunning = (status: EnhanceJob['status']): boolean =>
  status === 'pending' || status === 'submitting' || status === 'submitted'

export const enhanceNoticeId = (sourceId: string, resolution: EnhanceResolution) =>
  `video-enhance:${sourceId}:${resolution}`

export const videoEnhancementsQuery = (sourceId: string) =>
  queryOptions({
    queryFn: ({ signal }) =>
      apiFetch(`/generations/${sourceId}/enhancements`, zVideoEnhancementsOut, {
        fallbackErrorMessage: '读取视频超分失败',
        signal,
      }),
    queryKey: videoEnhancementsKeys.source(sourceId),
    refetchInterval: ({ state }) =>
      state.data?.tiers.some((tier) => tier.job !== null && isRunning(tier.job.status))
        ? POLL_MS
        : false,
  })

export const readGeneration = async (jobId: string): Promise<EnhanceJob> => {
  const envelope = await apiFetch(`/generations/${jobId}`, zGenerationEnvelope, {
    fallbackErrorMessage: '读取生成记录失败',
  })
  return envelope.generation
}

export type SubmitEnhancementInput = { sourceJobId: string; resolution: EnhanceResolution }

export const useSubmitVideoEnhancement = () => {
  const queryClient = useQueryClient()
  // 帧率取这条来源已读到的超分配置；没读过时只写清晰度
  const submitFailed = ({ resolution, sourceJobId }: SubmitEnhancementInput) => {
    const fps = queryClient.getQueryData(videoEnhancementsQuery(sourceJobId).queryKey)?.fps ?? null
    return `视频超分 ${enhanceTierLabel(resolution, fps)} 提交失败，请重试`
  }
  return useMutation({
    mutationFn: async (input: SubmitEnhancementInput) => {
      const body: VideoEnhanceIn = input
      const envelope = await apiFetch('/generations/video-enhancements', zGenerationEnvelope, {
        body,
        fallbackErrorMessage: submitFailed(input),
        method: 'POST',
      })
      return envelope.generation
    },
    mutationKey: videoEnhancementsKeys.submit,
    onMutate: (input) => {
      toast.dismiss(enhanceNoticeId(input.sourceJobId, input.resolution))
    },
    onError: (error, input) => {
      toast.error(errorMessageOf(error, submitFailed(input)))
    },
    onSuccess: (job, input) => {
      const key = videoEnhancementsQuery(input.sourceJobId).queryKey
      queryClient.setQueryData(key, (data) =>
        data === undefined
          ? data
          : {
              ...data,
              tiers: data.tiers.map((tier) =>
                tier.resolution === input.resolution ? { ...tier, job } : tier,
              ),
            },
      )
      void queryClient.invalidateQueries({ queryKey: key })
    },
  })
}

/**
 * 菜单里的一档。`fps` 是当前配置的插帧帧率，菜单里的叫法用它；`madeFps` 是这一档超分记录提交时的帧率，
 * 刚点了还没有记录时同 `fps`，通知、状态与下载文件名用它。
 */
export type EnhanceTierRow = { resolution: EnhanceResolution; fps: number | null } & (
  | { state: 'none' }
  | { state: 'running'; madeFps: number | null; since: string }
  | { state: 'done'; madeFps: number | null; url: string; jobId: string; mine: boolean }
  | { state: 'failed'; madeFps: number | null; jobId: string; mine: boolean }
)

type PendingSubmit = { resolution: EnhanceResolution; since: string }

export const enhanceTierRows = (
  { fps, tiers }: VideoEnhancements,
  pending: readonly PendingSubmit[],
): EnhanceTierRow[] =>
  tiers.map(({ job, mine, resolution }): EnhanceTierRow => {
    const submitting = pending.find((item) => item.resolution === resolution)
    if (submitting !== undefined)
      return { fps, madeFps: fps, resolution, since: submitting.since, state: 'running' }
    if (job === null) return { fps, resolution, state: 'none' }
    const made = { fps, madeFps: enhanceRequestOf(job).fps, resolution }
    if (isRunning(job.status)) return { ...made, since: job.createdAt, state: 'running' }
    if (job.status === 'completed' && job.outputUrl !== null)
      return { ...made, jobId: job.id, mine, state: 'done', url: job.outputUrl }
    return { ...made, jobId: job.id, mine, state: 'failed' }
  })

export const settledOwnJobIds = (rows: readonly EnhanceTierRow[]): string[] =>
  rows.flatMap((row) =>
    (row.state === 'done' || row.state === 'failed') && row.mine ? [row.jobId] : [],
  )

export type EnhanceBadge = 'running' | 'failed' | 'done'

export const enhanceBadge = (
  rows: readonly EnhanceTierRow[],
  seen: ReadonlySet<string>,
): EnhanceBadge | null => {
  if (rows.some((row) => row.state === 'running')) return 'running'
  const unseen = new Set(settledOwnJobIds(rows).filter((id) => !seen.has(id)))
  const has = (state: 'done' | 'failed') =>
    rows.some((row) => row.state === state && unseen.has(row.jobId))
  if (has('failed')) return 'failed'
  if (has('done')) return 'done'
  return null
}

export const useEnhanceTiers = (sourceId: string | undefined) => {
  const query = useQuery({
    ...videoEnhancementsQuery(sourceId ?? ''),
    enabled: sourceId !== undefined,
  })
  const pending = useMutationState({
    filters: {
      mutationKey: videoEnhancementsKeys.submit,
      predicate: (mutation) =>
        (mutation.state.variables as SubmitEnhancementInput | undefined)?.sourceJobId === sourceId,
      status: 'pending',
    },
    select: (mutation): PendingSubmit => ({
      resolution: (mutation.state.variables as SubmitEnhancementInput).resolution,
      since: new Date(mutation.state.submittedAt).toISOString(),
    }),
  })
  return sourceId === undefined || query.data === undefined
    ? []
    : enhanceTierRows(query.data, pending)
}
