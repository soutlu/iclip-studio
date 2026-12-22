import type { Chat, ChatState } from '@soutlu/cue-sdk'
import { useSyncExternalStore } from 'react'
import { useConversationClient } from './conversation-client-context'

const NO_CHAT: ChatState = {
  context: undefined,
  hasMore: false,
  loadingOlder: false,
  pending: [],
  prompts: [],
  status: 'ready',
  turns: [],
}

const subscribeNothing = () => () => {}

/** 读取一段对话的内容并保持实时更新；还没有对话时给 `null`，得到一段空内容。 */
export function useChat(conversationId: string, agentId?: string): { chat: Chat; state: ChatState }
export function useChat(
  conversationId: string | null,
  agentId?: string,
): { chat: Chat | null; state: ChatState }
export function useChat(conversationId: string | null, agentId?: string) {
  const client = useConversationClient()
  const chat = conversationId === null ? null : client.open(conversationId, agentId)
  const state = useSyncExternalStore(
    chat?.subscribe ?? subscribeNothing,
    () => chat?.state ?? NO_CHAT,
  )
  return { chat, state }
}
