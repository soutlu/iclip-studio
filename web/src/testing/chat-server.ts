import type { ContextUsage, PromptState, Turn } from '@soutlu/cue-sdk'
import { http, HttpResponse } from 'msw'

const PAGE_SIZE = 20

const MAIN_AGENT_ID = 'main'

export type AgentChat = {
  turns: readonly Turn[]
  prompts: readonly PromptState[]
  context?: ContextUsage
}

export type ClientFrame = {
  type: string
  request_id?: string
  session_id?: string
  agent_ids?: string[]
}

type Deliver = (frame: unknown) => void

type Link = {
  deliver: Deliver
  following: Set<string>
  open: boolean
  viewer: string | null
}

type ChatServerOptions = {
  /** 没有用 `set` 放进来过的对话从这里取；返回 `undefined` 就当不存在。 */
  load?: (conversationId: string, agentId: string) => AgentChat | undefined
  viewer?: () => string | null
  canView?: (viewer: string | null, conversationId: string) => boolean
}

const keyOf = (conversationId: string, agentId: string) => `${conversationId}/${agentId}`

const pageOf = (turns: readonly Turn[], beforeOrdinal: number) => {
  const earlier = turns.filter((turn) => turn.ordinal < beforeOrdinal)
  return { has_more: earlier.length > PAGE_SIZE, turns: earlier.slice(-PAGE_SIZE) }
}

/** 假的对话后端：存着各段对话的内容，内容一变就把最新一页推给订阅了它的连接。 */
export class ChatServer {
  private readonly chats = new Map<string, AgentChat>()
  private readonly links: Link[] = []
  private readonly options: ChatServerOptions

  constructor(options: ChatServerOptions = {}) {
    this.options = options
  }

  read(conversationId: string, agentId = MAIN_AGENT_ID): AgentChat | undefined {
    const key = keyOf(conversationId, agentId)
    const known = this.chats.get(key)
    if (known !== undefined) return known
    const loaded = this.options.load?.(conversationId, agentId)
    if (loaded !== undefined) this.chats.set(key, loaded)
    return loaded
  }

  set(conversationId: string, chat: Partial<AgentChat>, agentId = MAIN_AGENT_ID): void {
    const key = keyOf(conversationId, agentId)
    this.chats.set(key, { prompts: [], turns: [], ...chat })
    for (const link of this.links) {
      if (link.open && link.following.has(key)) this.pushLatest(link, conversationId, agentId)
    }
  }

  update(
    conversationId: string,
    change: (chat: AgentChat) => Partial<AgentChat>,
    agentId = MAIN_AGENT_ID,
  ): void {
    const chat = this.read(conversationId, agentId)
    if (chat === undefined) throw new Error(`没有这段对话：${conversationId}/${agentId}`)
    this.set(conversationId, { ...chat, ...change(chat) }, agentId)
  }

  updateTurn(
    conversationId: string,
    turnId: string,
    change: (turn: Turn) => Turn,
    agentId = MAIN_AGENT_ID,
  ): void {
    this.update(
      conversationId,
      ({ turns }) => ({
        turns: turns.map((turn) => (turn.turn_id === turnId ? change(turn) : turn)),
      }),
      agentId,
    )
  }

  broadcast(frame: unknown): void {
    for (const link of this.links) if (link.open) link.deliver(frame)
  }

  connections(): { open: boolean; viewer: string | null }[] {
    return this.links.map(({ open, viewer }) => ({ open, viewer }))
  }

  reset(): void {
    this.chats.clear()
    this.links.length = 0
  }

  connect(deliver: Deliver) {
    const link: Link = {
      deliver,
      following: new Set(),
      open: true,
      viewer: this.options.viewer?.() ?? null,
    }
    this.links.push(link)
    return {
      close: () => {
        link.open = false
      },
      follows: (conversationId: string) => link.following.has(keyOf(conversationId, MAIN_AGENT_ID)),
      receive: (frame: ClientFrame) => this.receive(link, frame),
    }
  }

  handlers() {
    return [
      http.get('*/api/conversations/:conversationId/turns', ({ params, request }) => {
        const conversationId = String(params['conversationId'])
        const query = new URL(request.url).searchParams
        const chat = this.visible(this.options.viewer?.() ?? null, conversationId)
          ? this.read(conversationId, query.get('agent') ?? MAIN_AGENT_ID)
          : undefined
        if (chat === undefined)
          return HttpResponse.json({ detail: '这段对话不存在' }, { status: 404 })
        return HttpResponse.json(
          pageOf(chat.turns, Number(query.get('before_ordinal') ?? Number.POSITIVE_INFINITY)),
        )
      }),
    ]
  }

  private receive(link: Link, frame: ClientFrame): void {
    const conversationId = frame.session_id ?? ''
    const agentIds = frame.agent_ids ?? [MAIN_AGENT_ID]
    if (frame.type === 'unsubscribe') {
      for (const agentId of agentIds) link.following.delete(keyOf(conversationId, agentId))
      return
    }
    if (frame.type !== 'subscribe') return
    const known =
      this.visible(link.viewer, conversationId) &&
      agentIds.every((agentId) => this.read(conversationId, agentId) !== undefined)
    link.deliver({ code: known ? 0 : 404, request_id: frame.request_id, type: 'response' })
    if (!known) return
    for (const agentId of agentIds) {
      link.following.add(keyOf(conversationId, agentId))
      this.pushLatest(link, conversationId, agentId)
    }
  }

  private visible(viewer: string | null, conversationId: string): boolean {
    return this.options.canView?.(viewer, conversationId) ?? true
  }

  private pushLatest(link: Link, conversationId: string, agentId: string): void {
    const chat = this.read(conversationId, agentId)
    if (chat === undefined) return
    link.deliver({
      agent_id: agentId,
      session_id: conversationId,
      type: 'turns',
      ...pageOf(chat.turns, Number.POSITIVE_INFINITY),
      prompts: chat.prompts,
      ...(chat.context === undefined ? {} : { context: chat.context }),
    })
  }
}
