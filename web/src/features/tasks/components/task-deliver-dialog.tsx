import { useId, useRef, useState } from 'react'
import { errorMessageOf } from '@/shared/api/client'
import { MEDIA_VIDEO_ACCEPT } from '@/shared/api/media-upload'
import { Icon } from '@/shared/icons'
import { cn } from '@/shared/lib/utils'
import { Button, IconButton } from '@/shared/ui/button'
import {
  DialogBody,
  DialogFooter,
  DialogHeader,
  DialogRoot,
  DialogSurface,
} from '@/shared/ui/dialog'
import { Input } from '@/shared/ui/field'
import { useFileDropTarget } from '@/shared/ui/file-drop'
import { InlineAlert } from '@/shared/ui/inline-alert'
import { videoMetaText } from '@/shared/ui/media-preview'
import { toast } from '@/shared/ui/toast'
import { HTTP_URL_ERROR, isHttpUrl } from '../task-form'
import { useDeliverTask, type Task } from '../tasks.api'
import { DeliveryThumb } from './task-delivery-videos'
import { FieldError, FieldLabel } from './task-field-controls'
import {
  MAX_DELIVERY_VIDEOS,
  useDeliveryUploads,
  type DeliveryUpload,
} from './use-delivery-uploads'

const DASHED =
  'border border-dashed border-outline-variant text-on-surface-muted ui-state cursor-pointer ui-focus hover:border-outline hover:text-on-surface'

type TaskDeliverDialogProps = {
  task: Task
  open: boolean
  onOpenChange: (open: boolean) => void
}

