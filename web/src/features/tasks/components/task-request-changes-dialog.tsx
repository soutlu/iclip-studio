import { useId, useRef, useState } from 'react'
import { errorMessageOf } from '@/shared/api/client'
import { Button } from '@/shared/ui/button'
import {
  DialogBody,
  DialogFooter,
  DialogHeader,
  DialogRoot,
  DialogSurface,
} from '@/shared/ui/dialog'
import { Textarea } from '@/shared/ui/field'
import { InlineAlert } from '@/shared/ui/inline-alert'
import { toast } from '@/shared/ui/toast'
import { useRequestTaskChanges, type Task } from '../tasks.api'
import { FieldError, FieldLabel } from './task-field-controls'

// 与后端的上限一致
const MAX_FEEDBACK_CHARS = 2000

type TaskRequestChangesDialogProps = {
  task: Task
  /** 待验收的那一版的版本号。 */
  version: number
  open: boolean
  onOpenChange: (open: boolean) => void
}

/** 下单人对待验收的那一版提修改意见，意见必填；已交付 → 进行中。 */
export function TaskRequestChangesDialog({
  onOpenChange,
  open,
  task,
  version,
}: TaskRequestChangesDialogProps) {
  const request = useRequestTaskChanges()
  return (
    <DialogRoot
      onOpenChange={(next) => {
        if (!request.isPending) onOpenChange(next)
      }}
      open={open}
    >
      <DialogSurface aria-describedby={undefined} className="max-w-md" returnFocus>
        <DialogHeader closeLabel="关闭" title="提修改意见" />
        {open ? (
          <ChangesForm
            onClose={() => onOpenChange(false)}
            request={request}
            task={task}
            version={version}
          />
        ) : null}
      </DialogSurface>
    </DialogRoot>
  )
}

type ChangesFormProps = {
  task: Task
  version: number
  request: ReturnType<typeof useRequestTaskChanges>
  onClose: () => void
}

function ChangesForm({ onClose, request, task, version }: ChangesFormProps) {
  const fieldId = useId()
  const hintId = useId()
  const fieldRef = useRef<HTMLTextAreaElement>(null)
  const [feedback, setFeedback] = useState('')
  const [checked, setChecked] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const trimmed = feedback.trim()
  const missing = checked && trimmed === ''

  return (
    <form
      className="flex min-h-0 flex-col"
      noValidate
      onSubmit={(event) => {
        event.preventDefault()
        setChecked(true)
        if (request.isPending) return
        if (trimmed === '') {
          fieldRef.current?.focus()
          return
        }
        setFailure(null)
        request.mutate(
          { feedback: trimmed, taskId: task.id },
          {
            onError: (cause) => setFailure(errorMessageOf(cause, '提交修改意见失败')),
            onSuccess: () => {
              toast.success('已提交修改意见')
              onClose()
            },
          },
        )
      }}
    >
      <DialogBody className="flex flex-col gap-5">
        <p className="text-body-sm wrap-break-word text-on-surface-variant">
          <span className="mr-3 tabular-nums">
            #{task.number} · V{version}
          </span>
          {task.title}
        </p>
        <div className="flex flex-col gap-2">
          <FieldLabel htmlFor={fieldId} required>
            修改意见
          </FieldLabel>
          <div className="relative">
            <Textarea
              aria-describedby={hintId}
              aria-invalid={missing || undefined}
              className="block min-h-32 pb-8"
              id={fieldId}
              maxLength={MAX_FEEDBACK_CHARS}
              onChange={(event) => setFeedback(event.target.value)}
              placeholder="写明需要修改的地方"
              ref={fieldRef}
              rows={5}
              value={feedback}
            />
            <span className="pointer-events-none absolute right-3.5 bottom-2.5 text-caption text-on-surface-faint tabular-nums">
              {feedback.length} / {MAX_FEEDBACK_CHARS}
            </span>
          </div>
          <FieldError message={missing ? '请填写修改意见' : undefined} />
        </div>
        <p className="text-caption text-on-surface-muted" id={hintId}>
          提交后需求单回到进行中，制作人修改后交付下一版。
        </p>
        {failure === null ? null : <InlineAlert message={failure} />}
      </DialogBody>
      <DialogFooter>
        <span />
        <span className="flex items-center gap-2">
          <Button disabled={request.isPending} onClick={onClose} variant="outlined">
            取消
          </Button>
          <Button loading={request.isPending} type="submit" variant="inverted">
            提交意见
          </Button>
        </span>
      </DialogFooter>
    </form>
  )
}
