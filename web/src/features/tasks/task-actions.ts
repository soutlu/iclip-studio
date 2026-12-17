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
  | 'openDelivery'

/** 详情底部的动作：`secondary` 靠左，`primary` 靠右且最后一个是主按钮。 */
export type TaskActions = {
  secondary: readonly TaskAction[]
  primary: readonly TaskAction[]
}

const none: TaskActions = { secondary: [], primary: [] }

/**
 * 按角色和状态决定详情里有哪些动作。没有写权限（`canWrite` 为假）时只剩打开交付链接；
 * 下单人不会同时是制作人（后端不让认领自己的单）。
 */
export function taskActionsOf(
  task: Pick<Task, 'status' | 'creator' | 'producer' | 'deliveryUrl'>,
  userId: string | null,
  canWrite: boolean,
): TaskActions {
  const openDelivery: TaskAction[] =
    task.status === 'delivered' && task.deliveryUrl !== null ? ['openDelivery'] : []
  if (!canWrite || userId === null) return { secondary: [], primary: openDelivery }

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
      if (producer) return { secondary: ['unclaim'], primary: ['startCreation', 'deliver'] }
      return creator ? { secondary: [], primary: ['duplicate'] } : none
    case 'delivered':
      if (producer) return { secondary: ['withdrawDelivery'], primary: openDelivery }
      return { secondary: [], primary: creator ? ['duplicate', ...openDelivery] : openDelivery }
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
