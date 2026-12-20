import { useRef, useState } from 'react'
import { errorMessageOf } from '@/shared/api/client'
import { useUser } from '@/shared/auth'
import { businessToday } from '@/shared/lib/date-time'
import { mintUuid } from '@/shared/lib/uuid'
import { Button } from '@/shared/ui/button'
import {
  DialogBody,
  DialogFooter,
  DialogHeader,
  DialogRoot,
  DialogSurface,
} from '@/shared/ui/dialog'
import { InlineAlert } from '@/shared/ui/inline-alert'
import { toast } from '@/shared/ui/toast'
import { UserAvatar } from '@/shared/ui/user-avatar'
import {
  copiedTaskFormOf,
  emptyTaskForm,
  MAX_PRODUCT_IMAGES,
  normalizeStyleNo,
  taskBodyOf,
  taskFormOf,
  validateTaskForm,
  type ProductForm,
  type ReferenceForm,
  type SaveMode,
  type TaskForm,
} from '../task-form'
import { taskTitlePreview } from '../task-title'
import {
  fetchTask,
  isTaskDraftChanged,
  useCreateTask,
  useSaveTaskDraft,
  useSubmitTask,
  type Task,
} from '../tasks.api'
import { TaskEditorFields } from './task-editor-fields'
import { TaskProductsEditor } from './task-products-editor'
import { uploadReferences } from './reference-upload'
import { TaskReferenceField } from './task-reference-field'
import { useProductImageQueue } from './use-product-image-queue'
import { useStyleLookup } from './use-style-lookup'

type TaskEditorDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 继续编辑的草稿；不给就是新建。 */
  draft?: Task | undefined
  /** 复制为新单：以这张单的下单字段为底新建，期望交付日不带；与 `draft` 不同时给。 */
  source?: Task | undefined
}

/** 新建需求单或继续编辑草稿：存草稿，或存好后提交。 */
export function TaskEditorDialog({ draft, onOpenChange, open, source }: TaskEditorDialogProps) {
  const title = draft === undefined ? '新建需求单' : '编辑草稿'
  return (
    <DialogRoot onOpenChange={onOpenChange} open={open}>
      <DialogSurface aria-describedby={undefined} className="max-w-3xl">
        <DialogHeader className="border-b-0 pt-5 pb-2" closeLabel="关闭" title={title} />
        {/* 每次打开都是新的一份：新的客户端 id、没存过 */}
        {open ? (
          <TaskEditorForm draft={draft} onDone={() => onOpenChange(false)} source={source} />
        ) : null}
      </DialogSurface>
    </DialogRoot>
  )
}

type TaskEditorFormProps = {
  draft: Task | undefined
  source: Task | undefined
  onDone: () => void
}

