import { memo, type ReactNode } from 'react'
import type {
  TranscriptInteraction,
  TranscriptTask,
  TranscriptTurn,
} from '@/shared/transcript/vendor'
import type { FeedbackIn } from '../feedback.api'
import { ActivityCard } from './activity-card'
import { groupActivityCards, groupTurnEntries, type TurnEntry } from './activity-group'
import { ActivityRun } from './activity-run'
import { RunFailedNotice, TurnFrame } from './turn-frame'
import { TurnActions } from './turn-actions'
import { TurnFeedback } from './turn-feedback'
import { TurnResultList } from './turn-result-list'
import { turnResults } from './turn-results'
import { UserBubble } from './user-bubble'

type ConversationTurnProps = {
  turn: TranscriptTurn
  interactions: ReadonlyMap<string, TranscriptInteraction>
  toolTasks: ReadonlyMap<string, TranscriptTask>
  latest?: boolean | undefined
  onRegenerate?: ((turn: TranscriptTurn) => void) | undefined
  regenerateDisabled?: boolean | undefined
  onContinue?: ((turn: TranscriptTurn) => void) | undefined
  continueDisabled?: boolean | undefined
  onFork?: ((turn: TranscriptTurn) => void) | undefined
  forkDisabled?: boolean | undefined
  onEdit?: ((turn: TranscriptTurn) => void) | undefined
  editDisabled?: boolean | undefined
  /** 给了就在这一轮结束后显示反馈入口；只交给最新、可写的一轮。 */
  onFeedback?: ((promptId: string, body: FeedbackIn) => Promise<void>) | undefined
  hiddenFrameIds?: ReadonlySet<string> | undefined
}

const isSettled = (turn: TranscriptTurn) => turn.state !== 'running' && turn.state !== 'queued'

export const ConversationTurn = memo(function ConversationTurn({
  continueDisabled,
  editDisabled,
  forkDisabled,
  hiddenFrameIds,
  interactions,
  latest = false,
  onContinue,
  onEdit,
  onFeedback,
  onFork,
  onRegenerate,
  regenerateDisabled,
  toolTasks,
  turn,
}: ConversationTurnProps) {
  const settled = isSettled(turn)
  const entries = turn.steps.flatMap((step) => step.frames.map((frame) => ({ frame, step })))
  const lastUserFrameIndex = entries.findLastIndex(
    ({ frame }) => frame.kind === 'text' && frame.role === 'user' && frame.taskId === undefined,
  )
  const copyText = entries
    .slice(lastUserFrameIndex + 1)
    .flatMap(({ frame }) =>
      frame.kind === 'text' && frame.role === 'assistant' && frame.text.trim().length > 0
        ? [frame.text]
        : [],
    )
    .join('\n\n')
  const liveFrameId = settled ? undefined : turn.steps.at(-1)?.frames.at(-1)?.frameId
  const shown =
    hiddenFrameIds === undefined
      ? entries
      : entries.filter(({ frame }) => !hiddenFrameIds.has(frame.frameId))
  const blocks = groupActivityCards(groupTurnEntries(shown))
  const results = settled ? turnResults(entries.map(({ frame }) => frame)) : []
  const edit = onEdit === undefined ? undefined : () => onEdit(turn)
  const fork = onFork === undefined ? undefined : () => onFork(turn)
  const regenerate = onRegenerate === undefined ? undefined : () => onRegenerate(turn)
  const continueRun = onContinue === undefined ? undefined : () => onContinue(turn)
  const failed = turn.error !== undefined
  const promptId = turn.triggerPromptId
  const submitFeedback =
    settled && onFeedback !== undefined && promptId !== undefined
      ? (body: FeedbackIn) => onFeedback(promptId, body)
      : undefined

  const actionRows = (feedback?: ReactNode) => (
    <>
      {settled && copyText !== '' ? (
        <TurnActions
          className={
            latest ? undefined : 'absolute inset-x-0 top-full pt-0.5 touch:static touch:pt-0'
          }
          copyText={copyText}
          endedAt={turn.endedAt}
          feedback={failed ? undefined : feedback}
          forkDisabled={forkDisabled}
          onFork={fork}
          onRegenerate={failed ? undefined : regenerate}
          regenerateDisabled={regenerateDisabled}
          revealed={latest}
          usage={turn.usage}
        />
      ) : null}
      {turn.error !== undefined && latest ? (
        <RunFailedNotice
          continueDisabled={continueDisabled}
          error={turn.error}
          feedback={feedback}
          onContinue={continueRun}
        />
      ) : null}
    </>
  )

  const frameOf = ({ frame }: TurnEntry) => (
    <TurnFrame
      frame={frame}
      interactions={interactions}
      key={frame.frameId}
      live={frame.frameId === liveFrameId}
      toolTasks={toolTasks}
    />
  )

  return (
    <article className="group relative flex flex-col gap-3" aria-label={`第 ${turn.ordinal} 轮`}>
      {turn.content.length > 0 ? (
        <UserBubble content={turn.content} editDisabled={editDisabled} onEdit={edit} />
      ) : null}
      {blocks.map((block) =>
        block.kind === 'entry' ? (
          frameOf(block.entry)
        ) : (
          <ActivityCard key={block.cardId}>
            {block.nodes.map((node) =>
              node.kind === 'run' ? (
                <ActivityRun
                  interactions={interactions}
                  items={node.items}
                  key={node.runId}
                  liveFrameId={liveFrameId}
                  settled={settled}
                  toolTasks={toolTasks}
                />
              ) : (
                frameOf(node.entry)
              ),
            )}
          </ActivityCard>
        ),
      )}
      {results.length === 0 ? null : <TurnResultList results={results} />}
      {submitFeedback === undefined ? (
        actionRows()
      ) : (
        <TurnFeedback key={promptId} onSubmit={submitFeedback} turn={turn}>
          {actionRows}
        </TurnFeedback>
      )}
      {turn.state === 'queued' ? (
        <p className="text-body-sm text-chat-muted-text">排队中，等待上一条完成</p>
      ) : null}
    </article>
  )
})
