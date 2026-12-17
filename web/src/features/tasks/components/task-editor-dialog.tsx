import { useRef, useState } from 'react'
import { errorMessageOf } from '@/shared/api/client'
import { useUser } from '@/shared/auth'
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
  type SaveMode,
  type TaskForm,
} from '../task-form'
import { businessToday, taskTitlePreview } from '../task-title'
import { useCreateTask, useSaveTaskDraft, useSubmitTask, type Task } from '../tasks.api'
import { TaskEditorFields } from './task-editor-fields'
import { TaskProductsEditor } from './task-products-editor'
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
  // 存过一次（建单成功或本来就是草稿）之后一律整体替换：同一个 id 再建单只会拿回原草稿，不会更新内容
  const [saved, setSaved] = useState<Task | null>(draft ?? null)
  const [attempt, setAttempt] = useState<SaveMode | null>(null)
  const [pending, setPending] = useState<SaveMode | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const [current, setCurrent] = useState(() => form.products[0]?.key ?? '')
  // 新建时唯一的一款还没有款号，直接进入输入
  const [renaming, setRenaming] = useState<string | null>(() =>
    form.products[0]?.styleNo === '' ? (form.products[0]?.key ?? null) : null,
  )
  const bodyRef = useRef<HTMLDivElement>(null)
  const create = useCreateTask()
  const update = useSaveTaskDraft()
  const submit = useSubmitTask()

  const today = businessToday()
  // 点过一次保存或提交后才提示，之后随改随更新
  const errors = attempt === null ? null : validateTaskForm(form, attempt, today)
  const firstBrand = useStyleLookup(form.products[0]?.styleNo ?? '').brandName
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
  const uploading = queue.busy

  const save = async (mode: SaveMode) => {
    if (pending !== null || uploading) return
    setAttempt(mode)
    const invalid = validateTaskForm(form, mode, today)
    if (invalid !== null) {
      // 出错的款可能不是当前款：先切过去，它的字段渲染出来后再挪焦点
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
          : await update.mutateAsync({ body, taskId }),
      )
      if (mode === 'submit') await submit.mutateAsync(taskId)
      toast.success(mode === 'submit' ? '已提交需求' : '已保存草稿')
      onDone()
    } catch (cause) {
      setFailure(errorMessageOf(cause, mode === 'submit' ? '提交需求单失败' : '保存草稿失败'))
    } finally {
      setPending(null)
    }
  }

  return (
    <>
      <DialogBody className="flex flex-col gap-6 pt-3">
        <div className="flex flex-col gap-6" ref={bodyRef}>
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
        </div>
      </DialogBody>
      <DialogFooter>
        <div className="flex min-w-0 flex-1 flex-col gap-3">
          {title === null ? null : (
            <p className="flex min-w-0 items-baseline gap-3">
              <span className="shrink-0 text-on-surface-muted">自动标题</span>
              <span className="min-w-0 truncate text-on-surface" title={title}>
                {title}
              </span>
            </p>
          )}
          {failure === null ? null : <InlineAlert message={failure} />}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Requester
              avatarUrl={user?.avatarUrl ?? ''}
              departments={user?.departments.map((department) => department.name) ?? []}
              name={user?.displayName ?? ''}
            />
            <div className="ml-auto flex items-center gap-2">
              {uploading ? (
                <span className="text-caption text-on-surface-muted" role="status">
                  产品图添加中
                </span>
              ) : null}
              <Button
                className="min-w-[74px]"
                disabled={pending === 'submit' || uploading}
                loading={pending === 'draft'}
                onClick={() => void save('draft')}
                variant="outlined"
              >
                保存草稿
              </Button>
              <Button
                className="min-w-[74px]"
                disabled={pending === 'draft' || uploading}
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

const FOCUS_WAIT_FRAMES = 30

/**
 * 把焦点移到第一个出错的字段。`scope` 给了就先等这一块里出现出错的字段（刚切过去的款，颜色可能还在查），
 * 等不到再退回整张表单的第一个。出错的是一组单选小标签时，聚焦组里可停靠的那一项。
 */
function focusFirstInvalid(root: HTMLElement | null, scope: string | null) {
  let frames = 0
  const attempt = () => {
    if (root === null) return
    const scoped = scope === null ? null : root.querySelector(scope)
    const invalid =
      scoped?.querySelector<HTMLElement>('[aria-invalid="true"]') ??
      (scope === null || frames >= FOCUS_WAIT_FRAMES
        ? root.querySelector<HTMLElement>('[aria-invalid="true"]')
        : null)
    if (invalid === null) {
      frames += 1
      if (frames <= FOCUS_WAIT_FRAMES) requestAnimationFrame(attempt)
      return
    }
    const target = invalid.matches('input, textarea, button, [tabindex]')
      ? invalid
      : (invalid.querySelector<HTMLElement>('[tabindex="0"], button:not([disabled]), input') ??
        invalid)
    target.focus()
  }
  requestAnimationFrame(attempt)
}

function Requester({
  avatarUrl,
  departments,
  name,
}: {
  avatarUrl: string
  departments: readonly string[]
  name: string
}) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <UserAvatar avatarUrl={avatarUrl} className="size-6" name={name} />
      <span className="min-w-0 truncate">{[name, ...departments].join(' · ')}</span>
    </span>
  )
}
