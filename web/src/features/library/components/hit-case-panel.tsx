import { useRef, useState } from 'react'
import { ApiError, errorMessageOf } from '@/shared/api/client'
import { hasPermission, PERMISSION, useUser } from '@/shared/auth'
import { Icon } from '@/shared/icons'
import { formatRelativeTime } from '@/shared/lib/relative-time'
import { Button } from '@/shared/ui/button'
import { ListError } from '@/shared/ui/list-state'
import { toast } from '@/shared/ui/toast'
import { TooltipContent, TooltipRoot, TooltipTrigger } from '@/shared/ui/tooltip'
import { HIT_CASE_AI_HINT, INELIGIBLE_HINTS } from '../hit-case-labels'
import {
  useAddHitCase,
  useHitCaseState,
  useRemoveHitCase,
  useReplaceHitCaseTags,
  useRetagHitCase,
  type HitCaseEntry,
  type HitCaseIneligible,
} from '../hit-cases.api'
import { isAiDimension, type TagIndex } from '../library-tags'
import { useLibraryTags } from '../library-tags.api'
import { InlineConfirm } from './inline-confirm'
import { useInlineConfirm } from './inline-confirm-scope'
import { COMPACT_ACTION_CLASS, DETAIL_CARD_CLASS } from './library-card-head'
import { TagRows } from './library-tag-editor'
import { TagSection } from './library-tag-section'

const REMOVE_MESSAGE = '移出后标签一并删除，之后仍可重新加入'

const isConflict = (error: unknown) => error instanceof ApiError && error.status === 409

/** 爆款素材页签每种状态都摆在这样一张浮起卡片里。 */
const PANEL_CARD_CLASS = `${DETAIL_CARD_CLASS} grid gap-3 p-4`

export function HitCasePanelSkeleton() {
  return (
    <div aria-label="正在读取爆款素材状态" className={PANEL_CARD_CLASS} role="status">
      <span className="h-4 w-4/5 animate-pulse rounded-xs bg-surface-container" />
      <span className="h-4 w-3/5 animate-pulse rounded-xs bg-surface-container" />
      <span className="mt-2 h-(--control-height-lg) animate-pulse rounded-sm bg-surface-container" />
    </div>
  )
}

export function HitCasePanel({ jobId }: { jobId: string }) {
  const state = useHitCaseState(jobId)
  const tags = useLibraryTags()
  if (state.isError)
    return (
      <div className={PANEL_CARD_CLASS}>
        <ListError
          message={errorMessageOf(state.error, '读取爆款素材状态失败')}
          onRetry={() => void state.refetch()}
        />
      </div>
    )
  if (tags.isError)
    return (
      <div className={PANEL_CARD_CLASS}>
        <ListError
          message={errorMessageOf(tags.error, '读取标签失败')}
          onRetry={() => void tags.refetch()}
        />
      </div>
    )
  if (state.data === undefined || tags.data === undefined) return <HitCasePanelSkeleton />
  const { entry, ineligibleReason } = state.data
  if (entry !== null)
    return <AddedPanel entry={entry} index={tags.data.index} jobId={jobId} key="added" />
  return <AddPanel index={tags.data.index} ineligible={ineligibleReason} jobId={jobId} key="add" />
}

function AddPanel({
  jobId,
  index,
  ineligible,
}: {
  jobId: string
  index: TagIndex
  ineligible: HitCaseIneligible | null
}) {
  const [draft, setDraft] = useState<string[]>([])
  const add = useAddHitCase(jobId)
  const state = useHitCaseState(jobId)
  const manual = { ...index, dimensions: index.dimensions.filter((one) => !isAiDimension(one)) }

  const submit = () =>
    add.mutate(draft, {
      onError: (error) => {
        toast.error(errorMessageOf(error, '加入爆款素材库失败'))
        void state.refetch()
      },
      onSuccess: () => toast.success('已加入爆款素材库'),
    })

  return (
    <div className={PANEL_CARD_CLASS}>
      <p className="text-body-sm text-on-surface-variant">
        加入后，AI 按所在对话的新片执行方案自动打标
      </p>
      {ineligible === null ? (
        <>
          <TagRows
            aiHint={HIT_CASE_AI_HINT}
            aiPending={false}
            editable={!add.isPending}
            highlightAi={false}
            index={manual}
            onChange={setDraft}
            tagging={false}
            value={draft}
          />
          <Button
            className="w-full"
            leadingIcon="add"
            loading={add.isPending}
            onClick={submit}
            variant="outlined"
          >
            加入爆款素材库
          </Button>
        </>
      ) : (
        <IneligibleButton reason={ineligible} />
      )}
    </div>
  )
}

