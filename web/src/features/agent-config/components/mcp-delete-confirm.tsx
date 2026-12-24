import { Button } from '@/shared/ui/button'

/** 删除服务前的确认；删除失败后换成失败原因，只能关闭。 */
export function DeleteConfirm({
  error,
  name,
  onCancel,
  onDelete,
  pending,
}: {
  name: string
  error: string | null
  pending: boolean
  onCancel: () => void
  onDelete: () => void
}) {
  return (
    <div
      aria-label={error === null ? '删除确认' : undefined}
      className="mb-4 flex flex-wrap items-center gap-3 rounded-md bg-surface-container-low px-4 py-3"
      role={error === null ? 'group' : undefined}
    >
      {error === null ? (
        <p className="min-w-0 flex-1 text-body-sm text-on-surface">
          删除「{name}」后，所有 Agent 将无法继续使用该服务，且无法恢复。
        </p>
      ) : (
        <p className="min-w-0 flex-1 text-body-sm text-error" role="alert">
          {error}
        </p>
      )}
      <div className="ml-auto flex items-center gap-2">
        <Button disabled={pending} onClick={onCancel} size="md" variant="ghost">
          {error === null ? '取消' : '关闭'}
        </Button>
        {error === null ? (
          <Button loading={pending} onClick={onDelete} size="md" variant="danger">
            删除
          </Button>
        ) : null}
      </div>
    </div>
  )
}
