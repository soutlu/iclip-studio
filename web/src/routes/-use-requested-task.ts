import { useEffect, useState } from 'react'
import { useTask, type Task } from '@/features/tasks'
import { toast } from '@/shared/ui/toast'

/**
 * 地址里 `task` 带来的需求单：`requested` 每出现一次（清掉后再带上同一个值也算）就读一次，读到时调一次
 * `onLoaded`，读取失败时提示 `failureMessage`。`ready` 为假时先不接；地址里的参数由调用方清掉。
 * `onLoaded` 在渲染中调用，只能更新调用方自己的状态。
 */
export function useRequestedTask(
  requested: string | undefined,
  {
    failureMessage,
    onLoaded,
    ready = true,
  }: { failureMessage: string; onLoaded: (task: Task) => void; ready?: boolean },
) {
  const [applied, setApplied] = useState<string | undefined>(undefined)
  const [pending, setPending] = useState<string | null>(null)
  const [failure, setFailure] = useState<{ message: string } | null>(null)
  if (ready && requested !== applied) {
    setApplied(requested)
    if (requested !== undefined) setPending(requested)
  }
  const query = useTask(pending)
  if (pending !== null && query.data?.id === pending) {
    setPending(null)
    onLoaded(query.data)
  } else if (pending !== null && query.isError && !query.isFetching) {
    setPending(null)
    setFailure({ message: failureMessage })
  }
  useEffect(() => {
    if (failure !== null) toast.error(failure.message)
  }, [failure])
}
