import { useMutation, useQueryClient } from '@tanstack/react-query'
import { apiFetch, errorMessageOf } from '@/shared/api/client'
import { maxOf } from '@/shared/api/contract-limits'
import type { LibraryTagCreateIn, LibraryTagUpdateIn } from '@/shared/api/generated/types.gen'
import {
  zDeleteLibraryTagLibraryTagsTagIdDeleteResponse,
  zLibraryTagCreateIn,
  zLibraryTagOut,
} from '@/shared/api/generated/zod.gen'
import { toast } from '@/shared/ui/toast'
import { libraryTagQueryKeys } from './library-tags.api'
import { referenceQueryKeys } from './references.api'

export const MAX_TAG_NAME_CHARS = maxOf(zLibraryTagCreateIn.shape.name)
export const MAX_TAG_GUIDE_CHARS = maxOf(zLibraryTagCreateIn.shape.guide)

const tagPath = (id: string) => `/library-tags/${encodeURIComponent(id)}`

const useRefresh = () => {
  const queryClient = useQueryClient()
  return () => {
    void queryClient.invalidateQueries({ queryKey: referenceQueryKeys.all })
    return queryClient.invalidateQueries({ queryKey: libraryTagQueryKeys.tree })
  }
}

export const useCreateLibraryTag = () => {
  const refresh = useRefresh()
  return useMutation({
    mutationFn: (body: LibraryTagCreateIn) =>
      apiFetch('/library-tags', zLibraryTagOut, {
        body,
        fallbackErrorMessage: '添加失败',
        method: 'POST',
      }),
    onSuccess: refresh,
  })
}

export const useUpdateLibraryTag = () => {
  const refresh = useRefresh()
  return useMutation({
    mutationFn: ({ id, changes }: { id: string; changes: LibraryTagUpdateIn }) =>
      apiFetch(tagPath(id), zLibraryTagOut, {
        body: changes,
        fallbackErrorMessage: '保存失败',
        method: 'PATCH',
      }),
    onError: (error) => toast.error(errorMessageOf(error, '保存失败，请重试')),
    onSuccess: refresh,
  })
}

export const useDeleteLibraryTag = () => {
  const refresh = useRefresh()
  return useMutation({
    mutationFn: (id: string) =>
      apiFetch(tagPath(id), zDeleteLibraryTagLibraryTagsTagIdDeleteResponse, {
        fallbackErrorMessage: '删除失败',
        method: 'DELETE',
      }),
    onError: (error) => toast.error(errorMessageOf(error, '删除失败，请重试')),
    onSuccess: refresh,
  })
}