function IneligibleButton({ reason }: { reason: HitCaseIneligible }) {
  const [hint, setHint] = useState(false)
  return (
    <TooltipRoot onOpenChange={setHint} open={hint}>
      <TooltipTrigger
        asChild
        onClick={(event) => {
          event.preventDefault()
          setHint(true)
        }}
      >
        <Button
          aria-disabled="true"
          className="w-full aria-disabled:cursor-default aria-disabled:text-on-surface-faint"
          leadingIcon="add"
          variant="outlined"
        >
          加入爆款素材库
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top">{INELIGIBLE_HINTS[reason]}</TooltipContent>
    </TooltipRoot>
  )
}

function AddedPanel({
  jobId,
  entry,
  index,
}: {
  jobId: string
  entry: HitCaseEntry
  index: TagIndex
}) {
  const { data: user } = useUser()
  const state = useHitCaseState(jobId)
  const replace = useReplaceHitCaseTags(jobId)
  const retag = useRetagHitCase(jobId)
  const remove = useRemoveHitCase(jobId)
  const removeTriggerRef = useRef<HTMLButtonElement>(null)
  const removeConfirm = useInlineConfirm('hit-case-remove', removeTriggerRef)
  const canRetag =
    hasPermission(user, PERMISSION.generationSubmit) &&
    (entry.tagStatus === 'completed' || entry.tagStatus === 'failed')

  const submitRetag = () =>
    retag.mutateAsync().catch((error: unknown) => {
      if (isConflict(error)) {
        toast.error('该视频正在打标，无法重新打标；请在打标完成后重试')
        void state.refetch()
      } else toast.error(errorMessageOf(error, '重新打标提交失败'))
    })

  const submitRemove = () =>
    remove.mutateAsync().then(
      () => toast.success('已移出爆款素材库'),
      (error: unknown) => toast.error(errorMessageOf(error, '移出失败')),
    )

  const added = formatRelativeTime(entry.addedAt)

  return (
    <div className={PANEL_CARD_CLASS}>
      <TagSection
        aiHint={HIT_CASE_AI_HINT}
        breakdownPending={false}
        canRetag={canRetag}
        editable
        highlightAi={false}
        index={index}
        library="hit-cases"
        onRetag={submitRetag}
        onSaveConflict={() => void state.refetch()}
        retagPending={retag.isPending}
        save={(tagIds) => replace.mutateAsync(tagIds)}
        tagError={entry.tagError}
        tagStatus={entry.tagStatus}
        value={entry.tagIds}
      />
      <div className="flex min-h-(--control-height-compact) items-center gap-2 border-t border-hairline pt-3">
        {removeConfirm.open ? (
          <InlineConfirm
            action="移出"
            className="flex-1 justify-between"
            label={REMOVE_MESSAGE}
            message={REMOVE_MESSAGE}
            onCancel={removeConfirm.cancel}
            onConfirm={() => removeConfirm.settle(submitRemove)}
            pending={remove.isPending}
            size="compact"
          />
        ) : (
          <>
            <p className="flex min-w-0 flex-1 items-center gap-1.5 text-body-sm text-on-surface-variant">
              <Icon className="shrink-0 text-primary" decorative name="check" size="xs" />
              {entry.addedBy === null ? `${added}加入` : `${added}由 ${entry.addedBy} 加入`}
            </p>
            <Button
              className={`${COMPACT_ACTION_CLASS} text-on-surface-variant`}
              onClick={removeConfirm.ask}
              ref={removeTriggerRef}
              size="md"
              variant="ghost"
            >
              移出
            </Button>
          </>
        )}
      </div>
    </div>
  )
}
