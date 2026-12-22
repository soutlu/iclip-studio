import { useEffect, useId, useRef, useState } from 'react'
import { maxOf } from '@/shared/api/contract-limits'
import { zTaskRequestChangesIn } from '@/shared/api/generated/zod.gen'
import { Button } from '@/shared/ui/button'
import { Textarea } from '@/shared/ui/field'

const MAX_FEEDBACK_CHARS = maxOf(zTaskRequestChangesIn.shape.feedback)

type ChangesPanelProps = {
  /** 这一版之前没提交的修改意见。 */
  initial: string
  pending: boolean
  onCancel: () => void
  /** 每次输入后的全文，由上层按版本留存。 */
  onChange: (feedback: string) => void
  onSubmit: (feedback: string) => void
}

/** 原位展开的修改意见框，空着不能提交。 */
export function ChangesPanel({
  initial,
  onCancel,
  onChange,
  onSubmit,
  pending,
}: ChangesPanelProps) {
  const fieldId = useId()
  const fieldRef = useRef<HTMLTextAreaElement>(null)
  // 点「提修改意见」后按钮换成面板，焦点接着落到意见框
  useEffect(() => fieldRef.current?.focus(), [])
  const [feedback, setFeedback] = useState(initial)
  const [checked, setChecked] = useState(false)
  const trimmed = feedback.trim()
  const missing = checked && trimmed === ''
  const submit = () => {
    setChecked(true)
    if (pending || trimmed === '') return
    onSubmit(trimmed)
  }
  // 宿主的沙箱不放行表单提交（没有 allow-forms），submit 事件不会触发，提交走按钮点击
  return (
    <section
      aria-label="提修改意见"
      className="flex min-w-0 flex-1 flex-col gap-2 rounded-md bg-surface-container-low p-3"
    >
      <label className="text-label font-medium text-on-surface" htmlFor={fieldId}>
        修改意见
      </label>
      <div className="relative">
        <Textarea
          aria-invalid={missing || undefined}
          className="block min-h-28 pb-8"
          id={fieldId}
          maxLength={MAX_FEEDBACK_CHARS}
          onChange={(event) => {
            setFeedback(event.target.value)
            onChange(event.target.value)
          }}
          placeholder="写明需要修改的地方"
          readOnly={pending}
          ref={fieldRef}
          rows={4}
          value={feedback}
        />
        <span className="pointer-events-none absolute right-3.5 bottom-2.5 text-caption text-on-surface-faint tabular-nums">
          {feedback.length} / {MAX_FEEDBACK_CHARS}
        </span>
      </div>
      {missing ? <p className="text-caption text-error">请填写修改意见</p> : null}
      <div className="flex items-center justify-end gap-2">
        <Button disabled={pending} onClick={onCancel} size="md" variant="ghost">
          取消
        </Button>
        <Button loading={pending} onClick={submit} size="md" variant="inverted">
          提交意见
        </Button>
      </div>
    </section>
  )
}
