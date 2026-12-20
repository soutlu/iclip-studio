import { useState } from 'react'
import { FieldError, FieldLabel } from '@/features/tasks/components/task-field-controls'
import {
  ANY_COLOR,
  MAX_PRODUCTS,
  MAX_STYLE_NO_CHARS,
  normalizeStyleNo,
  sameColor,
  type ProductForm,
  type TaskFormErrors,
} from '@/features/tasks/task-form'
import { Button, IconButton } from '@/shared/ui/button'
import { ChipGroup, FilterChip } from '@/shared/ui/chip'
import { Input } from '@/shared/ui/field'
import { brandLine } from '../shared/task-format'
import type { StyleColor } from '../shared/views'

/** 一款可选的颜色：还在查、查到了（拿不到图时 `image_url` 为空，显示纯文字色卡），或查不到（那句报错）。 */
export type ColorChoices =
  | { status: 'pending' }
  | { status: 'ready'; options: readonly StyleColor[] }
  | { status: 'failed'; message: string }

/** 款号在商品库里的品牌与 CT。 */
export type StyleFacts = { brand: string | null; ct: string | null }

type DraftProductsFieldProps = {
  products: readonly ProductForm[]
  onChange: (products: ProductForm[]) => void
  choices: Readonly<Record<string, ColorChoices>>
  facts: Readonly<Record<string, StyleFacts>>
  errors: TaskFormErrors['products'] | undefined
  /** 查这个款号并加入；查不到时返回那句报错。 */
  onAdd: (styleNo: string) => Promise<string | null>
  onRetry: (styleNo: string) => void
}

/**
 * 编辑草稿时的商品：每款一块（款号、品牌 · CT、颜色色卡与「不限颜色」、移除），最后一行输入款号添加。
 * 颜色只能从这款的颜色里选；已存的颜色和选项只差大小写时算选中那一项。
 */
export function DraftProductsField({
  choices,
  errors,
  facts,
  onAdd,
  onChange,
  onRetry,
  products,
}: DraftProductsFieldProps) {
  const [styleNo, setStyleNo] = useState('')
  const [adding, setAdding] = useState(false)
  const [addError, setAddError] = useState<string | null>(null)

  const add = async () => {
    const normalized = normalizeStyleNo(styleNo)
    if (normalized === '') return
    if (products.some((product) => normalizeStyleNo(product.styleNo) === normalized)) {
      setAddError('这个款号已添加')
      return
    }
    setAdding(true)
    setAddError(null)
    const failure = await onAdd(normalized)
    setAdding(false)
    if (failure === null) setStyleNo('')
    else setAddError(failure)
  }

  return (
    <section aria-label="商品" className="flex min-w-0 flex-col gap-2">
      <FieldLabel required>商品</FieldLabel>
      <ul className="flex flex-col gap-3">
        {products.map((product, index) => {
          const fact = facts[product.styleNo]
          return (
            <li
              aria-label={`第 ${index + 1} 款商品`}
              className="flex min-w-0 flex-col gap-2 rounded-md border border-hairline p-3"
              key={product.key}
            >
              <div className="flex min-w-0 items-center gap-2">
                <span className="font-semibold tracking-wide">{product.styleNo}</span>
                {fact === undefined ? null : (
                  <span className="min-w-0 truncate text-label text-on-surface-muted">
                    {brandLine(fact)}
                  </span>
                )}
                <IconButton
                  className="ml-auto"
                  disabled={products.length <= 1}
                  label={`移除 ${product.styleNo}`}
                  name="close"
                  onClick={() => onChange(products.filter((each) => each.key !== product.key))}
                  size="sm"
                />
              </div>
              <ColorPicker
                choices={choices[product.styleNo] ?? { status: 'pending' }}
                error={errors?.[index]?.color ?? errors?.[index]?.styleNo}
                label={`${product.styleNo} 的颜色`}
                onChange={(color) =>
                  onChange(
                    products.map((each) => (each.key === product.key ? { ...each, color } : each)),
                  )
                }
                onRetry={() => onRetry(product.styleNo)}
                value={product.color}
              />
            </li>
          )
        })}
      </ul>
      {products.length < MAX_PRODUCTS ? (
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex min-w-0 items-center gap-2">
            <Input
              aria-invalid={addError === null ? undefined : true}
              aria-label="款号"
              autoComplete="off"
              maxLength={MAX_STYLE_NO_CHARS}
              onChange={(event) => {
                setAddError(null)
                setStyleNo(event.target.value)
              }}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
                event.preventDefault()
                void add()
              }}
              placeholder="输入款号"
              spellCheck={false}
              value={styleNo}
              wrapperClassName="min-w-0 flex-1"
            />
            <Button
              disabled={styleNo.trim() === ''}
              loading={adding}
              onClick={() => void add()}
              size="md"
              variant="outlined"
            >
              添加款号
            </Button>
          </div>
          <FieldError message={addError ?? undefined} />
        </div>
      ) : null}
    </section>
  )
}

type ColorPickerProps = {
  label: string
  value: string
  choices: ColorChoices
  error: string | undefined
  onChange: (color: string) => void
  onRetry: () => void
}

function ColorPicker({ choices, error, label, onChange, onRetry, value }: ColorPickerProps) {
  if (choices.status === 'pending') {
    return (
      <div
        aria-label="正在读取颜色"
        className="h-(--control-height-sm) w-44 rounded-full bg-surface-container-low motion-safe:animate-pulse"
        role="status"
      />
    )
  }
  const options = choices.status === 'ready' ? choices.options : []
  const selected = sameColor(value, ANY_COLOR)
    ? ANY_COLOR
    : (options.find((option) => sameColor(option.color, value))?.color ?? '')
  const stale = choices.status === 'ready' && value.trim() !== '' && selected === ''
  const message = error ?? (stale ? '请重新选择颜色' : undefined)
  return (
    <div className="flex flex-col gap-1">
      <ChipGroup
        aria-invalid={message === undefined ? undefined : true}
        aria-label={label}
        className="flex-wrap gap-1.5"
        onValueChange={(next) => {
          if (next === '' || next === selected) return
          onChange(next)
        }}
        type="single"
        value={selected}
      >
        {options.map((option) => (
          <FilterChip
            className={option.image_url === '' ? undefined : 'pl-1.5'}
            key={option.color}
            value={option.color}
          >
            {option.image_url === '' ? null : <Swatch url={option.image_url} />}
            {option.color}
          </FilterChip>
        ))}
        <FilterChip value={ANY_COLOR}>{ANY_COLOR}</FilterChip>
      </ChipGroup>
      {choices.status === 'failed' ? (
        <span className="flex flex-wrap items-center gap-2">
          <span className="text-caption text-error" role="alert">
            {choices.message}
          </span>
          <Button onClick={onRetry} size="compact" variant="outlined">
            重试
          </Button>
        </span>
      ) : null}
      <FieldError message={message} />
    </div>
  )
}

/** 色样：这个颜色的商品图，读不到就留空圆。 */
function Swatch({ url }: { url: string }) {
  const [failed, setFailed] = useState(false)
  return (
    <span className="block size-5 shrink-0 overflow-hidden rounded-full border-[0.5px] border-border bg-surface-container">
      {failed ? null : (
        <img alt="" className="size-full object-cover" onError={() => setFailed(true)} src={url} />
      )}
    </span>
  )
}
