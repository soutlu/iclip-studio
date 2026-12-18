import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Icon } from '@/shared/icons'
import { imageThumbnailUrl } from '@/shared/lib/media-url'
import { cn } from '@/shared/lib/utils'
import { IconButton } from '@/shared/ui/button'
import { useEscapeAheadOfDialog } from '@/shared/ui/dialog'
import { Input } from '@/shared/ui/field'
import { TooltipContent, TooltipRoot, TooltipTrigger } from '@/shared/ui/tooltip'
import { MAX_PRODUCTS, MAX_STYLE_NO_CHARS, normalizeStyleNo } from '../task-form'

// 胶囊里的小按钮跟着胶囊的字色走，深色胶囊上也看得见
const INNER_BUTTON =
  'grid size-6 shrink-0 cursor-pointer place-items-center rounded-full opacity-70 ui-focus ui-motion-s hover:opacity-100'

type ProductTabListProps = {
  label: string
  children: ReactNode
  /** 末尾的「+」；不给就没有（只读）。 */
  onAdd?: (() => void) | undefined
  addDisabled?: boolean
  /** 胶囊下面一行的错误文字。 */
  errors?: readonly string[]
}

/**
 * 各款商品的款号胶囊排成一行，放不下时横向滚动；可编辑时末尾一个虚线「+」新增一款，到上限时置灰，
 * 悬停或聚焦时说明上限（用 aria-disabled 而不是 disabled，提示才出得来）。
 */
export function ProductTabList({
  addDisabled = false,
  children,
  errors = [],
  label,
  onAdd,
}: ProductTabListProps) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      {/* 上下留出焦点环的位置，横向滚动会把溢出的部分裁掉 */}
      <ul
        aria-label={label}
        className="-mx-1 flex min-w-0 items-center gap-1.5 overflow-x-auto px-1 py-1"
      >
        {children}
        {onAdd === undefined ? null : (
          <li className="shrink-0">
            <TooltipRoot>
              <TooltipTrigger asChild>
                <button
                  aria-disabled={addDisabled || undefined}
                  aria-label="添加款号"
                  className="grid size-8 ui-state cursor-pointer place-items-center rounded-full border border-dashed border-outline-variant text-on-surface-muted ui-focus aria-disabled:cursor-not-allowed aria-disabled:text-disabled-text"
                  onClick={addDisabled ? undefined : onAdd}
                  type="button"
                >
                  <Icon decorative name="add" size="sm" />
                </button>
              </TooltipTrigger>
              <TooltipContent>
                {addDisabled ? `最多 ${MAX_PRODUCTS} 款商品` : '添加款号'}
              </TooltipContent>
            </TooltipRoot>
          </li>
        )}
      </ul>
      {errors.map((line) => (
        <p className="text-caption text-error" key={line}>
          {line}
        </p>
      ))}
    </div>
  )
}

type ProductTabEdit = {
  renaming: boolean
  onRenameStart: () => void
  /** 确认款号（已去空格转大写，可能为空）。 */
  onRenameConfirm: (styleNo: string) => void
  onRenameCancel: () => void
  /** 只剩一款时不给。 */
  onRemove?: (() => void) | undefined
  /** 款号的错误，输入时标在输入框上。 */
  styleNoError?: string | undefined
}

type ProductTabProps = {
  /** 第几款，从 0 起。 */
  index: number
  styleNo: string
  count: number
  thumbUrl: string | null
  active: boolean
  /** 这一款有错时的说明；胶囊描红并把说明挂在胶囊上。 */
  error?: string | undefined
  onSelect: () => void
  edit?: ProductTabEdit | undefined
}

