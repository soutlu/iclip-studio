import { useEffect, useRef, type ReactNode } from 'react'
import { cn } from '@/shared/lib/utils'
import { Button } from '@/shared/ui/button'
import { InlineAlert } from '@/shared/ui/inline-alert'
import { UserAvatar } from '@/shared/ui/user-avatar'
import type { SaveMode } from '../task-form'

export type Requester = {
  avatarUrl: string | null
  departments: readonly string[]
  name: string
}

type TaskEditorFooterProps = {
  requester: Requester
  /** 自动标题；还没有款号时为 null。 */
  title: string | null
  /** 还差什么、哪里不对，写在标题的位置；没有问题时为空串。 */
  problem: string
  /** 现在不能保存的原因，如视频还在上传。 */
  waiting: string | null
  /** 保存失败的原因。 */
  failure: string | null
  pending: SaveMode | null
  onSave: (mode: SaveMode) => void
}

/** 编辑窗口的底部：下单人、自动标题或还差什么，与「保存草稿」「提交需求」。 */
export function TaskEditorFooter({
  failure,
  onSave,
  pending,
  problem,
  requester,
  title,
  waiting,
}: TaskEditorFooterProps) {
  const note = waiting ?? (problem === '' ? null : problem)
  return (
    <FooterShell failure={failure}>
      <span className="flex min-w-0 shrink-0 items-center gap-2.5 max-sm:hidden">
        <UserAvatar avatarUrl={requester.avatarUrl ?? ''} name={requester.name} />
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-body-sm font-semibold">{requester.name}</span>
          {requester.departments.length === 0 ? null : (
            <span className="truncate text-caption text-on-surface-muted">
              {requester.departments.join('、')}
            </span>
          )}
        </span>
      </span>
      <p
        aria-live="polite"
        className={cn(
          'min-w-0 flex-1 truncate text-caption',
          note === null ? 'text-on-surface-muted max-sm:invisible' : 'text-body-sm',
          note !== null && waiting === null && 'text-error',
        )}
        title={note ?? title ?? undefined}
      >
        {note ?? title}
      </p>
      <Button
        disabled={pending === 'submit' || waiting !== null}
        loading={pending === 'draft'}
        onClick={() => onSave('draft')}
        variant="tonal"
      >
        保存草稿
      </Button>
      <Button
        disabled={pending === 'draft' || waiting !== null}
        loading={pending === 'submit'}
        onClick={() => onSave('submit')}
      >
        提交需求
      </Button>
    </FooterShell>
  )
}

/** 关闭时内容存不成草稿，先在底部问一句。 */
export function TaskEditorLeaveAsk({
  onLeave,
  onStay,
  reason,
}: {
  /** 存不成的原因，如「还没有选款号」。 */
  reason: string
  onStay: () => void
  onLeave: () => void
}) {
  const stayRef = useRef<HTMLButtonElement>(null)
  useEffect(() => stayRef.current?.focus(), [])
  return (
    <FooterShell failure={null}>
      <p className="min-w-0 flex-1 text-body-sm font-semibold" role="alert">
        {reason}，关闭后不保留
      </p>
      <Button onClick={onStay} ref={stayRef} variant="outlined">
        继续填写
      </Button>
      <Button onClick={onLeave} variant="inverted">
        关闭
      </Button>
    </FooterShell>
  )
}

function FooterShell({ children, failure }: { children: ReactNode; failure: string | null }) {
  return (
    <footer className="flex shrink-0 flex-col gap-3 px-7 py-5 max-md:px-4 max-sm:py-3">
      {failure === null ? null : <InlineAlert message={failure} />}
      <div className="flex min-h-10 items-center gap-3">{children}</div>
    </footer>
  )
}
