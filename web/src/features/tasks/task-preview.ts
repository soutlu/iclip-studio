import type { TaskPreview } from '@/shared/lib/task-preview'
import { taskNameOf, type Task } from './tasks.api'

/** 给审计页的预览：标题、需求描述与第一款的封面。 */
export function taskPreviewOf(task: Task): TaskPreview {
  return {
    title: taskNameOf(task),
    requirement: task.description,
    imageUrl: task.products[0]?.coverUrl ?? null,
  }
}