/** 制作人提交交付物：上传视频、填交付链接，至少一项；进行中 → 已交付。 */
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
  const linkId = useId()
  const hintId = useId()
  const fileRef = useRef<HTMLInputElement>(null)
  const uploads = useDeliveryUploads()
  const [url, setUrl] = useState('')
  const [checked, setChecked] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const trimmed = url.trim()
  const invalid = checked && trimmed !== '' && !isHttpUrl(trimmed)
  const uploading = uploads.items.some((item) => item.state === 'uploading')
  const failed = uploads.items.some((item) => item.state === 'failed')
  const ready = uploads.items.flatMap((item) => (item.state === 'done' ? [item] : []))
  const blocked = uploading || failed || (ready.length === 0 && trimmed === '')
  const choose = () => fileRef.current?.click()
  const drop = useFileDropTarget({
    blocked: uploads.full,
    onDirectory: uploads.add,
    onFiles: uploads.add,
  })

  return (
    <form
      className="flex min-h-0 flex-col"
      noValidate
      onSubmit={(event) => {
        event.preventDefault()
        setChecked(true)
        if (blocked || deliver.isPending) return
        if (trimmed !== '' && !isHttpUrl(trimmed)) return
        setFailure(null)
        deliver.mutate(
          {
            body: {
              ...(trimmed === '' ? {} : { deliveryUrl: trimmed }),
              videos: ready.map((item) => ({
                ...(item.durationMs === null ? {} : { durationMs: item.durationMs }),
                fileName: item.name,
                uploadId: item.uploadId,
              })),
            },
            taskId: task.id,
          },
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
        <div className="flex flex-col gap-2" {...drop.dragHandlers}>
          <FieldLabel>视频</FieldLabel>
          <input
            accept={MEDIA_VIDEO_ACCEPT}
            aria-label="选择交付视频"
            className="hidden"
            multiple
            onChange={(event) => {
              const files = [...(event.currentTarget.files ?? [])]
              event.currentTarget.value = ''
              uploads.add(files)
            }}
            ref={fileRef}
            tabIndex={-1}
            type="file"
          />
          {uploads.items.length === 0 ? (
            <button
              className={cn(
                DASHED,
                'flex w-full flex-col items-center justify-center gap-1.5 rounded-lg py-8',
                drop.dragOver && 'border-outline bg-state-hover',
              )}
              onClick={choose}
              type="button"
            >
              <Icon decorative name="upload" size="lg" />
              <span className="text-body-sm font-medium text-on-surface">
                {drop.dragOver ? '松开添加视频' : '选择视频，或拖到这里'}
              </span>
              <span className="text-caption text-on-surface-muted">
                mp4、mov，单个不超过 512 MB
              </span>
            </button>
          ) : (
            <>
              <ul
                aria-label="交付视频"
                className={cn(
                  'flex flex-col gap-2 rounded-lg ui-motion-s',
                  drop.dragOver && 'bg-state-hover',
                )}
              >
                {uploads.items.map((item) => (
                  <UploadRow item={item} key={item.key} onRemove={() => uploads.remove(item.key)} />
                ))}
              </ul>
              <Button
                className="-ml-4 self-start"
                disabled={uploads.full}
                leadingIcon="add"
                onClick={choose}
                size="md"
                variant="ghost"
              >
                继续添加
              </Button>
            </>
          )}
          {uploads.overflow ? (
            <FieldError message={`最多交付 ${MAX_DELIVERY_VIDEOS} 个视频，超出的文件未添加`} />
          ) : null}
        </div>
        <div className="flex flex-col gap-2">
          <FieldLabel htmlFor={linkId}>交付链接</FieldLabel>
          <Input
            aria-describedby={hintId}
            aria-invalid={invalid}
            autoComplete="off"
            id={linkId}
            inputMode="url"
            onChange={(event) => setUrl(event.target.value)}
            placeholder="https://"
            value={url}
          />
          <FieldError message={invalid ? HTTP_URL_ERROR : undefined} />
        </div>
        <p className="text-caption text-on-surface-muted" id={hintId}>
          视频和交付链接至少填一项
        </p>
        {failure === null ? null : <InlineAlert message={failure} />}
      </DialogBody>
      <DialogFooter>
        <span />
        <span className="flex items-center gap-2">
          {uploading ? (
            <span className="text-caption text-on-surface-muted" role="status">
              视频上传中
            </span>
          ) : failed ? (
            <span className="text-caption text-on-surface-muted" role="status">
              请移除上传失败的视频
            </span>
          ) : null}
          <Button disabled={blocked} loading={deliver.isPending} type="submit" variant="inverted">
            确认交付
          </Button>
        </span>
      </DialogFooter>
    </form>
  )
}

function UploadRow({ item, onRemove }: { item: DeliveryUpload; onRemove: () => void }) {
  const percent = Math.round(item.progress * 100)
  return (
    <li className="flex min-w-0 items-center gap-3 rounded-lg border border-hairline p-2">
      <DeliveryThumb
        busy={item.state === 'uploading'}
        className="w-9"
        url={item.state === 'done' ? item.url : null}
      />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="truncate text-body-sm font-medium text-on-surface" title={item.name}>
          {item.name}
        </p>
        {item.state === 'uploading' ? (
          <div className="flex min-w-0 items-center gap-2">
            <div
              aria-label={`${item.name} 上传进度`}
              aria-valuemax={100}
              aria-valuemin={0}
              aria-valuenow={percent}
              className="h-1 min-w-0 flex-1 bg-surface-container-high"
              role="progressbar"
            >
              <div className="h-full bg-on-surface ui-motion-s" style={{ width: `${percent}%` }} />
            </div>
            <span className="text-label text-on-surface-muted tabular-nums">{percent}%</span>
          </div>
        ) : item.state === 'failed' ? (
          <p className="text-caption break-all text-error" role="alert">
            {item.error}
          </p>
        ) : (
          <p className="text-label text-on-surface-muted tabular-nums">
            {videoMetaText(item.durationMs, item.sizeBytes)}
          </p>
        )}
      </div>
      <IconButton label={`移除 ${item.name}`} name="close" onClick={onRemove} size="sm" />
    </li>
  )
}
