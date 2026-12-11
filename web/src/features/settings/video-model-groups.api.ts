import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { z } from 'zod'
import { apiFetch } from '@/shared/api/client'
import type { VideoModelGroupIn } from '@/shared/api/generated/types.gen'
import { zVideoModelGroupOut, zVideoModelGroupsOut } from '@/shared/api/generated/zod.gen'
import { VIDEO_MODELS_QUERY_KEY } from '@/shared/api/video-models'

export type VideoModelGroup = z.output<typeof zVideoModelGroupOut>
type VideoModelGroups = z.output<typeof zVideoModelGroupsOut>
/** 一个组的分配：能用的出片模型（按配置顺序）、默认模型与视频超分模型。 */
export type VideoAllocation = Omit<VideoModelGroup, 'group'>

/** 未分组用户所在的组。 */
export const DEFAULT_VIDEO_GROUP = 'default'

export const videoGroupLabel = (group: string) => (group === DEFAULT_VIDEO_GROUP ? '默认组' : group)

const GROUPS_KEY = ['generations', 'video-model-groups'] as const

/** 接入的全部出片、视频超分模型与各组生效的分配（`default` 组在前）；需 `model:manage`。 */
export const useVideoModelGroups = () =>
  useQuery({
    queryFn: ({ signal }) =>
      apiFetch('/generations/video-model-groups', zVideoModelGroupsOut, {
        fallbackErrorMessage: '读取视频模型分配失败',
        signal,
      }),
    queryKey: GROUPS_KEY,
  })

type SaveOutcome = { group: string; saved: VideoModelGroup } | { group: string; error: unknown }

/**
 * 逐组保存分配，各组互不影响：每组的结果是服务端生效的分配或请求错误，mutation 本身不抛错。
 * 有组保存成功时写回分配缓存，并使分配与调用者自己的 `/generations/video-models` 失效。
 */
export const useSaveVideoModelGroups = () => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (changes: VideoModelGroup[]) =>
      Promise.all(
        changes.map(async ({ group, ...allocation }): Promise<SaveOutcome> => {
          try {
            const saved = await apiFetch(
              `/generations/video-model-groups/${encodeURIComponent(group)}`,
              zVideoModelGroupOut,
              {
                body: allocation satisfies VideoModelGroupIn,
                fallbackErrorMessage: `${videoGroupLabel(group)}的视频模型保存失败`,
                method: 'PUT',
              },
            )
            return { group, saved }
          } catch (error) {
            return { error, group }
          }
        }),
      ),
    onSuccess: async (outcomes) => {
      const saved = outcomes.flatMap((outcome) => ('saved' in outcome ? [outcome.saved] : []))
      if (saved.length === 0) return
      queryClient.setQueryData<VideoModelGroups>(GROUPS_KEY, (data) =>
        data === undefined
          ? data
          : {
              ...data,
              groups: data.groups.map(
                (item) => saved.find((group) => group.group === item.group) ?? item,
              ),
            },
      )
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: GROUPS_KEY }),
        queryClient.invalidateQueries({ queryKey: VIDEO_MODELS_QUERY_KEY }),
      ])
    },
  })
}
