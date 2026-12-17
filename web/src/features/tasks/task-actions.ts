import type { Task } from './tasks.api'

export type TaskAction =
  | 'deleteDraft'
  | 'withdraw'
  | 'unclaim'
  | 'withdrawDelivery'
  | 'edit'
  | 'duplicate'
  | 'claim'
  | 'startCreation'
  | 'deliver'
  | 'saveImages'
  | 'requestChanges'
  | 'accept'

/** 详情底部的动作：`secondary` 靠左，`primary` 靠右且最后一个是主按钮。 */
export type TaskActions = {
  secondary: readonly TaskAction[]
  primary: readonly TaskAction[]
}

const none: TaskActions = { secondary: [], primary: [] }

/**
 * 按角色和状态决定详情里有哪些动作。没有写权限（`canWrite` 为假）时没有动作。制作人有没保存的产品图
 * （`unsavedImages`）时，主按钮由「提交交付物」换成「保存产品图」。
 *
 * 已交付时制作人可以撤回交付，下单人可以提修改意见或验收通过；后端不让认领自己的单，但存量数据里
 * 有下单人也是制作人的单，这时两组动作都给。已验收是终态，下单人只能复制为新单。
 */
export function taskActionsOf(
  task: Pick<Task, 'status' | 'creator' | 'producer'>,
  userId: string | null,
  canWrite: boolean,
  unsavedImages = false,
): TaskActions {
  if (!canWrite || userId === null) return none

  const creator = task.creator.id === userId
  const producer = task.producer?.id === userId
  switch (task.status) {
    case 'draft':
      return creator ? { secondary: ['deleteDraft'], primary: ['edit'] } : none
    case 'submitted':
      return creator
        ? { secondary: ['withdraw'], primary: ['duplicate'] }
        : { secondary: [], primary: ['claim'] }
    case 'producing':
      if (producer) {
        return {
          secondary: ['unclaim'],
          primary: ['startCreation', unsavedImages ? 'saveImages' : 'deliver'],
        }
      }
      return creator ? { secondary: [], primary: ['duplicate'] } : none
    case 'delivered':
      return {
        secondary: producer ? ['withdrawDelivery'] : [],
        primary: creator ? ['duplicate', 'requestChanges', 'accept'] : [],
      }
    case 'accepted':
    case 'withdrawn':
      return creator ? { secondary: [], primary: ['duplicate'] } : none
  }
}

/** 进行中需求单的制作人可以整组改各款产品图。 */
export const canEditProductImages = (
  task: Pick<Task, 'status' | 'producer'>,
  userId: string | null,
  canWrite: boolean,
): boolean => canWrite && task.status === 'producing' && task.producer?.id === userId
