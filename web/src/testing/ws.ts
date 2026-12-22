import type { ChatServer, ClientFrame } from './chat-server'
import { mockChats } from './mocks/chats'
import { mockSessionEnvelope } from './mocks/conversations'

export const SERVER_HELLO = {
  payload: {
    capabilities: { compression: false, event_batching: false },
    heartbeat_ms: 10_000,
    protocol_version: 2,
    ws_connection_id: 'w1',
  },
  timestamp: '2026-10-30T08:00:00+00:00',
  type: 'server_hello',
}

/** 接在假对话后端上的 WebSocket。断开后可以再次接上，每次都算一条新连接。 */
export class FakeSocket {
  onmessage: ((event: { data: string }) => void) | null = null
  onclose: (() => void) | null = null
  private opened: (() => void) | null = null
  private link: ReturnType<ChatServer['connect']> | undefined
  private readonly chats: ChatServer

  constructor(chats: ChatServer = mockChats) {
    this.chats = chats
  }

  get onopen(): (() => void) | null {
    return this.opened
  }

  set onopen(handler: (() => void) | null) {
    this.opened = handler
    if (handler === null) return
    this.link = this.chats.connect((frame) => this.deliver(frame))
    queueMicrotask(() => {
      if (this.opened !== handler) return
      handler()
      this.deliver(SERVER_HELLO)
    })
  }

  send(data: string): void {
    this.link?.receive(JSON.parse(data) as ClientFrame)
  }

  close(): void {
    this.link?.close()
    this.link = undefined
  }

  deliver(frame: unknown): void {
    this.onmessage?.({ data: JSON.stringify(frame) })
  }
}

export const sessionEnvelope = (conversationId: string, ownerUserId?: string) => {
  const envelope = mockSessionEnvelope(conversationId)
  return ownerUserId === undefined ? envelope : { ...envelope, owner_user_id: ownerUserId }
}
