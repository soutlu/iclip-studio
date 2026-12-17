import { useId, useState } from 'react'
import { errorMessageOf } from '@/shared/api/client'
import { Button } from '@/shared/ui/button'
import {
  DialogBody,
  DialogFooter,
  DialogHeader,
  DialogRoot,
  DialogSurface,
} from '@/shared/ui/dialog'
import { Input } from '@/shared/ui/field'
import { InlineAlert } from '@/shared/ui/inline-alert'
import { toast } from '@/shared/ui/toast'
import { HTTP_URL_ERROR, isHttpUrl } from '../task-form'
import { useDeliverTask, type Task } from '../tasks.api'
import { FieldError, FieldLabel } from './task-field-controls'

type TaskDeliverDialogProps = {
  task: Task
  open: boolean
  onOpenChange: (open: boolean) => void
}

/** 制作人提交交付链接：进行中 → 已交付。链接先在本地查是不是 http / https。 */
export function TaskDeliverDialog({ onOpenChange, open, task }: TaskDeliverDialogProps) {
  const deliver = useDeliverTask()
  return (
    <DialogRoot
      onOpenChange={(next) => {
        if (!deliver.isPending) onOpenChange(next)
      }}
      open={open}
    >
      <DialogSurface aria-describedby={undefined} className="max-w-md">
        <DialogHeader closeLabel="关闭" title="提交交付物" />
        {open ? (
          <DeliverForm deliver={deliver} onDone={() => onOpenChange(false)} task={task} />
        ) : null}
      </DialogSurface>
    </DialogRoot>
  )
}

type DeliverFormProps = {
  task: Task
  deliver: ReturnType<typeof useDeliverTask>
  onDone: () => void
}

function DeliverForm({ deliver, onDone, task }: DeliverFormProps) {
  const inputId = useId()
  const [url, setUrl] = useState('')
  const [checked, setChecked] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const trimmed = url.trim()
  const invalid = checked && !isHttpUrl(trimmed)

  return (
    <form
      className="flex min-h-0 flex-col"
      noValidate
      onSubmit={(event) => {
        event.preventDefault()
        setChecked(true)
        if (!isHttpUrl(trimmed) || deliver.isPending) return
        setFailure(null)
        deliver.mutate(
          { deliveryUrl: trimmed, taskId: task.id },
          {
            onError: (cause) => setFailure(errorMessageOf(cause, '交付失败')),
            onSuccess: () => {
              toast.success('已提交交付物')
              onDone()
            },
          },
        )
      }}
    >
      <DialogBody className="flex flex-col gap-5">
        <p className="text-body-sm wrap-break-word text-on-surface-variant">
          <span className="mr-3 tabular-nums">#{task.number}</span>
          {task.title}
        </p>
        <div className="flex flex-col gap-2">
          <FieldLabel htmlFor={inputId}>交付链接</FieldLabel>
          <Input
            aria-invalid={invalid}
            autoComplete="off"
            id={inputId}
            inputMode="url"
            onChange={(event) => setUrl(event.target.value)}
            placeholder="https://"
            value={url}
          />
          <FieldError message={invalid ? HTTP_URL_ERROR : undefined} />
        </div>
        {failure === null ? null : <InlineAlert message={failure} />}
      </DialogBody>
      <DialogFooter>
        <span />
        <Button loading={deliver.isPending} type="submit" variant="inverted">
          确认交付
        </Button>
      </DialogFooter>
    </form>
  )
}
