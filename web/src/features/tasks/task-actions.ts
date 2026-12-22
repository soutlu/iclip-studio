import {
  TIKTOK_MAX_VIDEO_BYTES,
  TIKTOK_MAX_VIDEO_SIZE,
  WITHDRAW_BLOCKED,
  blocksWithdrawal,
  targetsTikTok,
  type Publication,
} from '@/shared/publications'
import { acceptedDeliveryOf, pendingDeliveryOf, type Task } from './tasks.api'

export type TaskAction =
  | 'deleteDraft'
  | 'withdraw'
  | 'unclaim'
  | 'withdrawDelivery'
  | 'cancelSchedule'
  | 'edit'
  | 'duplicate'
  | 'claim'
  | 'startCreation'
  | 'deliver'
  | 'saveImages'
  | 'requestChanges'
  | 'accept'
  | 'publish'
  | 'republish'

/**
 * 一张单当前能做的动作：`secondary` 是次要动作，`primary` 的最后一个是主按钮。`blocked` 里的动作照常显示但
 * 不能用，值是原因。在面板里的位置由 `panelActionsOf` 分。
 */
export type TaskActions = {
  secondary: readonly TaskAction[]
  primary: readonly TaskAction[]
  blocked: Partial<Record<TaskAction, string>>
}

/** 发布相关的输入：当前用户有没有发布权限，这张单的发布记录（还没读回来为 undefined）。 */
export type PublishContext = {
  canPublish: boolean
  publications: readonly Pick<Publication, 'deliveryId' | 'status'>[] | undefined
}

const none: TaskActions = { secondary: [], primary: [], blocked: {} }
const NO_PUBLISH: PublishContext = { canPublish: false, publications: undefined }

const PUBLISH_TOO_LARGE = `视频超过 ${TIKTOK_MAX_VIDEO_SIZE}，不能发布到 TikTok`

type PublishAction = { action: 'publish' | 'republish' | 'cancelSchedule'; blocked?: string }

/**
 * 已验收单上的发布动作，条件与后端一致：投放平台是 TikTok、验收通过的那一版带视频、有发布权限。发布记录
 * 读回来之前不给，免得先闪一下「发布」。没有记录可以发布，失败了可以重新发布，已排期可以取消排期，发布中
 * 与已发布没有动作；视频超过 TikTok 上限时不能发布。
 */
const publishActionOf = (
  task: Pick<Task, 'deliveries' | 'platform' | 'status'>,
  { canPublish, publications }: PublishContext,
): PublishAction | null => {
  const delivery = acceptedDeliveryOf(task)
  if (!canPublish || publications === undefined || !targetsTikTok(task.platform)) return null
  if (delivery?.video == null) return null
  const record = publications.find((item) => item.deliveryId === delivery.id)
  if (record?.status === 'scheduled') return { action: 'cancelSchedule' }
  if (record !== undefined && record.status !== 'failed') return null
  const action = record === undefined ? 'publish' : 'republish'
  return delivery.video.sizeBytes > TIKTOK_MAX_VIDEO_BYTES
    ? { action, blocked: PUBLISH_TOO_LARGE }
    : { action }
}

/**
 * 按角色和状态决定一张单有哪些动作。没有写权限（`canWrite` 为假）时没有动作。制作人有没保存的产品图
 * （`unsavedImages`）时，主按钮由「提交交付物」换成「保存产品图」。
 *
 * 待认领的单谁都可以认领，下单人自己也可以。待认领、进行中的单一版都没交付过时下单人可以撤回，交付过（不论
 * 那一版的结论，也包括放弃认领后回到待认领的）就不能。待验收时制作人可以撤回交付（待验收的那一版正在发布、
 * 已排期或已发布时不能），下单人可以提修改意见或验收通过。进行中与待验收时下单人也是制作人的，两组动作都给。
 * 已验收是终态，下单人只能复制为新单；有发布权限的人另有发布动作（见 `publishActionOf`），与是不是下单人、
 * 制作人无关。
 */
