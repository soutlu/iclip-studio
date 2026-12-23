import { useImperativeHandle, useRef, type Ref } from 'react'
import { useEscapeAheadOfDialog } from '@/shared/ui/dialog'
import { Textarea } from '@/shared/ui/field'
import {
  isHttpUrl,
  MAX_DESCRIPTION_CHARS,
  MAX_PRODUCTS,
  productCountOf,
  referenceLinkError,
  referenceOf,
  type ReferenceForm,
  type RequiredField,
  type TaskForm,
  type TaskFormErrors,
} from '../task-form'
import type { StyleCatalog } from './style-catalog'
import { EditorReferences } from './task-editor-references'
import { TaskEditorFields } from './task-editor-fields'
import { StyleColors } from './task-style-colors'
import { StylePicker } from './task-style-picker'
import { StyleTabs } from './task-style-tabs'
import { useStyleSelection } from './use-style-selection'
import './task-editor.css'

// 快写满时才显示字数
const COUNT_FROM = MAX_DESCRIPTION_CHARS * 0.9

/** 保存与关闭前调用方要问它、要它做的事。 */
export type TaskEditorHandle = {
  /** 颜色输入框里有没有还没加入的字。 */
  hasTypedColor: () => boolean
  /**
   * 先把输入框里还没加入的字加上，返回加上后的表单。款号要查过才能加入，颜色也可能加不进去，这时返回 null，
   * 这一次先不保存。
   */
  takeTyped: () => TaskForm | null
  /** 把焦点移到 `form` 里第一处没填或不对的地方。 */
  reveal: (errors: TaskFormErrors, form: TaskForm) => void
}

type TaskEditorBodyProps = {
  form: TaskForm
  /** 按最新的表单给出要改的字段。 */
  onChange: (update: (form: TaskForm) => Partial<TaskForm>) => void
  /** 点过保存或提交之后才有。 */
  errors: TaskFormErrors | null
  catalog: StyleCatalog
  today: string
  /** 放大播放一条参考视频；不给时只显示画面。 */
  onPlay?: ((reference: ReferenceForm, name: string) => void) | undefined
  /** 打开选视频文件的框；不能上传的地方不给。 */
  onUpload?: (() => void) | undefined
  ref?: Ref<TaskEditorHandle>
}

/**
 * 需求单的编辑表单，网页弹窗与 MCP 草稿卡共用：左边选款、选颜色，右边写描述、放参考视频，下面点选其余几项。
 * 保存与提交由外面做。
 */
export function TaskEditorBody({
  catalog,
  errors,
  form,
  onChange,
  onPlay,
  onUpload,
  ref,
  today,
}: TaskEditorBodyProps) {
  const rootRef = useRef<HTMLDivElement>(null)
  // 等这次改动画出来再挪焦点
  const focusSoon = (find: (root: HTMLElement) => HTMLElement | null) =>
    requestAnimationFrame(() => {
      const target = rootRef.current === null ? null : find(rootRef.current)
      target?.focus({ preventScroll: true })
      target?.scrollIntoView({ block: 'nearest' })
    })
  const selection = useStyleSelection({
    catalog,
    onChange,
    onPicked: () =>
      focusSoon((root) => {
        const colors = root.querySelector('[data-field="colors"]')
        const chosen = colors?.querySelector<HTMLElement>('[aria-checked="true"]') ?? null
        const description = root.querySelector('textarea')
        if (chosen === null) return colors?.querySelector<HTMLElement>('button, input') ?? null
        return description?.value === '' ? description : chosen
      }),
    styles: form.products,
  })
  const { current, picking } = selection
  useEscapeAheadOfDialog(selection.canGoBack, selection.back)

  const lacks = (field: RequiredField) => errors?.missing.includes(field) === true
  const changeReferences = (update: (items: ReferenceForm[]) => ReferenceForm[]) =>
    onChange(({ references }) => ({ references: update(references) }))

  useImperativeHandle(ref, () => ({
    hasTypedColor: () => selection.colorText.trim() !== '',
    reveal: ({ deadline, missing }, { products }) => {
      const [field = deadline === undefined ? 'duration' : 'deadline'] = missing
      if (field === 'colors') {
        const style = products.find(({ colors }) => colors.length === 0)
        if (style !== undefined) selection.show(style.styleNo)
      }
      focusSoon((root) =>
        root.querySelector<HTMLElement>(
          field === 'duration'
            ? '[data-field="duration"] input'
            : `[data-field="${field}"] :is(button, input, textarea)`,
        ),
      )
    },
    takeTyped: () => {
      if (picking && selection.text.trim() !== '') {
        void selection.take(selection.text)
        return null
      }
      const products = selection.takeColors()
      return products === null ? null : { ...form, products: [...products] }
    },
  }))

  return (
    <div className="task-editor" ref={rootRef}>
      <div className="task-editor-main">
        <section aria-label="选款" className="task-editor-styles">
          <StyleTabs catalog={catalog} selection={selection} styles={form.products} />
          {picking || current === null ? (
            <StylePicker
              invalid={lacks('products')}
              recent={catalog.recent}
              selection={selection}
              styles={form.products}
            />
          ) : (
            <StyleColors
              full={productCountOf(form.products) >= MAX_PRODUCTS}
              info={catalog.infoOf(current.styleNo)}
              invalid={lacks('colors') && current.colors.length === 0}
              key={current.styleNo}
              onChange={(next) =>
                onChange(({ products }) => ({
                  products: products.map((style) =>
                    style.styleNo === next.styleNo ? next : style,
                  ),
                }))
              }
              onRetry={() => catalog.retry(current.styleNo)}
              selection={selection}
              style={current}
            />
          )}
        </section>
        <div
          className="task-editor-box"
          data-field="description"
          data-invalid={lacks('description') ? '' : undefined}
        >
          <Textarea
            aria-invalid={lacks('description') || undefined}
            aria-label="需求描述"
            className="min-h-24 flex-1 resize-none px-5 pt-4 pb-2 text-title font-normal"
            maxLength={MAX_DESCRIPTION_CHARS}
            onChange={(event) => {
              const description = event.target.value
              onChange(() => ({ description }))
            }}
            onPaste={(event) => {
              // 整段都是链接时直接加成参考视频
              const links = event.clipboardData.getData('text').trim().split(/\s+/)
              if (!links.every(isHttpUrl)) return
              const added = links.reduce<ReferenceForm[]>(
                (kept, url) =>
                  referenceLinkError(url, [...form.references, ...kept]) === undefined
                    ? [...kept, referenceOf(url)]
                    : kept,
                [],
              )
              if (added.length === 0) return
              event.preventDefault()
              changeReferences((items) => [...items, ...added])
            }}
            placeholder="描述使用场景、商品卖点和画面要求"
            value={form.description}
          />
          {form.description.length < COUNT_FROM ? null : (
            <span className="self-end px-5 text-caption text-on-surface-muted tabular-nums">
              {form.description.length} / {MAX_DESCRIPTION_CHARS}
            </span>
          )}
          <EditorReferences
            onChange={changeReferences}
            onPlay={onPlay}
            onUpload={onUpload}
            references={form.references}
          />
        </div>
      </div>
      <TaskEditorFields
        errors={errors}
        form={form}
        onChange={(patch) => onChange(() => patch)}
        today={today}
      />
    </div>
  )
}
