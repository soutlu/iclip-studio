import type { Turn } from '@soutlu/cue-sdk'
import { useRef } from 'react'
import { useChat } from '@/shared/conversation/use-chat'
import { Icon } from '@/shared/icons'
import { formatElapsed } from '@/shared/lib/duration'
import { Button } from '@/shared/ui/button'
import { Tag } from '@/shared/ui/tag'
import type { ArtifactRendererProps } from '@/shared/workbench'
import { ConversationTurn } from './conversation-turn'
import { LoadOlder } from './load-older'
import { useKeepPlaceOnPrepend } from './use-keep-place-on-prepend'
import { agentCallOf } from './tool-display'
import { useBackgroundTasks } from './use-background-tasks'

const RUNNING = { label: '进行中', variant: 'running' } as const

const OUTCOMES = {
  completed: { label: '完成', variant: 'success' },
  failed: { label: '失败', variant: 'error' },
  interrupted: { label: '已停止', variant: 'soft' },
} as const

const statusOf = ({ outcome }: Turn) => (outcome === undefined ? RUNNING : OUTCOMES[outcome])

export function SubAgentPanel({ artifact, conversationId }: ArtifactRendererProps) {
  const source = artifact.source.kind === 'frame' ? artifact.source : undefined
  const agentId = source?.agentId
  if (agentId === undefined) return <PanelNotice text="该卡片未派出子代理" />
  return (
    <SubAgentStream
      agentId={agentId}
      agentName={agentCallOf(source?.display)?.agentName ?? '子代理'}
      conversationId={conversationId}
    />
  )
}

type SubAgentStreamProps = {
  agentId: string
  agentName: string
  conversationId: string
}

function SubAgentStream({ agentId, agentName, conversationId }: SubAgentStreamProps) {
  const { chat, state } = useChat(conversationId, agentId)
  const { turns } = state
  const backgroundTasks = useBackgroundTasks(turns)
  const scrollerRef = useRef<HTMLDivElement | null>(null)
  const keepPlace = useKeepPlaceOnPrepend(scrollerRef, turns[0]?.turn_id, state.loadingOlder)
  const latest = turns.at(-1)
  const status = latest === undefined ? undefined : statusOf(latest)
  const elapsed = latest?.duration_ms === undefined ? null : formatElapsed(latest.duration_ms)

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b-[0.5px] border-chat-hairline px-4">
        <Icon className="shrink-0 text-chat-muted-text" decorative name="agent" size="sm" />
        <span className="truncate text-body font-medium text-on-surface">{agentName}</span>
        {status === undefined ? null : <Tag variant={status.variant}>{status.label}</Tag>}
        {elapsed === null ? null : (
          <span className="text-body-sm text-chat-muted-text">{elapsed}</span>
        )}
      </div>
      {state.status === 'loading' ? <PanelNotice text="正在读取子代理的过程…" /> : null}
      {state.status === 'missing' ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
          <p className="text-body-sm text-on-surface-variant">该子代理的对话加载失败</p>
          <Button leadingIcon="refresh" onClick={() => chat.reload()} size="md" variant="outlined">
            重新加载
          </Button>
        </div>
      ) : null}
      {state.status === 'ready' ? (
        <div className="chat-scroller min-h-0 flex-1 overflow-y-auto" ref={scrollerRef}>
          <div className="flex flex-col gap-7 px-5 pt-4 pb-11">
            <LoadOlder
              hasMore={state.hasMore}
              loading={state.loadingOlder}
              onLoad={() => {
                keepPlace()
                return chat.loadOlder()
              }}
            />
            {turns.map((turn) => (
              <ConversationTurn backgroundTasks={backgroundTasks} key={turn.turn_id} turn={turn} />
            ))}
          </div>
        </div>
      ) : null}
    </div>
  )
}

function PanelNotice({ text }: { text: string }) {
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center gap-2 px-6 text-center">
      <Icon className="text-on-surface-faint" decorative name="agent" size="sm" />
      <p className="text-body-sm text-on-surface-variant">{text}</p>
    </div>
  )
}
