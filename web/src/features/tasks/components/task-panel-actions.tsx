import { useState } from 'react'
import { errorMessageOf } from '@/shared/api/client'
import type { IconName } from '@/shared/icons'
import { Button } from '@/shared/ui/button'
import { InlineAlert } from '@/shared/ui/inline-alert'
import { MenuItem, MenuLabel, MenuRoot, MenuSurface, MenuTrigger } from '@/shared/ui/menu'
import { toast } from '@/shared/ui/toast'
import { TooltipContent, TooltipRoot, TooltipTrigger } from '@/shared/ui/tooltip'
import type { TaskAction, TaskPanelActions } from '../task-actions'
import { buildTaskCreationDraft, type TaskCreationStarter } from '../task-creation'
import type { Task } from '../tasks.api'
import { ACTION_LOOKS, startBlockedOf } from './task-action-looks'
import type { ProductImageSaving } from './use-product-image-drafts'
import type { TaskActionRunner } from './use-task-action-runner'

type ButtonVariant = 'inverted' | 'outlined'

type TaskActionButtonsProps = {
  task: Task
  actions: TaskPanelActions
  runner: TaskActionRunner
  /** 制作人改产品图的保存状态。 */
  images: ProductImageSaving
  /** 有 `agent:run` 才能开始创作。 */
  canRun: boolean
  creation: TaskCreationStarter
}

/** 底部动作行的按钮：次要动作描边，主要动作里最后一个是深色主按钮，其余描边。 */
export function TaskActionButtons({
  actions,
  canRun,
  creation,
  images,
  runner,
  task,
}: TaskActionButtonsProps) {
  const render = (action: TaskAction, variant: ButtonVariant) => {
    if (action === 'startCreation') {
      return (
        <StartCreation
          blocked={startBlockedOf(canRun, images)}
          creation={creation}
          key={action}
          task={task}
          variant={variant}
        />
      )
    }
    if (action === 'saveImages') {
      return (
        <span className="flex items-center gap-2" key={action}>
          {images.busy ? (
            <span className="text-caption text-on-surface-muted" role="status">
              产品图添加中
            </span>
          ) : null}
          <Button
            disabled={images.busy}
            leadingIcon={ACTION_LOOKS.saveImages.icon}
            loading={images.saving}
            onClick={() => void images.save()}
            size="md"
            variant={variant}
          >
            {ACTION_LOOKS.saveImages.label}
          </Button>
        </span>
      )
    }
    const look = ACTION_LOOKS[action]
    const blocked = actions.blocked[action]
    if (blocked !== undefined) {
      return (
        <BlockedButton
          icon={look.icon}
          key={action}
          label={look.label}
          reason={blocked}
          variant={variant}
        />
      )
    }
    return (
      <Button
        key={action}
        leadingIcon={look.icon}
        loading={runner.busy(action)}
        onClick={() => runner.trigger(action)}
        size="md"
        variant={variant}
      >
        {look.label}
      </Button>
    )
  }
  return (
    <>
      {actions.secondary.map((action) => render(action, 'outlined'))}
      {actions.primary.map((action, index) =>
        render(action, index === actions.primary.length - 1 ? 'inverted' : 'outlined'),
      )}
    </>
  )
}

/** 不可用的按钮，悬停或聚焦时说明原因。 */
function BlockedButton({
  icon,
  label,
  reason,
  variant,
}: {
  icon: IconName
  label: string
  reason: string
  variant: ButtonVariant
}) {
  // 原生 disabled 的按钮收不到指针事件，提示出不来；用 aria-disabled 并吞掉点击
  return (
    <TooltipRoot>
      <TooltipTrigger asChild>
        <Button
          aria-disabled
          leadingIcon={icon}
          onClick={(event) => event.preventDefault()}
          size="md"
          variant={variant}
        >
          {label}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{reason}</TooltipContent>
    </TooltipRoot>
  )
}

type StartCreationProps = {
  task: Task
  /** 不能用时的原因（没有权限、产品图没保存），能用为 null。 */
  blocked: string | null
  creation: TaskCreationStarter
  variant: ButtonVariant
}

/** 开始创作：选一个 Agent，用这张单的文字、产品图和已转存的参考视频新开一段对话。 */
export function StartCreation({ blocked, creation, task, variant }: StartCreationProps) {
  const [starting, setStarting] = useState(false)
  const { agents } = creation
  if (blocked !== null) {
    return <BlockedButton icon="sparkles" label="开始创作" reason={blocked} variant={variant} />
  }

  const start = async (agentId: string) => {
    setStarting(true)
    try {
      await creation.start(buildTaskCreationDraft(task), agentId)
    } catch (cause) {
      toast.error(errorMessageOf(cause, '开始创作失败'))
    } finally {
      setStarting(false)
    }
  }

  return (
    <MenuRoot>
      <MenuTrigger asChild>
        <Button leadingIcon="sparkles" loading={starting} size="md" variant={variant}>
          开始创作
        </Button>
      </MenuTrigger>
      <MenuSurface align="end" className="max-w-72" side="top">
        <MenuLabel>选择 Agent</MenuLabel>
        {agents.pending ? (
          <p className="px-2 py-1.5 text-body-sm text-on-surface-variant" role="status">
            正在读取 Agent…
          </p>
        ) : agents.error !== null ? (
          <>
            <InlineAlert
              className="px-2 py-1.5"
              message={errorMessageOf(agents.error, '读取 Agent 列表失败')}
            />
            <MenuItem onSelect={agents.retry}>重新读取</MenuItem>
          </>
        ) : agents.items !== undefined && agents.items.length > 0 ? (
          agents.items.map((agent) => (
            <MenuItem icon="agent" key={agent.id} onSelect={() => void start(agent.id)}>
              {agent.name}
            </MenuItem>
          ))
        ) : (
          <p className="px-2 py-1.5 text-body-sm text-on-surface-variant" role="status">
            暂无可用 Agent
          </p>
        )}
      </MenuSurface>
    </MenuRoot>
  )
}
