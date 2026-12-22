import type { Chat, PromptContent, Turn } from '@soutlu/cue-sdk'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { errorMessageOf } from '@/shared/api/client'
import { useConversationClient } from '@/shared/conversation/conversation-client-context'
import { useChat } from '@/shared/conversation/use-chat'
import { Icon } from '@/shared/icons'
import { cn } from '@/shared/lib/utils'
import { Button } from '@/shared/ui/button'
import type { ComposerPart } from '@/shared/ui/composer'
import type { McpConnectionsScope } from '@/shared/mcp-connections'
import { conversationStatusLabel } from '@/shared/ui/status-badge'
import { toast } from '@/shared/ui/toast'
import {
  abortPrompt,
  partsContent,
  promptMedia,
  promptText,
  regenerateTurn,
  sendPrompt,
  steerPrompt,
  useForkConversation,
} from '../conversations.api'
import { submitFeedback, type FeedbackIn } from '../feedback.api'
import { approvalBatch } from './approval-batch'
import { ApprovalCard } from './approval-card'
import { BackgroundTaskBar } from './background-task-bar'
import { ConversationComposer } from './conversation-composer'
import { ConversationTurn } from './conversation-turn'
import { LoadOlder } from './load-older'
import { PromptQueue } from './prompt-queue'
import { openerOf, repliesOf, sameContent } from './turn-items'
import { useBackgroundTasks } from './use-background-tasks'
import { useKeepPlaceOnPrepend } from './use-keep-place-on-prepend'
import { UserBubble } from './user-bubble'
import { OpenFileContext } from './workbench-links'
import { WorkingIndicator } from './working-indicator'

const STICK_THRESHOLD_PX = 80

const SCROLL_IDLE_MS = 600

const act = (work: Promise<void>) => {
  void work.catch((error: unknown) => {
    toast.error(errorMessageOf(error, '操作失败'))
  })
}

const hasAssistantOutput = (turn: Turn): boolean =>
  repliesOf(turn).some((item) => {
    if (item.type === 'tool_call') return true
    return (
      (item.type === 'reasoning' || item.type === 'assistant_message') &&
      item.text.trim().length > 0
    )
  })

export type ConversationTimelineProps = {
  conversationId: string | null
  openConversation?: (() => Promise<string>) | undefined
  /** 发送消息或重新生成前等待的前置钩子；若被拒绝则取消发送，并以发送失败提示原因。 */
  beforeSend?: (() => Promise<void>) | undefined
  readOnly?: { note: string; backLink?: ReactNode } | undefined
  onForked?: ((conversationId: string) => void) | undefined
  /** 给了就在输入框上方说明这段对话是从哪里另开的。 */
  forkedFrom?: { turn: number; link: ReactNode } | undefined
  placeholder?: string | undefined
  overlay?: ReactNode
  inlineSendError?: boolean | undefined
  /** 对话旁没有工作台时用它打开工作区文件，同时不提供子代理面板入口；不传时文件链接进工作台。 */
  openFile?: ((path: string) => void) | undefined
  connections?: McpConnectionsScope | undefined
  /** 每给一组新的内容，就用它整体替换输入框里的内容，不发送。 */
  prefill?: readonly ComposerPart[] | undefined
  /** 开启后，可写任务的最新一轮结束后显示「反馈」入口。 */
  feedback?: boolean | undefined
}

type EditingTurn = {
  turnId: string
  content: PromptContent
}

