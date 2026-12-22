import { useEffect, useId, useRef, useState } from 'react'
import { maxOf } from '@/shared/api/contract-limits'
import { zTaskRequestChangesIn } from '@/shared/api/generated/zod.gen'
import { cn } from '@/shared/lib/utils'
import { Button } from '@/shared/ui/button'
import { Textarea } from '@/shared/ui/field'
import { BLOCK_SURFACE } from './card-frame'
import { ConfirmStep } from './confirm-step'

const MAX_FEEDBACK_CHARS = maxOf(zTaskRequestChangesIn.shape.feedback)

/** 对待验收那一版做的处理：验收通过、提修改意见。 */
export type Resolution = 'accept' | 'changes'

export type Pending = null | Resolution

export type StepKind = 'confirm' | 'changes'

type AcceptActionsProps = {
  /** 验收确认里写明的对象，如「确认验收 #10018 · V2？」。 */
  confirmTitle: string
  step: StepKind | null
  onStepChange: (step: StepKind | null) => void
  pending: Pending
  /** 这一版之前没提交的修改意见，打开意见框时填回。 */
  keptFeedback: string
  /** 意见框每次输入后的全文，由上层按版本留存。 */
  onFeedbackChange: (text: string) => void
  onAccept: () => void
  onRequestChanges: (feedback: string) => void
}

/** 待验收那一版的两个动作：验收通过（原位二次确认）、提修改意见（原位展开意见框）。 */
export function AcceptActions({
  confirmTitle,
  keptFeedback,
  onAccept,
  onFeedbackChange,
  onRequestChanges,
  onStepChange,
  pending,
  step,
}: AcceptActionsProps) {
  if (step === 'confirm') {
    return (
      <ConfirmStep
        confirmLabel="确认验收"
        message="验收后可发布，不能再提修改意见。"
        onCancel={() => onStepChange(null)}
        onConfirm={onAccept}
        pending={pending === 'accept'}
        title={confirmTitle}
      />
    )
  }
  if (step === 'changes') {
    return (
      <ChangesPanel
        initial={keptFeedback}
        onCancel={() => onStepChange(null)}
        onChange={onFeedbackChange}
        onSubmit={onRequestChanges}
        pending={pending === 'changes'}
      />
    )
  }
  return (
    <div className="flex flex-wrap justify-end gap-2">
      <Button
        leadingIcon="message"
        onClick={() => onStepChange('changes')}
        size="md"
        variant="outlined"
      >
        提修改意见
      </Button>
      <Button
        leadingIcon="check"
        onClick={() => onStepChange('confirm')}
        size="md"
        variant="inverted"
      >
        验收通过
      </Button>
    </div>
  )
}

function ChangesPanel({
  initial,
  onCancel,
  onChange,
  onSubmit,
  pending,
}: {
  initial: string
  pending: boolean
  onCancel: () => void
  onChange: (feedback: string) => void
  onSubmit: (feedback: string) => void
}) {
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
      className={cn('flex flex-col gap-2 rounded-md p-3', BLOCK_SURFACE)}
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
        <Button disabled={pending} onClick={onCancel} size="md" variant="outlined">
          取消
        </Button>
        <Button loading={pending} onClick={submit} size="md" variant="inverted">
          提交意见
        </Button>
      </div>
    </section>
  )
}
