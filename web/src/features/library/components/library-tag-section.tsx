import { useRef, useState } from 'react'
import { ApiError, errorMessageOf } from '@/shared/api/client'
import { Icon } from '@/shared/icons'
import { Button } from '@/shared/ui/button'
import { toast } from '@/shared/ui/toast'
import { aiDimensionNamesOf, hasAiTags, type TagIndex } from '../library-tags'
import { tagFailureReasonOf, type TagLibrary } from '../reference-labels'
import { isTaggingBusy, type TagError, type TagStatus } from '../references.api'
import { InlineConfirm } from './inline-confirm'
import { useInlineConfirm } from './inline-confirm-scope'
import { CardAction, CardHead, CardStatus, COMPACT_ACTION_CLASS } from './library-card-head'
import { TagRows } from './library-tag-editor'

/** 确认句里的「✦」。 */
export function AiMark() {
  return <Icon className="shrink-0" decorative name="sparkles" size="xs" />
}

type TagSectionProps = {
  library: TagLibrary
  index: TagIndex
  /** 服务端的标签；保存中界面先按草稿显示。 */
  value: readonly string[]
  /** 整份替换标签，失败时抛错。 */
  save: (tagIds: string[]) => Promise<unknown>
  /** 保存撞上 409（正在打标）后刷新服务端状态。 */
  onSaveConflict: () => void
  editable: boolean
  tagStatus: TagStatus
  tagError: TagError | null
  /** 参考视频拆解进行中：AI 维度不让改；还没打过标时卡片头写「拆解后自动打标」。 */
  breakdownPending: boolean
  canRetag: boolean
  retagPending: boolean
  /** 提交重新打标；自己处理失败提示，不抛错。 */
  onRetag: () => Promise<unknown>
  /** 外部要求点亮 AI 维度（另一张卡的「重新拆解」）。 */
  highlightAi: boolean
  aiHint: string
}

/** 标签区：卡片头「标签」与右侧的状态 / 操作，加维度行；不带卡片外壳。 */
export function TagSection({
  library,
  index,
  value,
  save,
  onSaveConflict,
  editable,
  tagStatus,
  tagError,
  breakdownPending,
  canRetag,
  retagPending,
  onRetag,
  highlightAi,
  aiHint,
}: TagSectionProps) {
  const { shown, change } = useTagDraft(value, save, onSaveConflict)
  const retagTriggerRef = useRef<HTMLButtonElement>(null)
  const confirm = useInlineConfirm('retag', retagTriggerRef)
  const [hovering, setHovering] = useState(false)
  const tagging = isTaggingBusy(tagStatus)
  const aiNames = aiDimensionNamesOf(index)
  const retag = () => confirm.settle(onRetag)
  const ask = () => {
    setHovering(false)
    confirm.ask()
  }

  let aside = null
  if (confirm.open)
    aside = (
      <InlineConfirm
        action="重新打标"
        label={`重写${aiNames === '' ? ' AI 打' : aiNames}的标签，含手动修改`}
        message={
          <>
            重写带 <AiMark /> 的标签，含手动修改
          </>
        }
        onCancel={confirm.cancel}
        onConfirm={retag}
        pending={retagPending}
        size="compact"
      />
    )
  else if (tagging) aside = <CardStatus tone="busy">打标中</CardStatus>
  else if (tagStatus === 'failed')
    aside = (
      <>
        <CardStatus reason={tagFailureReasonOf(tagError, library)} tone="failed">
          打标失败
        </CardStatus>
        {canRetag ? (
          <Button
            className={COMPACT_ACTION_CLASS}
            loading={retagPending}
            onClick={hasAiTags(index, shown) ? ask : () => void onRetag()}
            ref={retagTriggerRef}
            size="md"
            variant="inverted"
          >
            重试
          </Button>
        ) : null}
      </>
    )
  else if (breakdownPending && tagStatus === null)
    aside = <CardStatus tone="muted">拆解后自动打标</CardStatus>
  else if (canRetag)
    aside = (
      <CardAction
        icon="sparkles"
        onClick={ask}
        onPointerEnter={() => setHovering(true)}
        onPointerLeave={() => setHovering(false)}
        ref={retagTriggerRef}
      >
        重新打标
      </CardAction>
    )
  const retagShown = canRetag && !confirm.open && !tagging && tagStatus !== 'failed'

  return (
    <div className="grid gap-2">
      <CardHead title="标签">{aside}</CardHead>
      <TagRows
        aiHint={aiHint}
        aiPending={breakdownPending}
        editable={editable}
        highlightAi={highlightAi || confirm.open || (hovering && retagShown)}
        index={index}
        onChange={change}
        tagging={tagging}
        value={shown}
      />
    </div>
  )
}

const isConflict = (error: unknown) => error instanceof ApiError && error.status === 409

/**
 * 标签改动先在界面生效，再串行保存：同一时刻只发一个请求，期间的多次改动只留最后一次，
 * 上一个请求结束后接着发；都存完后改回显示服务端的值。失败时丢掉草稿，回到服务端的值。
 */
function useTagDraft(
  value: readonly string[],
  save: (tagIds: string[]) => Promise<unknown>,
  onConflict: () => void,
) {
  const [draft, setDraft] = useState<string[] | null>(null)
  const savingRef = useRef(false)
  const queuedRef = useRef<string[] | null>(null)

  const drain = async () => {
    savingRef.current = true
    try {
      for (let next = queuedRef.current; next !== null; next = queuedRef.current) {
        queuedRef.current = null
        await save(next)
      }
      setDraft(null)
    } catch (error) {
      queuedRef.current = null
      setDraft(null)
      if (isConflict(error)) {
        toast.error('正在打标，标签无法保存；请在打标完成后重试')
        onConflict()
      } else toast.error(errorMessageOf(error, '标签保存失败'))
    } finally {
      savingRef.current = false
    }
  }

  const change = (next: string[]) => {
    setDraft(next)
    queuedRef.current = next
    if (!savingRef.current) void drain()
  }

  return { change, shown: draft ?? value }
}
