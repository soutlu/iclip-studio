import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { Icon } from '@/shared/icons'
import { handBackFocus } from '@/shared/lib/hand-back-focus'
import { IconButton } from '@/shared/ui/button'
import { ChipGroup, FilterChip } from '@/shared/ui/chip'
import { Input } from '@/shared/ui/field'
import { CATEGORY_ERROR, CATEGORY_PATTERN, DEFAULT_CATEGORY_LABEL } from '../agent-category'

// 合法分类必须以小写字母开头，这个值不会和分类撞上
const DEFAULT_VALUE = '@default'

type CategoryChipsProps = {
  labelId: string
  choices: readonly string[]
  value: string | null
  onChange: (category: string | null) => void
  disabled: boolean
}

/** 单选分类：「默认（iClip）」代表不填分类；末尾「新分类」原地输入，确认后作为选中的值交给 `onChange`。 */
export function CategoryChips({ choices, disabled, labelId, onChange, value }: CategoryChipsProps) {
  const errorId = useId()
  const [draft, setDraft] = useState<string | null>(null)
  const [invalid, setInvalid] = useState(false)
  const addRef = useRef<HTMLButtonElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const editing = draft !== null
  useEffect(() => {
    if (editing) inputRef.current?.focus()
  }, [editing])

  const close = () => {
    setDraft(null)
    setInvalid(false)
    // 输入框卸载后焦点落到 body 才还给「新分类」；这一帧里焦点已去了别处（如打开的弹层）就不抢
    requestAnimationFrame(() => {
      if (document.activeElement === null || document.activeElement === document.body)
        handBackFocus(addRef.current)
    })
  }
  const confirm = () => {
    const category = (draft ?? '').trim()
    if (category === '') return close()
    if (!CATEGORY_PATTERN.test(category)) return setInvalid(true)
    close()
    if (category !== value) onChange(category)
  }
  // 外层表单的 Esc（取消新建、收起表单）是原生冒泡监听，会先于 React 的冒泡处理执行，所以在捕获阶段拦下。
  const onKeyDownCapture = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return
    if (event.key !== 'Enter' && event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    if (event.key === 'Enter') confirm()
    else close()
  }

  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <ChipGroup
          aria-labelledby={labelId}
          disabled={disabled}
          onValueChange={(next) => {
            if (next !== '') onChange(next === DEFAULT_VALUE ? null : next)
          }}
          type="single"
          value={value ?? DEFAULT_VALUE}
          variant="option"
        >
          <FilterChip value={DEFAULT_VALUE} variant="option">
            {DEFAULT_CATEGORY_LABEL}
          </FilterChip>
          {choices.map((category) => (
            <FilterChip className="font-mono" key={category} value={category} variant="option">
              {category}
            </FilterChip>
          ))}
        </ChipGroup>
        {draft === null ? (
          // 用 aria-disabled 而不是 disabled：保存期间焦点能留在这里，不掉到 body
          <button
            aria-disabled={disabled || undefined}
            className="inline-flex h-(--control-height-compact) ui-state cursor-pointer items-center gap-1 rounded-sm border border-dashed border-border px-2.5 text-body-sm whitespace-nowrap text-on-surface-variant ui-focus aria-disabled:cursor-not-allowed aria-disabled:text-disabled-text"
            onClick={() => {
              if (!disabled) setDraft('')
            }}
            ref={addRef}
            type="button"
          >
            <Icon decorative name="add" size="xs" />
            新分类
          </button>
        ) : (
          <span className="field-well inline-flex h-(--control-height-compact) ui-state items-center gap-0.5 rounded-sm pr-0.5 pl-2.5">
            <Input
              aria-describedby={invalid ? errorId : undefined}
              aria-invalid={invalid || undefined}
              aria-label="新分类"
              autoCapitalize="none"
              autoComplete="off"
              className="h-full w-32 rounded-none bg-transparent px-0 font-mono text-body-sm"
              disabled={disabled}
              maxLength={64}
              onChange={(event) => {
                setDraft(event.currentTarget.value)
                setInvalid(false)
              }}
              onKeyDownCapture={onKeyDownCapture}
              placeholder="如 studio"
              ref={inputRef}
              spellCheck={false}
              value={draft}
            />
            <IconButton disabled={disabled} label="确认" name="check" onClick={confirm} size="xs" />
            <IconButton label="取消" name="close" onClick={close} size="xs" />
          </span>
        )}
      </div>
      {invalid ? (
        <span className="text-label text-error" id={errorId}>
          {CATEGORY_ERROR}
        </span>
      ) : null}
    </div>
  )
}
