import type { Turn } from '@soutlu/cue-sdk'
import { memo, type ReactNode } from 'react'
import type { FeedbackIn } from '../feedback.api'
import { ActivityCard } from './activity-card'
import { groupActivityCards, groupTurnEntries, type TurnEntry } from './activity-group'
import { ActivityRun } from './activity-run'
import { TurnActions } from './turn-actions'
import { TurnFeedback } from './turn-feedback'
import { RunFailedNotice, TurnItem } from './turn-item'
import { openerOf, repliesOf, type BackgroundTasks } from './turn-items'
import { TurnResultList } from './turn-result-list'
import { turnResults } from './turn-results'
import { UserBubble } from './user-bubble'

type ConversationTurnProps = {
  turn: Turn
  backgroundTasks: BackgroundTasks
  latest?: boolean | undefined
  onRegenerate?: ((turn: Turn) => void) | undefined
  regenerateDisabled?: boolean | undefined
  onContinue?: ((turn: Turn) => void) | undefined
  continueDisabled?: boolean | undefined
  onFork?: ((turn: Turn) => void) | undefined
  forkDisabled?: boolean | undefined
  onEdit?: ((turn: Turn) => void) | undefined
  editDisabled?: boolean | undefined
  /** 给了就在这一轮结束后显示反馈入口；只交给最新、可写的一轮。 */
  onFeedback?: ((promptId: string, body: FeedbackIn) => Promise<void>) | undefined
  hiddenItemIds?: ReadonlySet<string> | undefined
}

export const ConversationTurn = memo(function ConversationTurn({
  backgroundTasks,
  continueDisabled,
  editDisabled,
  forkDisabled,
  hiddenItemIds,
  latest = false,
  onContinue,
  onEdit,
  onFeedback,
  onFork,
  onRegenerate,
  regenerateDisabled,
  turn,
}: ConversationTurnProps) {
  const settled = turn.status === 'ended'
  const opener = openerOf(turn)
  const replies = repliesOf(turn)
  const copyText = replies
    .slice(replies.findLastIndex((item) => item.type === 'user_message') + 1)
    .flatMap((item) =>
      item.type === 'assistant_message' && item.text.trim().length > 0 ? [item.text] : [],
    )
    .join('\n\n')
  const newest = replies.at(-1)
  const liveItemId =
    !settled && newest?.step_index === turn.steps.at(-1)?.index ? newest?.item_id : undefined
  const steps = new Map(turn.steps.map((step) => [step.index, step]))
  const entries = replies
    .filter((item) => hiddenItemIds?.has(item.item_id) !== true)
    .map((item) => ({
      item,
      step: item.step_index === undefined ? undefined : steps.get(item.step_index),
    }))
  const blocks = groupActivityCards(groupTurnEntries(entries))
  const results = settled ? turnResults(replies) : []
  const edit = onEdit === undefined ? undefined : () => onEdit(turn)
  const fork = onFork === undefined ? undefined : () => onFork(turn)
  const regenerate = onRegenerate === undefined ? undefined : () => onRegenerate(turn)
  const continueRun = onContinue === undefined ? undefined : () => onContinue(turn)
  const failed = turn.error !== undefined
  const promptId = opener?.prompt_ids[0]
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
          endedAt={turn.ended_at}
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

  const rowOf = ({ item }: TurnEntry) => (
    <TurnItem
      backgroundTasks={backgroundTasks}
      item={item}
      key={item.item_id}
      live={item.item_id === liveItemId}
    />
  )

  return (
    <article className="group relative flex flex-col gap-3" aria-label={`第 ${turn.ordinal} 轮`}>
      {opener === undefined || opener.content.length === 0 ? null : (
        <UserBubble content={opener.content} editDisabled={editDisabled} onEdit={edit} />
      )}
      {blocks.map((block) =>
        block.kind === 'entry' ? (
          rowOf(block.entry)
        ) : (
          <ActivityCard key={block.cardId}>
            {block.nodes.map((node) =>
              node.kind === 'run' ? (
                <ActivityRun
                  backgroundTasks={backgroundTasks}
                  items={node.items}
                  key={node.runId}
                  liveItemId={liveItemId}
                  settled={settled}
                />
              ) : (
                rowOf(node.entry)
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
    </article>
  )
})
