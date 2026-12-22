import { useQueryClient } from '@tanstack/react-query'
import { use, useEffect } from 'react'
import { SessionUpdatesContext } from '@/shared/conversation/conversation-client-context'
import { storyboardQueryKeys } from './storyboard.api'

export const useLiveGenerations = (conversationId: string): void => {
  const updates = use(SessionUpdatesContext)
  const queryClient = useQueryClient()

  useEffect(() => {
    if (updates === null) return undefined
    return updates.watchSessions((update) => {
      const relevant =
        update.kind === 'reconnected' ||
        (update.kind === 'generation' && update.conversationId === conversationId)
      if (!relevant) return
      void queryClient.invalidateQueries({
        queryKey: storyboardQueryKeys.conversation(conversationId),
      })
    })
  }, [conversationId, queryClient, updates])
}
