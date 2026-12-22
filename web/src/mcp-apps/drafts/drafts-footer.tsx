import type { PickedTask } from '@/features/tasks/task-selection-text'
import { Button, IconButton } from '@/shared/ui/button'
import { InlineAlert } from '@/shared/ui/inline-alert'
import { ActionBar, AskBar, BarRule } from '../shared/action-bar'
import type { BatchTakeBack } from '../shared/use-take-back'

type DraftsFooterProps = {
  picked: readonly PickedTask[]
  takeBack: BatchTakeBack
  /** 整批被拒又没有逐张问题时的整段报错，留到关闭为止。 */
  refusal: string | null
  onCloseRefusal: () => void
  /** 勾选超过上限的提示。 */
  hint: string | null
  /** 已经全部勾上时为 null。 */
  onPickAll: (() => void) | null
  /** 可以翻页，全选的只是本页。 */
  paged: boolean
  onClear: () => void
  /** 有勾选的不在眼前时才有「查看已选」。 */
  onViewSelected: (() => void) | null
  viewingSelected: boolean
  /** 读取、写操作进行中或有草稿在编辑：除提交外都不可用。 */
  locked: boolean
  /** 有草稿在编辑或其他写操作进行中。 */
  submitBlocked: boolean
  submitting: boolean
  onSubmit: () => void
}

/** 卡片底部的操作条：全选、删除、提交与清空选择；整批被拒的整段报错与勾选上限的提示在上面。 */
export function DraftsFooter({
  hint,
  locked,
  onClear,
  onCloseRefusal,
  onPickAll,
  onSubmit,
  onViewSelected,
  paged,
  picked,
  refusal,
  submitBlocked,
  submitting,
  takeBack,
  viewingSelected,
}: DraftsFooterProps) {
  const count = picked.length
  return (
    <>
      {refusal === null && hint === null ? null : (
        <div className="flex flex-col gap-2 border-t border-hairline px-4 py-3 @lg:px-5">
          {refusal === null ? null : (
            <InlineAlert
              action={{ label: '关闭', onClick: onCloseRefusal }}
              className="wrap-anywhere whitespace-pre-wrap"
              message={refusal}
            />
          )}
          {hint === null ? null : <InlineAlert message={hint} />}
        </div>
      )}
      {takeBack.asking !== null ? (
        <AskBar drafts takeBack={takeBack} />
      ) : (
        <ActionBar
          buttons={
            <>
              {onViewSelected === null ? null : (
                <Button
                  className="px-3"
                  disabled={locked}
                  loading={viewingSelected}
                  onClick={onViewSelected}
                  size="md"
                  variant="ghost"
                >
                  查看已选
                </Button>
              )}
              {onPickAll === null ? null : (
                <Button
                  className="px-3"
                  disabled={locked}
                  onClick={onPickAll}
                  size="md"
                  variant="ghost"
                >
                  {paged ? '全选本页' : '全选'}
                </Button>
              )}
              {count === 0 ? null : (
                <>
                  <Button
                    className="px-3"
                    disabled={locked}
                    leadingIcon="delete"
                    onClick={() => takeBack.ask('delete', picked)}
                    size="md"
                    variant="ghost"
                  >
                    删除
                  </Button>
                  <Button
                    disabled={submitBlocked}
                    loading={submitting}
                    onClick={onSubmit}
                    size="md"
                  >
                    提交 {count} 条需求
                  </Button>
                  <BarRule />
                  <IconButton
                    disabled={locked}
                    label="清空选择"
                    name="close"
                    onClick={onClear}
                    size="md"
                  />
                </>
              )}
            </>
          }
          tasks={picked}
          title={count === 0 ? '选择要提交或删除的草稿' : `已选 ${count} 张`}
        />
      )}
    </>
  )
}
