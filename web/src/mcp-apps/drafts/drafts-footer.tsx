import { Button } from '@/shared/ui/button'
import { InlineAlert } from '@/shared/ui/inline-alert'

// 底部列出的已选编号，多了收起
const SHOWN_PICKED = 5

/** 已选编号：最多列五个，多了写总数。 */
const pickedText = (numbers: readonly number[]): string => {
  const listed = numbers
    .slice(0, SHOWN_PICKED)
    .map((number) => `#${number}`)
    .join('、')
  return numbers.length > SHOWN_PICKED ? `${listed} 等 ${numbers.length} 张` : listed
}

type DraftsFooterProps = {
  picked: readonly number[]
  /** 整批被拒又没有逐张问题时的整段报错，留到关闭为止。 */
  refusal: string | null
  onCloseRefusal: () => void
  /** 勾选超过上限的提示。 */
  hint: string | null
  /** 不给时不显示「查看已选」。 */
  onViewSelected: (() => void) | null
  viewingSelected: boolean
  /** 翻页、查看已选不可用（读取、写操作进行中或有草稿在编辑）。 */
  locked: boolean
  /** 提交不可用（有草稿在编辑或其他写操作进行中）。 */
  submitBlocked: boolean
  submitting: boolean
  onSubmit: () => void
}

/** 卡片底部：已选的编号、「查看已选」与提交按钮；整批被拒的整段报错与勾选上限的提示在上面。 */
export function DraftsFooter({
  hint,
  locked,
  onCloseRefusal,
  onSubmit,
  onViewSelected,
  picked,
  refusal,
  submitBlocked,
  submitting,
  viewingSelected,
}: DraftsFooterProps) {
  return (
    <footer className="flex flex-col gap-3 border-t border-hairline px-4 py-3 @lg:px-5">
      {refusal === null ? null : (
        <InlineAlert
          action={{ label: '关闭', onClick: onCloseRefusal }}
          className="wrap-anywhere whitespace-pre-wrap"
          message={refusal}
        />
      )}
      {hint === null ? null : <InlineAlert message={hint} />}
      <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-2">
        <p className="min-w-0 flex-1 basis-40 truncate text-label text-on-surface-muted tabular-nums">
          {pickedText(picked)}
        </p>
        {onViewSelected === null ? null : (
          <Button
            disabled={locked}
            loading={viewingSelected}
            onClick={onViewSelected}
            size="md"
            variant="ghost"
          >
            查看已选
          </Button>
        )}
        <Button
          disabled={picked.length === 0 || submitBlocked}
          loading={submitting}
          onClick={onSubmit}
          size="md"
        >
          {picked.length === 0 ? '提交需求' : `提交 ${picked.length} 条需求`}
        </Button>
      </div>
    </footer>
  )
}
