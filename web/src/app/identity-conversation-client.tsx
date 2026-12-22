import { useState, type ReactNode } from 'react'
import { hasPermission, PERMISSION, useUser } from '@/shared/auth'
import { ConversationClientProvider } from '@/shared/conversation/conversation-client-provider'

const useIdentityKey = ({ data, isSuccess }: ReturnType<typeof useUser>): number => {
  const identity = isSuccess ? (data?.id ?? null) : undefined
  const [scope, setScope] = useState({ generation: 0, identity })
  if (identity !== undefined && identity !== scope.identity) {
    setScope({
      generation: scope.identity === undefined ? scope.generation : scope.generation + 1,
      identity,
    })
  }
  return scope.generation
}

type IdentityConversationClientProviderProps = {
  children: ReactNode
  createSocket?: ((url: string) => WebSocket) | undefined
}

export function IdentityConversationClientProvider({
  children,
  createSocket,
}: IdentityConversationClientProviderProps) {
  const user = useUser()
  return (
    <ConversationClientProvider
      createSocket={createSocket}
      enabled={hasPermission(user.data, PERMISSION.agentRead)}
      identityKey={useIdentityKey(user)}
    >
      {children}
    </ConversationClientProvider>
  )
}
