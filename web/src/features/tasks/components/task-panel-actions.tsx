import type { ComponentProps } from 'react'
import { errorMessageOf } from '@/shared/api/client'
import type { IconName } from '@/shared/icons'
import { formatFullTime } from '@/shared/lib/date-time'
import { formatRelativeTime } from '@/shared/lib/relative-time'
import { Button } from '@/shared/ui/button'
import { InlineAlert } from '@/shared/ui/inline-alert'
import {
  MenuItem,
  MenuLabel,
  MenuRoot,
  MenuSeparator,
  MenuSurface,
  MenuTrigger,
} from '@/shared/ui/menu'
import { StatusBadge } from '@/shared/ui/status-badge'
import { TooltipContent, TooltipRoot, TooltipTrigger } from '@/shared/ui/tooltip'
import type { TaskAction, TaskPanelActions } from '../task-actions'
import type { TaskConversationOptions, TaskCreationStarter } from '../task-creation'
import { versionLabel } from '../task-labels'
import { nextVersionOf, type Task } from '../tasks.api'
import { ACTION_LOOKS, startBlockedOf } from './task-action-looks'
import type { TaskActionRunner } from './use-task-action-runner'

type ButtonVariant = 'inverted' | 'tonal' | 'ghost' | 'outlined'

// 表决类的按钮只写字，不配图标
const TEXT_ONLY: ReadonlySet<TaskAction> = new Set(['claim', 'requestChanges', 'accept', 'publish'])

/** 底部栏右侧按钮的留白；窄时不带图标。 */
export const BAR_BUTTON = 'text-ui px-3 group-data-[size=narrow]/panel:[&>svg]:hidden'
export const BAR_BUTTON_FILLED =
  'text-ui px-5 group-data-[size=narrow]/panel:px-3.5 group-data-[size=narrow]/panel:[&>svg]:hidden'

type TaskActionButtonsProps = {
  task: Task
  actions: TaskPanelActions
  runner: TaskActionRunner
  /** 制作人整理的素材还没存完。 */
  savingMaterials: boolean
  /** 有 `agent:run` 才能开始创作。 */
  canRun: boolean
  creation: TaskCreationStarter
}

/** 底部栏右侧的按钮：次要动作没有底色，主要动作里最后一个是深色主按钮，其余浅底。 */
export function TaskActionButtons({
  actions,
  canRun,
  creation,
  runner,
  savingMaterials,
  task,
}: TaskActionButtonsProps) {
  const render = (action: TaskAction, variant: ButtonVariant) => {
    if (action === 'startCreation') {
      return (
        <StartCreation
          blocked={startBlockedOf(canRun, savingMaterials)}
          creation={creation}
          key={action}
          task={task}
          variant={variant}
        />
      )
    }
    const look = ACTION_LOOKS[action]
    const label = action === 'deliver' ? `上传${versionLabel(nextVersionOf(task))}` : look.label
    const blocked = actions.blocked[action]
    if (blocked !== undefined) {
      return (
        <BlockedButton
          icon={look.icon}
          key={action}
          label={label}
          reason={blocked}
          variant={variant}
        />
      )
    }
    return (
      <Button
        className={variant === 'ghost' ? BAR_BUTTON : BAR_BUTTON_FILLED}
        data-action={action}
        key={action}
        loading={runner.busy(action)}
        onClick={() => runner.trigger(action)}
        size="md"
        variant={variant}
        {...(TEXT_ONLY.has(action) ? {} : { leadingIcon: look.icon })}
      >
        {label}
      </Button>
    )
  }
  return (
    <>
      {actions.secondary.map((action) => render(action, 'ghost'))}
      {actions.primary.map((action, index) =>
        render(action, index === actions.primary.length - 1 ? 'inverted' : 'tonal'),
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
          className={variant === 'ghost' ? BAR_BUTTON : BAR_BUTTON_FILLED}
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
  /** 不能用时的原因（没有权限、素材没存完），能用为 null。 */
  blocked: string | null
  creation: TaskCreationStarter
  variant: ButtonVariant
}

/**
 * 开始创作：跳去把这张单的内容填进输入框，由用户确认后发送。待修改的单有本人挂着的对话时，先选在哪段对话里继续，
 * 或新开对话。
 */
export function StartCreation({ blocked, creation, task, variant }: StartCreationProps) {
  if (blocked !== null) {
    return <BlockedButton icon="sparkles" label="开始创作" reason={blocked} variant={variant} />
  }
  const startNew = () => creation.open(task.id, null)
  if (task.stage !== 'changes_requested') {
    return <StartButton onClick={startNew} variant={variant} />
  }
  return creation.conversations(task.id, (conversations) =>
    conversations.items?.length === 0 ? (
      <StartButton onClick={startNew} variant={variant} />
    ) : (
      <MenuRoot>
        <MenuTrigger asChild>
          <StartButton variant={variant} />
        </MenuTrigger>
        <MenuSurface align="end" className="max-w-96" side="top">
          <MenuLabel>选择继续修改的对话</MenuLabel>
          <ConversationOptions
            conversations={conversations}
            onPick={(conversationId) => creation.open(task.id, conversationId)}
          />
          <MenuSeparator />
          <MenuItem icon="add" onSelect={startNew}>
            新开对话
          </MenuItem>
        </MenuSurface>
      </MenuRoot>
    ),
  )
}

// 作菜单的触发按钮时，菜单经由这里透传的属性挂上 ref 与开合事件
function StartButton(props: Omit<ComponentProps<typeof Button>, 'children'>) {
  return (
    <Button className={BAR_BUTTON_FILLED} leadingIcon="sparkles" size="md" {...props}>
      开始创作
    </Button>
  )
}

/** 本人挂在单下的对话，最近更新的在前；读取中与读取失败时给说明。 */
function ConversationOptions({
  conversations: { error, items, pending, retry },
  onPick,
}: {
  conversations: TaskConversationOptions
  onPick: (conversationId: string) => void
}) {
  if (pending) {
    return (
      <p className="px-2 py-1.5 text-body-sm text-on-surface-variant" role="status">
        正在读取对话…
      </p>
    )
  }
  if (error !== null) {
    return (
      <>
        <InlineAlert className="px-2 py-1.5" message={errorMessageOf(error, '读取对话失败')} />
        <MenuItem onSelect={retry}>重新读取</MenuItem>
      </>
    )
  }
  return [...(items ?? [])]
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
    .map((conversation) => (
      <MenuItem
        key={conversation.id}
        onSelect={() => onPick(conversation.id)}
        trailing={
          <span className="flex items-center gap-2">
            {conversation.status === 'idle' ? (
              '暂无运行记录'
            ) : (
              <StatusBadge appearance="label" kind="conversation" status={conversation.status} />
            )}
            <time dateTime={conversation.updatedAt} title={formatFullTime(conversation.updatedAt)}>
              {formatRelativeTime(conversation.updatedAt)}
            </time>
          </span>
        }
      >
        {conversation.title}
      </MenuItem>
    ))
}
