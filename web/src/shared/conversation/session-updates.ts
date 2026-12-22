import type { Client, OtherFrame } from '@soutlu/cue-sdk'
import { z } from 'zod'
import { zConversationOut, zGenerationOut } from '@/shared/api/generated/zod.gen'

export type SessionRow = z.output<typeof zConversationOut>

const owned = { owner_user_id: z.string() }
const ofConversation = { ...owned, session_id: z.string() }

const rowSchema = z.object({ ...ofConversation, payload: zConversationOut })

const FRAME_SCHEMAS = {
  'session.meta.updated': z
    .object({ ...ofConversation, payload: z.object({ title: z.string() }) })
    .transform((frame) => ({
      conversationId: frame.session_id,
      kind: 'title' as const,
      ownerUserId: frame.owner_user_id,
      title: frame.payload.title,
    })),
  'event.session.work_changed': z
    .object({
      ...ofConversation,
      payload: z.object({
        busy: z.boolean(),
        last_turn_reason: z.enum(['completed', 'failed', 'aborted']).nullish(),
        pending_interaction: z.enum(['none', 'approval', 'question']),
      }),
    })
    .transform((frame) => ({
      busy: frame.payload.busy,
      conversationId: frame.session_id,
      kind: 'activity' as const,
      lastTurnReason: frame.payload.last_turn_reason ?? null,
      ownerUserId: frame.owner_user_id,
      pendingInteraction: frame.payload.pending_interaction,
    })),
  'event.session.created': rowSchema.transform((frame) => ({
    conversationId: frame.session_id,
    kind: 'created' as const,
    ownerUserId: frame.owner_user_id,
    row: frame.payload,
  })),
  'event.session.updated': rowSchema.transform((frame) => ({
    conversationId: frame.session_id,
    kind: 'updated' as const,
    ownerUserId: frame.owner_user_id,
    row: frame.payload,
  })),
  'event.session.deleted': z.object(ofConversation).transform((frame) => ({
    conversationId: frame.session_id,
    kind: 'deleted' as const,
    ownerUserId: frame.owner_user_id,
  })),
  'event.generation.changed': z
    .object({
      ...owned,
      payload: z.object({
        id: z.string(),
        kind: zGenerationOut.shape.kind,
        metadata: z.record(z.string(), z.unknown()).nullish(),
        operation: zGenerationOut.shape.operation,
        status: zGenerationOut.shape.status,
      }),
      session_id: z.string().nullish(),
    })
    .transform((frame) => ({
      conversationId: frame.session_id ?? null,
      jobId: frame.payload.id,
      jobKind: frame.payload.kind,
      kind: 'generation' as const,
      metadata: frame.payload.metadata ?? null,
      operation: frame.payload.operation,
      ownerUserId: frame.owner_user_id,
      status: frame.payload.status,
    })),
}

const fsChangedSchema = z.object({
  payload: z.object({
    changes: z.array(
      z.object({ change: z.enum(['created', 'modified', 'deleted']), path: z.string() }),
    ),
  }),
  session_id: z.string(),
})

export type FsChange = z.output<typeof fsChangedSchema>['payload']['changes'][number]

/** 对话内容以外的实时通知。`reconnected` 表示断过线，期间的通知可能漏掉了。 */
export type SessionUpdate =
  z.output<(typeof FRAME_SCHEMAS)[keyof typeof FRAME_SCHEMAS]> | { kind: 'reconnected' }

type FsWatch = {
  conversationId: string
  paths: readonly string[]
  recursive: boolean
  handler: (changes: readonly FsChange[]) => void
}

const watchCovers = (watch: FsWatch, path: string): boolean =>
  watch.paths.some((watched) => {
    if (watched === path) return true
    if (watched !== '' && !path.startsWith(`${watched}/`)) return false
    const inside = watched === '' ? path : path.slice(watched.length + 1)
    return watch.recursive || !inside.includes('/')
  })

const isSessionFrame = (type: string): type is keyof typeof FRAME_SCHEMAS => type in FRAME_SCHEMAS

const discard = (type: string, error: z.ZodError) => {
  console.warn('丢弃不合协议的 WebSocket 帧', {
    issues: error.issues.map((issue) => `${issue.path.map(String).join('.')}: ${issue.message}`),
    type,
  })
}

export class SessionUpdates {
  private readonly watchers = new Set<(update: SessionUpdate) => void>()
  private readonly fsWatches = new Set<FsWatch>()
  private greeted = false

  constructor(client: Client) {
    client.onFrame((frame) => this.receive(frame))
  }

  watchSessions(watcher: (update: SessionUpdate) => void): () => void {
    this.watchers.add(watcher)
    return () => void this.watchers.delete(watcher)
  }

  /** 工作区文件变化。只有这段对话正打开着（有人在读它的内容）时才收得到。 */
  watchFs(
    conversationId: string,
    paths: readonly string[],
    handler: (changes: readonly FsChange[]) => void,
    { recursive = false }: { recursive?: boolean } = {},
  ): () => void {
    const watch: FsWatch = { conversationId, handler, paths, recursive }
    this.fsWatches.add(watch)
    return () => void this.fsWatches.delete(watch)
  }

  private receive(frame: OtherFrame): void {
    if (frame.type === 'server_hello') {
      if (this.greeted) this.announce({ kind: 'reconnected' })
      this.greeted = true
    } else if (frame.type === 'event.fs.changed') {
      const parsed = fsChangedSchema.safeParse(frame)
      if (parsed.success) this.announceFs(parsed.data.session_id, parsed.data.payload.changes)
      else discard(frame.type, parsed.error)
    } else if (isSessionFrame(frame.type)) {
      const parsed = FRAME_SCHEMAS[frame.type].safeParse(frame)
      if (parsed.success) this.announce(parsed.data)
      else discard(frame.type, parsed.error)
    }
  }

  private announce(update: SessionUpdate): void {
    for (const watcher of this.watchers) watcher(update)
  }

  private announceFs(conversationId: string, changes: readonly FsChange[]): void {
    for (const watch of this.fsWatches) {
      if (watch.conversationId !== conversationId) continue
      const mine = changes.filter((change) => watchCovers(watch, change.path))
      if (mine.length > 0) watch.handler(mine)
    }
  }
}
