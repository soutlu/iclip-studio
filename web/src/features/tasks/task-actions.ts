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
 * 详情底部的动作：`secondary` 靠左，`primary` 靠右且最后一个是主按钮。`blocked` 里的动作照常显示但不能用，
 * 值是原因。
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
 * 按角色和状态决定详情里有哪些动作。没有写权限（`canWrite` 为假）时没有动作。制作人有没保存的产品图
 * （`unsavedImages`）时，主按钮由「提交交付物」换成「保存产品图」。
 *
 * 已交付时制作人可以撤回交付（待验收的那一版正在发布或已发布时不能），下单人可以提修改意见或验收通过；
 * 后端不让认领自己的单，但存量数据里有下单人也是制作人的单，这时两组动作都给。已验收是终态，下单人只能
 * 复制为新单；有发布权限的人另有发布动作（见 `publishActionOf`），与是不是下单人、制作人无关。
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
  switch (task.status) {
    case 'draft':
      return creator ? { ...none, secondary: ['deleteDraft'], primary: ['edit'] } : none
    case 'submitted':
      return creator
        ? { ...none, secondary: ['withdraw'], primary: ['duplicate'] }
        : { ...none, primary: ['claim'] }
    case 'producing':
      if (producer) {
        return {
          ...none,
          secondary: ['unclaim'],
          primary: ['startCreation', unsavedImages ? 'saveImages' : 'deliver'],
        }
      }
      return creator ? { ...none, primary: ['duplicate'] } : none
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

/** 进行中需求单的制作人可以整组改各款产品图。 */
export const canEditProductImages = (
  task: Pick<Task, 'status' | 'producer'>,
  userId: string | null,
  canWrite: boolean,
): boolean => canWrite && task.status === 'producing' && task.producer?.id === userId
