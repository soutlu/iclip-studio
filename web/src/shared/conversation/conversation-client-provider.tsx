import { createClient, type Client } from '@soutlu/cue-sdk'
import { useEffect, useState, type ReactNode } from 'react'
import { API_BASE_PATH, sendRequest } from '@/shared/api/client'
import { ConversationClientContext, SessionUpdatesContext } from './conversation-client-context'
import { SessionUpdates } from './session-updates'

const socketUrl = () =>
  `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}${API_BASE_PATH}/ws`

type CreateSocket = ((url: string) => WebSocket) | undefined

type ConversationClientProviderProps = {
  children: ReactNode
  createSocket?: CreateSocket
  /** 为 `false` 时不建立连接；缺省 `true`。 */
  enabled?: boolean | undefined
  /** 换了就丢掉已读到的内容，用新连接重来。 */
  identityKey?: number | undefined
}

type Instances = {
  client: Client
  createSocket: CreateSocket
  identityKey: number | undefined
  updates: SessionUpdates
}

const createInstances = (
  createSocket: CreateSocket,
  identityKey: number | undefined,
): Instances => {
  const client = createClient({
    conversationUrl: (conversationId) => `${API_BASE_PATH}/conversations/${conversationId}`,
    fetch: sendRequest,
    socketUrl: socketUrl(),
    ...(createSocket === undefined ? {} : { createSocket }),
  })
  return { client, createSocket, identityKey, updates: new SessionUpdates(client) }
}

export function ConversationClientProvider({
  children,
  createSocket,
  enabled = true,
  identityKey,
}: ConversationClientProviderProps) {
  const [instances, setInstances] = useState(() => createInstances(createSocket, identityKey))
  if (instances.createSocket !== createSocket || instances.identityKey !== identityKey) {
    setInstances(createInstances(createSocket, identityKey))
  }
  const { client, updates } = instances

  useEffect(() => {
    if (!enabled) return undefined
    let cancelled = false
    // StrictMode 会立刻卸载再挂载一次，推迟到微任务里只建一条连接
    queueMicrotask(() => {
      if (!cancelled) client.connect()
    })

    const reconnectNow = () => {
      if (document.visibilityState !== 'hidden' && !client.connected) client.reconnect()
    }
    document.addEventListener('visibilitychange', reconnectNow)
    window.addEventListener('online', reconnectNow)

    return () => {
      cancelled = true
      document.removeEventListener('visibilitychange', reconnectNow)
      window.removeEventListener('online', reconnectNow)
      client.close()
    }
  }, [client, enabled])

  return (
    <ConversationClientContext value={client}>
      <SessionUpdatesContext value={updates}>{children}</SessionUpdatesContext>
    </ConversationClientContext>
  )
}
