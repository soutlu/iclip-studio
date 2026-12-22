import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query'
import { use, useEffect } from 'react'
import { apiFetch } from '@/shared/api/client'
import { zConversationEnvelope } from '@/shared/api/generated/zod.gen'
import { hasPermission, PERMISSION, useUser } from '@/shared/auth'
import { SessionUpdatesContext } from './conversation-client-context'

const conversationQuery = (conversationId: string) =>
  queryOptions({
    queryFn: ({ signal }) =>
      apiFetch(`/conversations/${conversationId}`, zConversationEnvelope, {
        cache: 'no-store',
        fallbackErrorMessage: '读取任务失败',
        signal,
      }),
    queryKey: ['conversation', conversationId],
    select: ({ conversation }) => conversation,
  })

/** 对话的标题、归属等信息，不含消息内容。 */
export const useConversation = (conversationId: string) =>
  useQuery(conversationQuery(conversationId)).data

/** 改了标题、断线重连后重新读取。 */
export const useConversationRefresh = (conversationId: string): void => {
  const updates = use(SessionUpdatesContext)
  const queryClient = useQueryClient()
  useEffect(
    () =>
      updates?.watchSessions((update) => {
        const renamed = update.kind === 'title' && update.conversationId === conversationId
        if (!renamed && update.kind !== 'reconnected') return
        void queryClient.invalidateQueries({ queryKey: conversationQuery(conversationId).queryKey })
      }),
    [conversationId, queryClient, updates],
  )
}

export const useConversationReadOnly = (conversationId: string): boolean => {
  const conversation = useConversation(conversationId)
  const { data: user } = useUser()
  if (conversation === undefined || user == null) return false
  return (
    conversation.ownerUserId !== user.id ||
    conversation.deletedAt !== null ||
    !hasPermission(user, PERMISSION.agentRun)
  )
}
