import type { Client } from '@soutlu/cue-sdk'
import { createContext, use } from 'react'
import type { SessionUpdates } from './session-updates'

export const ConversationClientContext = createContext<Client | null>(null)

export const SessionUpdatesContext = createContext<SessionUpdates | null>(null)

export const useConversationClient = (): Client => {
  const client = use(ConversationClientContext)
  if (client === null) throw new Error('要在 ConversationClientProvider 里用')
  return client
}
