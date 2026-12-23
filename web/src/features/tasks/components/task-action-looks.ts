import type { IconName } from '@/shared/icons'
import type { TaskAction } from '../task-actions'

/** 各动作的图标与文字，底部栏、「⋯」菜单共用。上传交付另由底部栏写成「上传第 N 版」。 */
export const ACTION_LOOKS = {
  deleteDraft: { icon: 'delete', label: '删除' },
  deleteTask: { icon: 'delete', label: '删除' },
  withdraw: { icon: 'undo', label: '撤回' },
  unclaim: { icon: 'undo', label: '放弃认领' },
  withdrawDelivery: { icon: 'undo', label: '撤回交付' },
  cancelSchedule: { icon: 'calendar', label: '取消排期' },
  edit: { icon: 'edit', label: '编辑' },
  duplicate: { icon: 'add-file', label: '复制为新单' },
  claim: { icon: 'user', label: '认领需求' },
  startCreation: { icon: 'sparkles', label: '开始创作' },
  deliver: { icon: 'upload', label: '上传交付视频' },
  requestChanges: { icon: 'message', label: '提修改意见' },
  accept: { icon: 'success', label: '验收通过' },
  publish: { icon: 'send', label: '发布到 TikTok' },
  republish: { icon: 'refresh', label: '重新发布' },
} satisfies Record<TaskAction, { icon: IconName; label: string }>

// 标题不写编号：弹窗里的上下文行写着是哪一张单、哪一版
/** 在弹窗里确认的动作。 */
export const DIALOG_CONFIRMS = {
  unclaim: {
    title: '放弃认领？',
    message: '放弃后，需求单将回到待认领，已关联的对话会保留。',
    confirmLabel: '确认放弃',
    danger: false,
    done: '已放弃认领',
    failed: '放弃认领失败',
  },
  withdrawDelivery: {
    title: '撤回交付？',
    message: '撤回后，这一版会标为已撤回，需求单等待重新交付。',
    confirmLabel: '确认撤回',
    danger: false,
    done: '已撤回交付',
    failed: '撤回交付失败',
  },
  accept: {
    title: '验收通过？',
    message: '验收后需求单完成，这一版可以发布，之后不能再提修改意见。',
    confirmLabel: '确认验收',
    danger: false,
    done: '已验收',
    failed: '验收失败',
  },
} as const

/** 在底部栏里原地确认的动作：撤回与删除，和列表底部批量操作条的说法一致。 */
export const BAR_CONFIRMS = {
  withdraw: {
    title: '撤回到草稿箱？',
    message: '编号不变，改完可重新提交',
    confirmLabel: '撤回',
    danger: false,
    done: '已撤回到草稿箱',
    failed: '撤回需求单失败',
  },
  deleteDraft: {
    title: '删除这张草稿？',
    message: '删除后无法恢复',
    confirmLabel: '删除',
    danger: true,
    done: '已删除草稿',
    failed: '删除草稿失败',
  },
  deleteTask: {
    title: '删除这条需求？',
    message: '删除后无法恢复',
    confirmLabel: '删除',
    danger: true,
    done: '已删除需求',
    failed: '删除需求单失败',
  },
} as const

export type DialogConfirmKind = keyof typeof DIALOG_CONFIRMS
export type BarConfirmKind = keyof typeof BAR_CONFIRMS
export type ConfirmKind = DialogConfirmKind | BarConfirmKind

export const CONFIRMS = { ...DIALOG_CONFIRMS, ...BAR_CONFIRMS }

export const isConfirmKind = (action: TaskAction): action is ConfirmKind => action in CONFIRMS
export const isBarConfirm = (kind: ConfirmKind): kind is BarConfirmKind => kind in BAR_CONFIRMS

/** 开始创作不能用的原因：没有权限、素材还没存完；能用为 null。 */
export const startBlockedOf = (canRun: boolean, savingMaterials: boolean): string | null =>
  !canRun ? '当前账号没有运行任务的权限' : savingMaterials ? '素材保存完成后可开始创作' : null