function TaskEditorForm({ draft, onDone, source }: TaskEditorFormProps) {
  const user = useUser().data
  const [form, setForm] = useState<TaskForm>(() =>
    draft !== undefined
      ? taskFormOf(draft)
      : source !== undefined
        ? copiedTaskFormOf(source)
        : emptyTaskForm(),
  )
  const [taskId] = useState(() => draft?.id ?? mintUuid())
  // 存过一次（建单成功或本来就是草稿）之后一律整体替换：同一个 id 再建单只会拿回原草稿，不会更新内容。
  // 整体替换以它的 updatedAt 为条件，后台刷新不换它
  const [saved, setSaved] = useState<Task | null>(draft ?? null)
  const [attempt, setAttempt] = useState<SaveMode | null>(null)
  const [pending, setPending] = useState<SaveMode | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const [current, setCurrent] = useState(() => form.products[0]?.key ?? '')
  // 正在输入款号的那一款，焦点会移进它的输入框；第一款还没填款号（新建）时一打开就在输入
  const [renaming, setRenaming] = useState<string | null>(() => {
    const first = form.products[0]
    return first?.styleNo === '' ? first.key : null
  })
  const bodyRef = useRef<HTMLDivElement>(null)
  const create = useCreateTask()
  const update = useSaveTaskDraft()
  const submit = useSubmitTask()

  const today = businessToday()
  // 点过一次保存或提交后才提示，之后随改随更新
  const errors = attempt === null ? null : validateTaskForm(form, attempt, today)
  const firstBrand = useStyleLookup(form.products[0]?.styleNo ?? '').brandName
  const requester = draft?.creator ?? {
    avatarUrl: user?.avatarUrl ?? '',
    departments: user?.departments.map((department) => department.name) ?? [],
    name: user?.displayName ?? '',
  }
  const title = taskTitlePreview({
    brandName: firstBrand,
    country: form.country,
    number: saved?.number ?? null,
    platform: form.platform,
    styleNos: form.products.map((item) => normalizeStyleNo(item.styleNo)),
  })

  const change = (patch: Partial<TaskForm>) => setForm((prev) => ({ ...prev, ...patch }))
  const changeProducts = (update: (products: ProductForm[]) => ProductForm[]) =>
    setForm((prev) => ({ ...prev, products: update(prev.products) }))
  const changeImages = (key: string, update: (urls: string[]) => string[]) =>
    changeProducts((products) =>
      products.map((item) =>
        item.key === key ? { ...item, imageUrls: update(item.imageUrls) } : item,
      ),
    )
  const queue = useProductImageQueue<string>({
    append: (key, url) =>
      changeImages(key, (urls) =>
        urls.includes(url) || urls.length >= MAX_PRODUCT_IMAGES ? urls : [...urls, url],
      ),
    imagesOf: (key) => form.products.find((item) => item.key === key)?.imageUrls ?? [],
    remove: (key, url) => changeImages(key, (urls) => urls.filter((each) => each !== url)),
  })
  const changeReferences = (update: (items: ReferenceForm[]) => ReferenceForm[]) =>
    setForm((prev) => ({ ...prev, references: update(prev.references) }))
  const referencesUploading = form.references.some((item) => item.upload?.error === null)
  const referencesFailed = form.references.some((item) => item.upload?.error != null)
  const blocked = queue.busy || referencesUploading || referencesFailed

  const save = async (mode: SaveMode) => {
    if (pending !== null || blocked) return
    setAttempt(mode)
    const invalid = validateTaskForm(form, mode, today)
    if (invalid !== null) {
      // 出错的款可能不是当前款：先切过去（款号不对时打开款号输入框），渲染出来后再挪焦点
      const at = invalid.products.findIndex(
        (item) => item.styleNo !== undefined || item.color !== undefined,
      )
      const product = form.products[at]
      if (product !== undefined) {
        setCurrent(product.key)
        if (invalid.products[at]?.styleNo !== undefined) setRenaming(product.key)
      }
      focusFirstInvalid(bodyRef.current, product === undefined ? null : '[data-products]')
      return
    }
    setPending(mode)
    setFailure(null)
    try {
      const body = taskBodyOf(form)
      setSaved(
        saved === null
          ? await create.mutateAsync({ ...body, id: taskId })
          : await update.mutateAsync({ body, expectedUpdatedAt: saved.updatedAt, taskId }),
      )
      if (mode === 'submit') await submit.mutateAsync(taskId)
      toast.success(mode === 'submit' ? '已提交需求' : '已保存草稿')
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

  return (
    <>
      <DialogBody className="flex flex-col pt-3">
        <div className="flex flex-col gap-5" ref={bodyRef}>
          <TaskProductsEditor
            current={current}
            errors={errors?.products}
            onCurrentChange={setCurrent}
            onProductsChange={changeProducts}
            onRenamingChange={setRenaming}
            products={form.products}
            renaming={renaming}
            slotOf={queue.slot}
          />
          <TaskEditorFields errors={errors} form={form} onChange={change} today={today} />
          <TaskReferenceField
            draft={form.referenceDraft}
            draftError={errors?.referenceDraft}
            onChange={changeReferences}
            onDraftChange={(referenceDraft) => change({ referenceDraft })}
            onUpload={(files) => uploadReferences(files, changeReferences)}
            references={form.references}
          />
        </div>
      </DialogBody>
      <DialogFooter>
        <div className="flex min-w-0 flex-1 flex-col gap-3">
          {failure === null ? null : <InlineAlert message={failure} />}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 flex-1 basis-56 flex-col gap-1">
              {title === null ? null : (
                <p className="flex min-w-0 items-baseline gap-2 text-caption">
                  <span className="shrink-0 text-on-surface-muted">自动标题</span>
                  <span className="min-w-0 truncate text-on-surface" title={title}>
                    {title}
                  </span>
                </p>
              )}
              <Requester person={requester} />
            </div>
            <div className="ml-auto flex items-center gap-2">
              <BlockedHint
                failed={referencesFailed}
                images={queue.busy}
                videos={referencesUploading}
              />
              <Button
                className="min-w-[74px]"
                disabled={pending === 'submit' || blocked}
                loading={pending === 'draft'}
                onClick={() => void save('draft')}
                variant="outlined"
              >
                保存草稿
              </Button>
              <Button
                className="min-w-[74px]"
                disabled={pending === 'draft' || blocked}
                loading={pending === 'submit'}
                onClick={() => void save('submit')}
              >
                提交需求
              </Button>
            </div>
          </div>
        </div>
      </DialogFooter>
    </>
  )
}

/** 不能保存时按钮旁的说明：先说在传的，再说要移除的。 */
function BlockedHint({
  failed,
  images,
  videos,
}: {
  images: boolean
  videos: boolean
  failed: boolean
}) {
  const text = images
    ? '产品图添加中'
    : videos
      ? '视频上传中'
      : failed
        ? '请移除上传失败的视频'
        : null
  if (text === null) return null
  return (
    <span className="text-caption text-on-surface-muted" role="status">
      {text}
    </span>
  )
}

const FOCUS_WAIT_FRAMES = 30

/**
 * 把焦点移到第一个出错的控件并带进视野。`scope` 给了就先等这一块里出现出错的控件（出错的款刚切过去，
 * 款号输入框刚打开、颜色可能还在查），等不到再退回整张表单的第一个。
 */
function focusFirstInvalid(root: HTMLElement | null, scope: string | null) {
  let frames = 0
  const attempt = () => {
    if (root === null) return
    const invalid =
      (scope === null ? null : root.querySelector(scope))?.querySelector<HTMLElement>(
        '[aria-invalid="true"]',
      ) ??
      (scope === null || frames >= FOCUS_WAIT_FRAMES
        ? root.querySelector<HTMLElement>('[aria-invalid="true"]')
        : null)
    if (invalid === null) {
      frames += 1
      if (frames <= FOCUS_WAIT_FRAMES) requestAnimationFrame(attempt)
      return
    }
    invalid.focus({ preventScroll: true })
    invalid.scrollIntoView({ block: 'nearest' })
  }
  requestAnimationFrame(attempt)
}

type Person = { avatarUrl: string | null; departments: readonly string[]; name: string }

/** 下单人：头像与「名字 · 部门」。 */
function Requester({ person }: { person: Person }) {
  return (
    <span className="flex min-w-0 items-center gap-2 text-body-sm">
      <UserAvatar avatarUrl={person.avatarUrl ?? ''} className="size-5" name={person.name} />
      <span className="min-w-0 truncate">{[person.name, ...person.departments].join(' · ')}</span>
    </span>
  )
}
