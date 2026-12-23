import { useImperativeHandle, useRef, useState, type KeyboardEvent, type Ref } from 'react'
import { errorMessageOf } from '@/shared/api/client'
import { MEDIA_VIDEO_ACCEPT } from '@/shared/api/media-upload'
import { useUser } from '@/shared/auth'
import { useBusinessToday } from '@/shared/lib/date-time'
import { videoSnapshotUrl } from '@/shared/lib/media-url'
import { mintUuid } from '@/shared/lib/uuid'
import { DialogBody, DialogHeader, DialogRoot, DialogSurface } from '@/shared/ui/dialog'
import { useFileDropTarget } from '@/shared/ui/file-drop'
import { MediaLightbox, type LightboxMedia } from '@/shared/ui/media-lightbox'
import { toast } from '@/shared/ui/toast'
import {
  copiedTaskFormOf,
  emptyTaskForm,
  MAX_REFERENCE_URLS,
  presetOf,
  taskBodyOf,
  taskFormOf,
  taskFormProblem,
  validateTaskForm,
  type SaveMode,
  type TaskForm,
} from '../task-form'
import { taskTitlePreview } from '../task-title'
import {
  DEFAULT_TASK_LIST,
  fetchTask,
  isTaskDraftChanged,
  useCreateTask,
  useDeleteTasks,
  useSaveTaskDraft,
  useSubmitTask,
  useTaskList,
  type Task,
  type TaskListQuery,
} from '../tasks.api'
import { FileInput } from './file-input'
import { uploadReferences } from './reference-upload'
import { TaskEditorBody, type TaskEditorHandle } from './task-editor-body'
import { TaskEditorFooter, TaskEditorLeaveAsk } from './task-editor-footer'
import { useStyleCatalog } from './use-style-catalog'

const POSTER_WIDTH = 720
const MY_TASKS: TaskListQuery = { ...DEFAULT_TASK_LIST, scope: 'mine' }

type TaskEditorDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 继续编辑的草稿；不给就是新建。 */
  draft?: Task | undefined
  /** 复制为新单：以这张单的下单字段为底新建，期望交付日不带；与 `draft` 不同时给。 */
  source?: Task | undefined
}

/**
 * 新建需求或继续编辑草稿：存草稿，或存好后提交。关闭时改过的内容自动存成草稿；存不成的（如还没选款号）先问一句。
 */
export function TaskEditorDialog({ draft, onOpenChange, open, source }: TaskEditorDialogProps) {
  const formRef = useRef<FormHandle>(null)
  const blank = draft === undefined && source === undefined
  return (
    <DialogRoot
      onOpenChange={(next) => {
        if (next) onOpenChange(true)
        else formRef.current?.leave()
      }}
      open={open}
    >
      <DialogSurface aria-describedby={undefined} className="max-h-[92vh] max-w-295">
        <DialogHeader
          className="items-center border-b-0 px-7 pt-4 pb-2 max-md:px-4"
          closeLabel="关闭"
          title={
            draft === undefined ? (
              '新建需求'
            ) : (
              <>
                编辑草稿{' '}
                <span className="text-body-sm font-normal text-on-surface-muted tabular-nums">
                  #{draft.number}
                </span>
              </>
            )
          }
        />
        {/* 每次打开都是新的一份：新的客户端 id、没存过 */}
        {open ? (
          <TaskEditorForm
            draft={draft}
            onAgain={blank ? () => onOpenChange(true) : undefined}
            onDone={() => onOpenChange(false)}
            ref={formRef}
            source={source}
          />
        ) : null}
      </DialogSurface>
    </DialogRoot>
  )
}

type FormHandle = {
  /** 请求关闭：没改过直接关，改过先存成草稿，存不成的先问。 */
  leave: () => void
}

type TaskEditorFormProps = {
  draft: Task | undefined
  source: Task | undefined
  onDone: () => void
  /** 提交后接着再提一单；只在新建时给。 */
  onAgain: (() => void) | undefined
  ref: Ref<FormHandle>
}

