import type { ReferenceForm } from '../task-form'

/** 改窗口里的参考项；按最新的列表改。 */
export type ChangeReferences = (update: (items: ReferenceForm[]) => ReferenceForm[]) => void