export function taskActionsOf(
  task: Pick<Task, 'status' | 'creator' | 'producer' | 'deliveries' | 'platform'>,
  userId: string | null,
  canWrite: boolean,
  unsavedImages = false,
  publish: PublishContext = NO_PUBLISH,
): TaskActions {
  if (!canWrite || userId === null) return none

  const creator = task.creator.id === userId
  const producer = task.producer?.id === userId
  const withdraw: TaskAction[] = task.deliveries.length === 0 ? ['withdraw'] : []
  switch (task.status) {
    case 'draft':
      return creator ? { ...none, secondary: ['deleteDraft'], primary: ['edit'] } : none
    case 'submitted':
      return creator
        ? { ...none, secondary: withdraw, primary: ['duplicate', 'claim'] }
        : { ...none, primary: ['claim'] }
    case 'producing': {
      const asProducer: TaskActions = producer
        ? {
            ...none,
            secondary: ['unclaim'],
            primary: ['startCreation', unsavedImages ? 'saveImages' : 'deliver'],
          }
        : none
      const asCreator: TaskActions = creator
        ? { ...none, secondary: withdraw, primary: ['duplicate'] }
        : none
      return {
        ...none,
        secondary: [...asProducer.secondary, ...asCreator.secondary],
        primary: [...asCreator.primary, ...asProducer.primary],
      }
    }
    case 'delivered': {
      const pending = pendingDeliveryOf(task)
      const published = pending !== null && blocksWithdrawal(publish.publications ?? [], pending.id)
      return {
        secondary: producer ? ['withdrawDelivery'] : [],
        primary: creator ? ['duplicate', 'requestChanges', 'accept'] : [],
        blocked: producer && published ? { withdrawDelivery: WITHDRAW_BLOCKED } : {},
      }
    }
    case 'accepted': {
      const publishing = publishActionOf(task, publish)
      const duplicate: TaskAction[] = creator ? ['duplicate'] : []
      if (publishing === null) return { ...none, primary: duplicate }
      if (publishing.action === 'cancelSchedule') {
        return { ...none, secondary: ['cancelSchedule'], primary: duplicate }
      }
      return {
        secondary: [],
        primary: [...duplicate, publishing.action],
        blocked:
          publishing.blocked === undefined ? {} : { [publishing.action]: publishing.blocked },
      }
    }
    case 'withdrawn':
      return creator ? { ...none, primary: ['duplicate'] } : none
  }
}

// 放弃认领和复制为新单收在面板头部的「⋯」菜单里，其余动作在底部的动作行
const MENU_ACTIONS: ReadonlySet<TaskAction> = new Set(['unclaim', 'duplicate'])

/** 面板里的动作按位置分好：`menu` 进「⋯」菜单，`secondary` 与 `primary` 在底部动作行，规则同 `TaskActions`。 */
export type TaskPanelActions = TaskActions & { menu: readonly TaskAction[] }

/** 把 `taskActionsOf` 的结果分到菜单和动作行；动作行别无动作时，复制为新单改放在动作行，菜单里不再重复。 */
export function panelActionsOf(actions: TaskActions): TaskPanelActions {
  const all = [...actions.secondary, ...actions.primary]
  const secondary = actions.secondary.filter((action) => !MENU_ACTIONS.has(action))
  const primary = actions.primary.filter((action) => !MENU_ACTIONS.has(action))
  const alone = secondary.length === 0 && primary.length === 0 && all.includes('duplicate')
  return {
    blocked: actions.blocked,
    menu: all.filter((action) => MENU_ACTIONS.has(action) && !(alone && action === 'duplicate')),
    primary: alone ? ['duplicate'] : primary,
    secondary,
  }
}

/** 列表一行「操作」列给的快捷操作；null 时那一列只有展开箭头。 */
export type TaskQuickAction = 'deliver' | 'accept' | 'publish' | 'published' | null

/**
 * 这张单对当前用户的首要动作，依次取能用的：提交交付物、验收、发布（含重新发布）；都没有而单已发布时看发布数据。
 * 规则与面板动作同源（`taskActionsOf`），列表上没有未保存的产品图。
 */
export function quickActionOf(
  task: Pick<Task, 'status' | 'stage' | 'creator' | 'producer' | 'deliveries' | 'platform'>,
  userId: string | null,
  canWrite: boolean,
  publish: PublishContext,
): TaskQuickAction {
  const { blocked, primary } = taskActionsOf(task, userId, canWrite, false, publish)
  const can = (action: TaskAction) => primary.includes(action) && blocked[action] === undefined
  if (can('deliver')) return 'deliver'
  if (can('accept')) return 'accept'
  if (can('publish') || can('republish')) return 'publish'
  return task.stage === 'published' ? 'published' : null
}

/** 进行中需求单的制作人可以整组改各款产品图。 */
export const canEditProductImages = (
  task: Pick<Task, 'status' | 'producer'>,
  userId: string | null,
  canWrite: boolean,
): boolean => canWrite && task.status === 'producing' && task.producer?.id === userId
