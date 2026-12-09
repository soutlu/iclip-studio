import { useId } from 'react'
import { errorMessageOf } from '@/shared/api/client'
import type { AgentUpdateIn } from '@/shared/api/generated/types.gen'
import { Switch } from '@/shared/ui/switch'
import { toast } from '@/shared/ui/toast'
import { categoryChoices } from '../agent-category'
import { useUpdateAgent, type Agent, type AgentDetail } from '../agents.api'
import { CategoryChips } from './category-chips'

const ROW_LABEL_CLASS =
  'flex h-(--control-height-compact) w-14 shrink-0 items-center text-body font-semibold text-on-surface'

type AgentPropertyRowsProps = {
  agents: readonly Agent[]
  category: string | null
  onCategoryChange: (category: string | null) => void
  listed: boolean
  onListedChange: (listed: boolean) => void
  disabled: boolean
}

/** 「分类」「上架」两行：编辑时立刻保存，新建时只改表单里的值，由调用方决定。 */
export function AgentPropertyRows({
  agents,
  category,
  disabled,
  listed,
  onCategoryChange,
  onListedChange,
}: AgentPropertyRowsProps) {
  const baseId = useId()
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-start gap-4">
        <span className={ROW_LABEL_CLASS} id={`${baseId}-category`}>
          分类
        </span>
        <CategoryChips
          choices={categoryChoices(agents, category)}
          disabled={disabled}
          labelId={`${baseId}-category`}
          onChange={onCategoryChange}
          value={category}
        />
      </div>
      <div className="flex items-center gap-4">
        <span className={ROW_LABEL_CLASS} id={`${baseId}-listed`}>
          上架
        </span>
        {listed ? null : (
          <span className="min-w-0 text-body-sm text-on-surface-faint">仅子 Agent</span>
        )}
        <Switch
          aria-labelledby={`${baseId}-listed`}
          checked={listed}
          className="ml-auto"
          disabled={disabled}
          onCheckedChange={onListedChange}
        />
      </div>
    </div>
  )
}

/**
 * 已有 Agent 的分类与上架：改了立刻保存，只带改的那一项，不经过草稿。
 * 请求期间先显示要保存的值，失败时回到服务器上的值并提示。
 */
export function AgentPropertiesEditor({
  agent,
  agents,
  disabled,
}: {
  agent: AgentDetail
  agents: readonly Agent[]
  disabled: boolean
}) {
  const update = useUpdateAgent()
  const pending: AgentUpdateIn = update.isPending ? update.variables.changes : {}
  const save = async (changes: AgentUpdateIn, success: string) => {
    try {
      await update.mutateAsync({ changes, id: agent.id })
      toast.success(success)
    } catch (error) {
      toast.error(errorMessageOf(error, '保存失败，请重试'))
    }
  }
  return (
    <AgentPropertyRows
      agents={agents}
      category={pending.category === undefined ? agent.category : pending.category}
      disabled={disabled || update.isPending}
      listed={pending.listed ?? agent.listed}
      onCategoryChange={(category) => {
        if (category !== agent.category) void save({ category }, '分类已更新')
      }}
      onListedChange={(listed) => void save({ listed }, listed ? '已上架' : '已下架')}
    />
  )
}