function TaskEditorForm({ draft, onAgain, onDone, ref, source }: TaskEditorFormProps) {
  const user = useUser().data
  const today = useBusinessToday()
  const mine = useTaskList(MY_TASKS).data?.pages.flatMap((page) => page.items) ?? []
  const [last] = mine

  const [base] = useState<TaskForm>(() =>
    draft !== undefined
      ? taskFormOf(draft)
      : source !== undefined
        ? copiedTaskFormOf(source)
        : emptyTaskForm(),
  )
  const [changes, setChanges] = useState<Partial<TaskForm>>({})
  const start: TaskForm =
    draft === undefined && source === undefined && last !== undefined
      ? { ...base, ...presetOf(last) }
      : base
  const form: TaskForm = { ...start, ...changes }
  const change = (update: (form: TaskForm) => Partial<TaskForm>) =>
    setChanges((prev) => ({ ...prev, ...update({ ...start, ...prev }) }))

  const [taskId] = useState(() => draft?.id ?? mintUuid())
  // 存过一次（建单成功或本来就是草稿）之后一律整体替换：同一个 id 再建单只会拿回原草稿，不会更新内容。
  // 整体替换以它的 updatedAt 为条件，后台刷新不换它
  const [saved, setSaved] = useState<Task | null>(draft ?? null)
  const [attempt, setAttempt] = useState<SaveMode | null>(null)
  const [pending, setPending] = useState<SaveMode | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const [asking, setAsking] = useState(false)
  const [playing, setPlaying] = useState<LightboxMedia | null>(null)
  const bodyRef = useRef<TaskEditorHandle>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const create = useCreateTask()
  const update = useSaveTaskDraft()
  const submit = useSubmitTask()
  const remove = useDeleteTasks()

  const styleNos = form.products.map((style) => style.styleNo)
  const catalog = useStyleCatalog(styleNos, mine)
  // 点过一次保存或提交后才提示，之后随改随更新
  const errors = attempt === null ? null : validateTaskForm(form, attempt, today)
  const uploads = form.references.flatMap(({ upload }) => (upload === null ? [] : [upload]))
  const waiting = uploads.some((upload) => upload.error === null)
    ? '视频上传中'
    : uploads.length > 0
      ? '请移除上传失败的视频'
      : null

  const changeReferences = (next: (items: TaskForm['references']) => TaskForm['references']) =>
    change(({ references }) => ({ references: next(references) }))
  const upload = (files: readonly File[]) => {
    const videos = files.filter((file) => file.type.startsWith('video/'))
    if (videos.length < files.length) toast.error('参考视频只支持视频文件')
    const room = MAX_REFERENCE_URLS - form.references.length
    if (videos.length > room) toast.error(`最多 ${MAX_REFERENCE_URLS} 条参考视频`)
    uploadReferences(videos.slice(0, room), changeReferences)
  }
  const { dragHandlers, dragOver } = useFileDropTarget({
    blocked: false,
    onDirectory: upload,
    onFiles: upload,
  })

  /** 关闭时自动存下的内容不要了：新建的删掉，原有的草稿改回打开前的样子。 */
  const discard = async (kept: Task) => {
    try {
      if (draft === undefined) await remove.mutateAsync([kept.id])
      else {
        await update.mutateAsync({
          body: taskBodyOf(base),
          expectedUpdatedAt: kept.updatedAt,
          taskId,
        })
      }
      toast.success(draft === undefined ? '已删除草稿' : '已恢复修改前的内容')
    } catch (cause) {
      toast.error(errorMessageOf(cause, '操作失败'))
    }
  }

  const save = async (mode: SaveMode, leaving = false) => {
    if (pending !== null || waiting !== null) return
    const filled = bodyRef.current?.takeTyped() ?? null
    if (filled === null) return
    setAttempt(mode)
    const invalid = validateTaskForm(filled, mode, today)
    if (invalid !== null) {
      bodyRef.current?.reveal(invalid, filled)
      return
    }
    setPending(mode)
    setFailure(null)
    try {
      const body = taskBodyOf(filled)
      const kept =
        saved === null
          ? await create.mutateAsync({ ...body, id: taskId })
          : await update.mutateAsync({ body, expectedUpdatedAt: saved.updatedAt, taskId })
      setSaved(kept)
      if (mode === 'submit') {
        await submit.mutateAsync(taskId)
        toast.success(
          '已提交需求',
          onAgain === undefined ? {} : { action: { label: '再提一单', onClick: onAgain } },
        )
      } else {
        toast.success(
          '已保存草稿',
          leaving ? { action: { label: '不保留', onClick: () => void discard(kept) } } : {},
        )
      }
      onDone()
    } catch (cause) {
      setFailure(errorMessageOf(cause, mode === 'submit' ? '提交需求单失败' : '保存草稿失败'))
      // 草稿已在别处保存过：只换成最新的保存依据、不动表单，核对后再保存即以表单内容为准
      if (isTaskDraftChanged(cause)) {
        try {
          setSaved(await fetchTask(taskId))
        } catch (reread) {
          setFailure(errorMessageOf(reread, '读取需求单失败'))
        }
      }
    } finally {
      setPending(null)
    }
  }

  const changed = JSON.stringify(taskBodyOf(form)) !== JSON.stringify(taskBodyOf(start))
  const unsaveable = validateTaskForm(form, 'draft', today)
  const leaveReason =
    unsaveable === null
      ? waiting === null
        ? null
        : '参考视频还没有传好'
      : form.products.length === 0
        ? '还没有选款号'
        : taskFormProblem(unsaveable)
  useImperativeHandle(ref, () => ({
    leave: () => {
      if (pending !== null) return
      const typed = bodyRef.current?.hasTypedColor() === true
      if (!changed && !typed && waiting === null) onDone()
      else if (leaveReason === null) void save('draft', true)
      else setAsking(true)
    },
  }))

  const title = taskTitlePreview({
    brandName: styleNos[0] === undefined ? null : catalog.infoOf(styleNos[0]).brandName,
    country: form.country,
    number: saved?.number ?? null,
    platform: form.platform,
    styleNos,
  })
  const handlers = {
    ...dragHandlers,
    onKeyDown: (event: KeyboardEvent) => {
      if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey) || event.defaultPrevented)
        return
      event.preventDefault()
      void save('submit')
    },
  }

  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      data-over={dragOver ? '' : undefined}
      {...handlers}
    >
      <DialogBody className="px-7 pt-1 pb-0 max-md:px-4">
        <TaskEditorBody
          catalog={catalog}
          errors={errors}
          form={form}
          onChange={change}
          onPlay={(reference, name) =>
            setPlaying({
              kind: 'video',
              name,
              poster: videoSnapshotUrl(reference.url, POSTER_WIDTH),
              url: reference.url,
            })
          }
          onUpload={() => fileRef.current?.click()}
          ref={bodyRef}
          today={today}
        />
        <FileInput
          accept={MEDIA_VIDEO_ACCEPT}
          fileRef={fileRef}
          label="参考视频"
          onFiles={upload}
        />
      </DialogBody>
      {asking && leaveReason !== null ? (
        <TaskEditorLeaveAsk onLeave={onDone} onStay={() => setAsking(false)} reason={leaveReason} />
      ) : (
        <TaskEditorFooter
          failure={failure}
          onSave={(mode) => void save(mode)}
          pending={pending}
          problem={errors === null ? '' : taskFormProblem(errors)}
          requester={
            draft?.creator ?? {
              avatarUrl: user?.avatarUrl ?? null,
              departments: user?.departments.map((department) => department.name) ?? [],
              name: user?.displayName ?? '',
            }
          }
          title={title}
          waiting={waiting}
        />
      )}
      <MediaLightbox media={playing} onClose={() => setPlaying(null)} />
    </div>
  )
}
