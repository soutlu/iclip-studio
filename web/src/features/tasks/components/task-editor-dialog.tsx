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
  emptyProduct,
  emptyTaskForm,
  MAX_PRODUCTS,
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
import { FieldLabel } from './task-field-controls'
import { TaskProductRow } from './task-product-row'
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
  const [busyRows, setBusyRows] = useState<ReadonlySet<string>>(() => new Set())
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
  const uploading = busyRows.size > 0

  const change = (patch: Partial<TaskForm>) => setForm((prev) => ({ ...prev, ...patch }))
  const changeProduct = (key: string, patch: Partial<ProductForm>) =>
    setForm((prev) => ({
      ...prev,
      products: prev.products.map((item) => (item.key === key ? { ...item, ...patch } : item)),
    }))
  const markBusy = (key: string, busy: boolean) =>
    setBusyRows((prev) => {
      if (busy === prev.has(key)) return prev
      const next = new Set(prev)
      if (busy) next.add(key)
      else next.delete(key)
      return next
    })

  const save = async (mode: SaveMode) => {
    if (pending !== null || uploading) return
    setAttempt(mode)
    if (validateTaskForm(form, mode, today) !== null) {
      requestAnimationFrame(() =>
        bodyRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(),
      )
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
          <section className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-3">
              <FieldLabel required>商品信息</FieldLabel>
              <Button
                className="-mr-2.5"
                disabled={form.products.length >= MAX_PRODUCTS}
                leadingIcon="add"
                onClick={() => change({ products: [...form.products, emptyProduct()] })}
                size="compact"
                variant="ghost"
              >
                添加商品
              </Button>
            </div>
            <ul aria-label="商品信息" className="flex flex-col gap-4">
              {form.products.map((product, index) => (
                <TaskProductRow
                  errors={errors?.products[index]}
                  index={index}
                  key={product.key}
                  onBusyChange={(busy) => markBusy(product.key, busy)}
                  onChange={(patch) => changeProduct(product.key, patch)}
                  onRemove={() => {
                    markBusy(product.key, false)
                    change({ products: form.products.filter((item) => item.key !== product.key) })
                  }}
                  product={product}
                  removable={form.products.length > 1}
                />
              ))}
            </ul>
          </section>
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
