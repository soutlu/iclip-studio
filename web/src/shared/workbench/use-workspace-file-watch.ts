import { useQueryClient } from '@tanstack/react-query'
import { use, useEffect } from 'react'
import { TranscriptConnectionContext } from '@/shared/transcript/transcript-context'
import { workspaceQueryKeys } from './workspace.api'

/**
 * 订阅对话工作区的文件变化：文件有改动时刷新文件列表与改动文件的内容，连接重连后刷新该对话的全部工作区查询。
 * `conversationId` 为 `null` 时不订阅。
 */
export const useWorkspaceFileWatch = (conversationId: string | null) => {
  const queryClient = useQueryClient()
  const connection = use(TranscriptConnectionContext)

  useEffect(() => {
    if (connection === null || conversationId === null) return undefined
    return connection.watchSessions((update) => {
      if (update.kind !== 'reconnected') return
      void queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.all(conversationId) })
    })
  }, [connection, conversationId, queryClient])

  useEffect(() => {
    if (connection === null || conversationId === null) return undefined
    return connection.watchFs(
      conversationId,
      [''],
      (changes) => {
        void queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.files(conversationId) })
        for (const change of changes) {
          void queryClient.invalidateQueries({
            queryKey: workspaceQueryKeys.file(conversationId, change.path),
          })
        }
      },
      { recursive: true },
    )
  }, [connection, conversationId, queryClient])
}