/** 一款商品的胶囊：缩略图、款号、产品图张数。当前款是深色；可编辑时当前款带改款号和移除。 */
export function ProductTab({
  active,
  count,
  edit,
  error,
  index,
  onSelect,
  styleNo,
  thumbUrl,
}: ProductTabProps) {
  const name = `第 ${index + 1} 款商品`
  const errorId = useId()
  const selectRef = useRef<HTMLButtonElement>(null)
  // 回车或 Esc 收起输入框后把焦点交还胶囊；点到别处失焦收起时不抢焦点
  const refocusRef = useRef(false)
  const renaming = edit?.renaming === true
  useEffect(() => {
    if (renaming || !refocusRef.current) return
    refocusRef.current = false
    selectRef.current?.focus()
  }, [renaming])

  // 还没填款号的一款一直是输入框
  if (edit !== undefined && (renaming || styleNo === '')) {
    return (
      <li className="flex shrink-0 items-center gap-0.5">
        <RenameInput
          editing={renaming}
          error={edit.styleNoError}
          initial={styleNo}
          label={`${name}的款号`}
          onCancel={() => {
            refocusRef.current = true
            edit.onRenameCancel()
          }}
          onConfirm={(value, byKey) => {
            refocusRef.current = byKey
            edit.onRenameConfirm(value)
          }}
          onFocus={edit.onRenameStart}
        />
        {styleNo === '' && edit.onRemove !== undefined ? (
          <IconButton label={`移除${name}`} name="close" onClick={edit.onRemove} size="sm" />
        ) : null}
      </li>
    )
  }

  return (
    <li className="shrink-0">
      <div
        className={cn(
          'flex h-8 items-center gap-0.5 rounded-full border pr-1 text-body-sm ui-motion-s',
          active
            ? 'border-transparent bg-action-neutral text-on-action-neutral'
            : 'border-hairline bg-surface text-on-surface-variant',
          error !== undefined && 'border-error',
        )}
      >
        <button
          aria-current={active || undefined}
          aria-describedby={error === undefined ? undefined : errorId}
          aria-label={`${styleNo === '' ? '未填款号' : styleNo}，${name}，${count} 张产品图`}
          className="flex h-full min-w-0 cursor-pointer items-center gap-1.5 rounded-full pr-1.5 pl-1 ui-focus"
          onClick={() => (active && edit !== undefined ? edit.onRenameStart() : onSelect())}
          ref={selectRef}
          type="button"
        >
          <TabThumb url={thumbUrl} />
          <span
            className={cn(
              'max-w-40 truncate font-medium tabular-nums',
              styleNo === '' && 'font-normal opacity-60',
            )}
          >
            {styleNo === '' ? '输入款号' : styleNo}
          </span>
          {count > 0 ? (
            <span
              aria-hidden
              className={cn(
                'grid h-4.5 min-w-4.5 place-items-center rounded-full px-1 text-caption tabular-nums',
                active ? 'bg-on-action-neutral/16' : 'bg-chip-bg',
              )}
            >
              {count}
            </span>
          ) : null}
        </button>
        {active && edit !== undefined ? (
          <>
            <button
              aria-label={`修改${name}的款号`}
              className={INNER_BUTTON}
              onClick={edit.onRenameStart}
              type="button"
            >
              <Icon decorative name="edit" size="xs" />
            </button>
            {edit.onRemove === undefined ? null : (
              <button
                aria-label={`移除${name}`}
                className={INNER_BUTTON}
                onClick={edit.onRemove}
                type="button"
              >
                <Icon decorative name="close" size="xs" />
              </button>
            )}
          </>
        ) : null}
        {error === undefined ? null : (
          <span className="sr-only" id={errorId}>
            {error}
          </span>
        )}
      </div>
    </li>
  )
}

type RenameInputProps = {
  /** 正在改这一款的款号：挂上或改到这一款时把焦点移进来。 */
  editing: boolean
  label: string
  initial: string
  error: string | undefined
  /** `byKey`：按回车确认的（要把焦点交还胶囊）。 */
  onConfirm: (styleNo: string, byKey: boolean) => void
  onCancel: () => void
  /** 聚焦时（还没填款号的一款，点进输入框就是选中这一款）。 */
  onFocus: () => void
}

/** 原地改款号：胶囊换成一个同样大小的输入框。回车或失焦确认，Esc 取消；输入时转大写。 */
function RenameInput({
  editing,
  error,
  initial,
  label,
  onCancel,
  onConfirm,
  onFocus,
}: RenameInputProps) {
  const [value, setValue] = useState(initial)
  const errorId = useId()
  // 回车或 Esc 之后输入框卸下时还会失焦一次，不能再确认一遍；没填款号时输入框不卸下，再次聚焦重新算
  const doneRef = useRef(false)
  const finish = (run: () => void) => {
    if (doneRef.current) return
    doneRef.current = true
    run()
  }
  // 改已有款号时 Esc 只收起输入框，弹窗不关；还没填款号的输入框没有可收起的，Esc 照常关弹窗
  useEscapeAheadOfDialog(initial !== '', () => finish(onCancel))
  // 点开改款号、新加一款时焦点直接进来；草稿里本就没填款号的输入框不抢焦点
  const inputRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (editing) inputRef.current?.focus()
  }, [editing])

  return (
    <>
      <Input
        aria-describedby={error === undefined ? undefined : errorId}
        aria-invalid={error !== undefined || undefined}
        aria-label={label}
        autoComplete="off"
        className="h-8 w-40 rounded-full px-3 text-body-sm font-medium tabular-nums"
        maxLength={MAX_STYLE_NO_CHARS}
        onBlur={() => finish(() => onConfirm(normalizeStyleNo(value), false))}
        onChange={(event) => setValue(event.target.value.toUpperCase())}
        onFocus={() => {
          doneRef.current = false
          onFocus()
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
          event.preventDefault()
          finish(() => onConfirm(normalizeStyleNo(value), true))
        }}
        placeholder="输入款号"
        ref={inputRef}
        spellCheck={false}
        value={value}
      />
      {error === undefined ? null : (
        <span className="sr-only" id={errorId}>
          {error}
        </span>
      )}
    </>
  )
}

/** 胶囊里的小圆图；没有图或读不到时是空圆。 */
function TabThumb({ url }: { url: string | null }) {
  const [failed, setFailed] = useState<string | null>(null)
  // 没有图时只放随文字颜色的图片图标：深色胶囊上不出现一块浅色圆片
  if (url === null || failed === url) {
    return (
      <span className="grid size-6 shrink-0 place-items-center opacity-60">
        <Icon decorative name="image" size="sm" />
      </span>
    )
  }
  return (
    <span className="grid size-6 shrink-0 place-items-center overflow-hidden rounded-full bg-surface-container-high">
      <img
        alt=""
        className="size-full object-cover"
        onError={() => setFailed(url)}
        src={imageThumbnailUrl(url, 'resize,m_fill,w_48,h_48/format,webp')}
      />
    </span>
  )
}
