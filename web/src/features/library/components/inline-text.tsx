import { useRef, useState, type KeyboardEvent } from 'react'
import { cn } from '@/shared/lib/utils'
import { Input, Textarea } from '@/shared/ui/field'

type InlineTextProps = {
  value: string
  /** 按钮的读屏名字，要包含看得见的文字。 */
  label: string
  inputLabel: string
  maxLength: number
  /** 没有内容时显示的字；给了才能清空。 */
  empty?: string
  placeholder?: string
  multiline?: boolean
  /** 文字的字号、字重；显示和编辑时一样。 */
  className?: string
  editing: boolean
  onEditingChange: (editing: boolean) => void
  onSave: (text: string) => Promise<unknown>
}

const focusName = (input: HTMLInputElement | null) => {
  input?.focus({ preventScroll: true })
  input?.select()
}

const focusEnd = (input: HTMLTextAreaElement | null) => {
  input?.focus({ preventScroll: true })
  input?.setSelectionRange(input.value.length, input.value.length)
}

/** 点一下就地变成输入框的文字：回车或点别处保存，Esc 放弃。没存成的文字留着，再点开还在。 */
export function InlineText({
  value,
  label,
  inputLabel,
  maxLength,
  empty,
  placeholder,
  multiline = false,
  className,
  editing,
  onEditingChange,
  onSave,
}: InlineTextProps) {
  const [saving, setSaving] = useState<string | null>(null)
  const [unsaved, setUnsaved] = useState<string | null>(null)
  const discardRef = useRef(false)
  const refocusRef = useRef(false)

  const commit = async (raw: string) => {
    const text = raw.trim()
    const discarded = discardRef.current
    discardRef.current = false
    onEditingChange(false)
    setUnsaved(null)
    if (discarded || text === value || (text === '' && empty === undefined)) return
    setSaving(text)
    try {
      await onSave(text)
    } catch {
      setUnsaved(text)
    } finally {
      setSaving(null)
    }
  }

  // 回车和 Esc 都经由失焦收尾，只有一个出口
  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return
    const discards = event.key === 'Escape'
    if (!discards && (event.key !== 'Enter' || event.shiftKey)) return
    event.preventDefault()
    event.stopPropagation()
    discardRef.current = discards
    refocusRef.current = true
    event.currentTarget.blur()
  }

  const field = {
    'aria-label': inputLabel,
    className: cn('inline-text', className),
    defaultValue: unsaved ?? value,
    maxLength,
    onKeyDown: handleKeyDown,
    placeholder,
  }

  if (editing)
    return multiline ? (
      <Textarea
        {...field}
        onBlur={(event) => void commit(event.currentTarget.value)}
        ref={focusEnd}
        rows={1}
      />
    ) : (
      <Input
        {...field}
        onBlur={(event) => void commit(event.currentTarget.value)}
        ref={focusName}
      />
    )

  const shown = saving ?? value
  return (
    <button
      aria-label={label}
      className={cn('inline-text ui-state cursor-text ui-focus', className)}
      data-empty={shown === '' || undefined}
      onClick={() => onEditingChange(true)}
      ref={(button) => {
        if (!refocusRef.current) return
        refocusRef.current = false
        button?.focus({ preventScroll: true })
      }}
      type="button"
    >
      {shown || empty}
    </button>
  )
}