export function ConversationTimeline({
  beforeSend,
  connections,
  conversationId,
  feedback = false,
  forkedFrom,
  inlineSendError = false,
  onForked,
  openConversation,
  openFile,
  overlay,
  placeholder,
  prefill,
  readOnly,
}: ConversationTimelineProps) {
  const client = useConversationClient()
  const { chat, state } = useChat(conversationId)
  const { context, pending, prompts, turns } = state
  const [editingTurn, setEditingTurn] = useState<EditingTurn | null>(null)
  const [sendError, setSendError] = useState<string | null>(null)

  const scrollerRef = useRef<HTMLDivElement | null>(null)
  const stickingRef = useRef(true)
  const [sticking, setSticking] = useState(true)
  const scrollIdleRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    const scroller = scrollerRef.current
    if (scroller === null || !stickingRef.current) return
    scroller.scrollTop = scroller.scrollHeight
  }, [turns, pending])

  useEffect(
    () => () => {
      if (scrollIdleRef.current !== null) clearTimeout(scrollIdleRef.current)
    },
    [],
  )

  const backgroundTasks = useBackgroundTasks(turns)
  const keepPlace = useKeepPlaceOnPrepend(scrollerRef, turns[0]?.turn_id, state.loadingOlder)
  const approvals = approvalBatch(turns)
  const awaitingApproval = approvals.length > 0
  const hiddenItemIds = new Set(approvals.map((call) => call.item_id))

  const queued = prompts.filter((prompt) => prompt.status === 'queued')
  const running = prompts.find((prompt) => prompt.status === 'running')
  const latestTurn = turns.at(-1)
  const turnActive = latestTurn?.status === 'running'
  const working = pending.length > 0 || turnActive
  const conversationBusy = working || queued.length > 0 || running !== undefined
  const latestContent = latestTurn === undefined ? undefined : openerOf(latestTurn)?.content
  const editing =
    editingTurn !== null &&
    latestTurn?.turn_id === editingTurn.turnId &&
    latestContent !== undefined &&
    sameContent(latestContent, editingTurn.content)
      ? editingTurn
      : null
  const workingLabel = awaitingApproval
    ? conversationStatusLabel('approval')
    : turnActive && hasAssistantOutput(latestTurn)
      ? '工作中…'
      : '正在思考…'
  const showEmptyState = state.status === 'ready' && turns.length === 0 && pending.length === 0

  const dispatch = async (
    parts: readonly ComposerPart[],
    request: (target: Chat, content: PromptContent) => Promise<void>,
  ) => {
    setSendError(null)
    await beforeSend?.()
    let target = chat
    if (target === null) {
      if (openConversation === undefined) throw new Error('会话还没开，无法发送')
      target = client.open(await openConversation())
    }
    await request(target, partsContent(parts))
  }

  const submit = (parts: readonly ComposerPart[]) => dispatch(parts, sendPrompt)

  const send = (parts: readonly ComposerPart[]) =>
    editing === null
      ? submit(parts)
      : dispatch(parts, async (target, content) => {
          await regenerateTurn(target, editing.turnId, content)
          setEditingTurn(null)
        })

  const showSendError = (error: unknown) => {
    if (inlineSendError) setSendError(errorMessageOf(error, '发送失败，请重试发送'))
    else toast.error(errorMessageOf(error, '发送失败'))
  }

  // 「继续」是替用户发一条普通消息，与是否正在修改上一条消息无关，所以不走 send。
  const continueTurn = () => {
    void submit([{ kind: 'text', text: '继续' }]).catch(showSendError)
  }

  const fork = useForkConversation((forked) => {
    toast.success('已另开一个任务')
    onForked?.(forked)
  })
  const { start: startFork } = fork
  const editTurn = useCallback(
    (turn: Turn) =>
      setEditingTurn({ content: openerOf(turn)?.content ?? [], turnId: turn.turn_id }),
    [],
  )
  const forkTurn = useCallback(
    (turn: Turn) => {
      if (conversationId !== null) act(startFork({ conversationId, turn: turn.ordinal }))
    },
    [conversationId, startFork],
  )
  const regenerate = useCallback(
    (turn: Turn) => {
      if (chat === null) return
      act(
        (async () => {
          await beforeSend?.()
          await regenerateTurn(chat, turn.turn_id)
        })(),
      )
    },
    [beforeSend, chat],
  )
  const sendFeedback = useMemo(
    () =>
      conversationId === null
        ? undefined
        : (promptId: string, body: FeedbackIn) => submitFeedback(conversationId, promptId, body),
    [conversationId],
  )
  const onChat = (work: (target: Chat) => Promise<void>) => {
    if (chat !== null) act(work(chat))
  }

  const scrollToBottom = () => {
    const scroller = scrollerRef.current
    if (scroller === null) return
    stickingRef.current = true
    setSticking(true)
    scroller.scrollTo({ behavior: 'smooth', top: scroller.scrollHeight })
  }

  const canWrite = readOnly === undefined
  const overlaid = overlay !== undefined && overlay !== null
  const approvalCard =
    chat === null || !awaitingApproval ? null : (
      <ApprovalCard
        calls={approvals}
        chat={chat}
        connections={connections}
        key={approvals[0]?.approval.interaction_id}
        readOnly={!canWrite}
      />
    )

  return (
    <OpenFileContext value={openFile ?? null}>
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          aria-hidden={overlaid ? true : undefined}
          className={cn('chat-scroller min-h-0 flex-1 overflow-y-auto', overlaid && 'invisible')}
          data-testid="chat-scroller"
          onScroll={(event) => {
            const scroller = event.currentTarget
            const distance = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight
            stickingRef.current = distance <= STICK_THRESHOLD_PX
            setSticking(stickingRef.current)
            scroller.dataset['scrolling'] = 'true'
            if (scrollIdleRef.current !== null) clearTimeout(scrollIdleRef.current)
            scrollIdleRef.current = setTimeout(() => {
              delete scroller.dataset['scrolling']
            }, SCROLL_IDLE_MS)
          }}
          ref={scrollerRef}
        >
          <div
            className={cn(
              'mx-auto flex min-h-full w-full max-w-(--layout-home-read-max) flex-col gap-7 px-5 pt-4',
              showEmptyState ? 'pb-4' : 'pb-8',
            )}
          >
            {state.status === 'loading' ? (
              <p className="flex items-center gap-2 py-12 text-body-sm text-on-surface-variant">
                <Icon className="animate-spin" decorative name="loading" size="sm" />
                正在读取任务
              </p>
            ) : null}
            {chat === null ? null : (
              <LoadOlder
                hasMore={state.hasMore}
                loading={state.loadingOlder}
                onLoad={() => {
                  keepPlace()
                  return chat.loadOlder()
                }}
              />
            )}
            {turns.map((turn) => {
              const latest = turn.turn_id === latestTurn?.turn_id
              return (
                <ConversationTurn
                  backgroundTasks={backgroundTasks}
                  continueDisabled={conversationBusy}
                  editDisabled={conversationBusy}
                  key={turn.turn_id}
                  latest={latest}
                  onEdit={canWrite && latest ? editTurn : undefined}
                  onFeedback={feedback && canWrite && latest ? sendFeedback : undefined}
                  forkDisabled={conversationBusy || fork.isPending}
                  hiddenItemIds={latest && awaitingApproval ? hiddenItemIds : undefined}
                  // continueTurn 每次渲染都会新建，只交给失败的最后一轮，其余轮次的 memo 不受影响。
                  onContinue={
                    canWrite && latest && turn.error !== undefined ? continueTurn : undefined
                  }
                  onFork={onForked === undefined ? undefined : forkTurn}
                  onRegenerate={canWrite && latest ? regenerate : undefined}
                  regenerateDisabled={conversationBusy}
                  turn={turn}
                />
              )
            })}
            {overlaid ? null : approvalCard}
            {pending.map((item) => (
              <UserBubble content={item.content} key={item.promptId} />
            ))}
            {working ? (
              <div className="self-start py-1">
                <WorkingIndicator label={workingLabel} still={awaitingApproval} />
              </div>
            ) : null}
            <PromptQueue
              canSteer={running !== undefined && !awaitingApproval}
              onDiscard={(promptId) => onChat((target) => abortPrompt(target, promptId))}
              onSteer={(promptId) => onChat((target) => steerPrompt(target, promptId))}
              prompts={queued.map((prompt) => ({
                media: promptMedia(prompt.content),
                promptId: prompt.prompt_id,
                text: promptText(prompt.content),
              }))}
              readOnly={!canWrite}
            />
            {showEmptyState ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 py-16 text-center">
                <span className="font-home-display text-headline-lg font-semibold text-on-surface italic">
                  iClip
                </span>
                <p className="text-body-sm text-on-surface-variant">
                  暂无消息，请在下方输入开始对话
                </p>
              </div>
            ) : null}
            {state.status === 'missing' ? (
              <div className="flex flex-col items-start gap-3 py-12">
                <p className="text-body-sm text-on-surface-variant">
                  该对话不存在或不属于当前账号，无法查看
                </p>
                <Button
                  leadingIcon="refresh"
                  onClick={() => chat?.reload()}
                  size="md"
                  variant="outlined"
                >
                  重新加载
                </Button>
              </div>
            ) : null}
          </div>
        </div>
        {overlaid ? (
          <div className="absolute inset-0 overflow-y-auto">{overlay}</div>
        ) : sticking ? null : (
          <button
            aria-label="回到底部"
            className="absolute bottom-4 left-1/2 grid size-(--control-height-sm) -translate-x-1/2 animate-in ui-state cursor-pointer place-items-center rounded-full border-[0.5px] border-chat-hairline bg-top-layer text-chat-secondary-text shadow-[var(--shadow-1)] ui-focus duration-(--dur-s) ease-(--ease-decel) fade-in slide-in-from-bottom-2"
            onClick={scrollToBottom}
            title="回到底部"
            type="button"
          >
            <Icon decorative name="to-bottom" size="sm" />
          </button>
        )}
      </div>
      <div className="relative shrink-0 px-5 pb-4">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-0 -top-8 h-8 bg-gradient-to-b from-transparent to-background"
        />
        <div className="mx-auto w-full max-w-(--layout-home-read-max)">
          {overlaid && approvalCard !== null ? <div className="mb-2">{approvalCard}</div> : null}
          {forkedFrom === undefined ? null : (
            <p
              aria-label="分叉来源"
              className="flex items-start justify-between gap-3 rounded-lg border-[0.5px] border-chat-hairline bg-top-layer px-4 py-3 text-body-sm text-chat-secondary-text"
              role="note"
            >
              <span className="flex min-w-0 items-start gap-2">
                <span className="flex h-[1lh] shrink-0 items-center">
                  <Icon decorative name="fork" size="sm" />
                </span>
                <span className="line-clamp-2">
                  本任务从源任务第 {forkedFrom.turn} 轮另开。工作区与出片记录保持另开时的状态。
                </span>
              </span>
              {forkedFrom.link}
            </p>
          )}
          <BackgroundTaskBar tasks={backgroundTasks} />
          {readOnly === undefined ? (
            <>
              {sendError === null ? null : (
                <p className="mb-2 text-body-sm text-error" role="alert">
                  {sendError}
                </p>
              )}
              <ConversationComposer
                awaitingApproval={awaitingApproval}
                busy={running !== undefined}
                connections={connections}
                contextTokens={context?.context_tokens}
                editing={editing ?? undefined}
                maxContextTokens={context?.max_context_tokens}
                onCancelEdit={() => setEditingTurn(null)}
                onSend={send}
                onSendError={showSendError}
                onStop={
                  running === undefined
                    ? undefined
                    : () => onChat((target) => abortPrompt(target, running.prompt_id))
                }
                placeholder={placeholder}
                prefill={prefill}
              />
            </>
          ) : (
            <p
              aria-label="只读说明"
              className="flex items-start justify-between gap-3 rounded-lg border-[0.5px] border-chat-hairline bg-top-layer px-4 py-3 text-body-sm text-chat-secondary-text"
              role="note"
            >
              <span className="flex min-w-0 items-start gap-2">
                <span className="flex h-[1lh] shrink-0 items-center">
                  <Icon decorative name="preview" size="sm" />
                </span>
                <span className="line-clamp-2">{readOnly.note}</span>
              </span>
              {readOnly.backLink}
            </p>
          )}
        </div>
      </div>
    </OpenFileContext>
  )
}
