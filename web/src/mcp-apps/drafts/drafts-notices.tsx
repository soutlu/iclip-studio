import { Icon } from '@/shared/icons'
import { Button, IconButton } from '@/shared/ui/button'
import { InlineAlert } from '@/shared/ui/inline-alert'

/**
 * 上一次提交的结果：整批被拒且没有逐张问题（整段文字）、已提交、结果不明；`stale` 为真时之后的重新读取失败了，
 * 提交本身不重发。
 */
export type Outcome =
  | { kind: 'refused'; message: string }
  | { kind: 'submitted'; numbers: readonly number[]; stale: boolean }
  | { kind: 'unsure'; numbers: readonly number[]; stale: boolean }

/** 整批被拒后的提示条：几张需调整；有问题的草稿不全在眼前时给「查看已选」。留到用户关闭为止。 */
export function ProblemsBar({
  count,
  onClose,
  onViewSelected,
  pending,
  disabled,
}: {
  count: number
  /** 不给时不显示「查看已选」。 */
  onViewSelected: (() => void) | null
  pending: boolean
  disabled: boolean
  onClose: () => void
}) {
  return (
    <div className="flex items-center gap-x-3 border-b border-hairline bg-warning-container px-4 py-1.5 text-body-sm text-on-warning-container @lg:px-5">
      <Icon decorative name="warning" size="sm" />
      <span className="min-w-0 flex-1" role="status">
        {count} 张需调整
      </span>
      {onViewSelected === null ? null : (
        <Button
          disabled={disabled}
          loading={pending}
          onClick={onViewSelected}
          size="compact"
          variant="ghost"
        >
          查看已选
        </Button>
      )}
      <IconButton label="关闭提示" name="close" onClick={onClose} size="xs" />
    </div>
  )
}

type NoticesProps = {
  /** 读取失败的那句话。 */
  failure: string | null
  outcome: Outcome | null
  /** 能看本批（还没在看）时的「查看本批」。 */
  onViewBatch: (() => void) | null
  viewingBatch: boolean
  /** 提交后重新读取失败时的「重新读取」。 */
  onReread: () => void
  disabled: boolean
  /** 列表入口：提交后重新读取的是当前页，没读到时说列表没更新；其余入口说这几张没取到最新状态。 */
  listed: boolean
}

/** 标题下的说明：读取失败、提交成功（「查看本批」）、提交结果不明；之后的重新读取失败时给重新读取的入口。 */
export function Notices({
  disabled,
  failure,
  listed,
  onReread,
  onViewBatch,
  outcome,
  viewingBatch,
}: NoticesProps) {
  const shown = outcome?.kind === 'refused' ? null : outcome
  if (failure === null && shown === null) return null
  return (
    <div className="flex flex-col gap-2 border-b border-hairline px-4 py-2.5 @lg:px-5">
      {failure === null ? null : <InlineAlert message={failure} />}
      {shown === null ? null : shown.stale ? (
        <InlineAlert
          action={{ label: '重新读取', onClick: onReread }}
          message={
            shown.kind === 'submitted'
              ? `已提交 ${shown.numbers.length} 条需求，${listed ? '列表暂时没有更新' : '暂时没有取到最新状态'}`
              : '没有收到提交结果，暂时没有取到这几张的状态'
          }
        />
      ) : (
        <p
          className="flex flex-wrap items-center gap-x-2 gap-y-1 text-body-sm text-on-surface-variant"
          role="status"
        >
          {shown.kind === 'submitted' ? (
            <>
              <Icon decorative name="check" size="sm" />
              已提交 {shown.numbers.length} 条需求
              {onViewBatch === null ? null : (
                <Button
                  disabled={disabled}
                  loading={viewingBatch}
                  onClick={onViewBatch}
                  size="compact"
                  variant="ghost"
                >
                  查看本批
                </Button>
              )}
            </>
          ) : (
            '没有收到提交结果，已按这几张的最新状态显示'
          )}
        </p>
      )}
    </div>
  )
}
