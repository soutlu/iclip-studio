import { cn } from '@/shared/lib/utils'
import {
  catalogReadError,
  colorOptionsOf,
  type CatalogImage,
  type StyleColorOption,
  useCatalogImages,
} from '@/shared/style-images'
import {
  emptyProduct,
  MAX_PRODUCTS,
  sameColor,
  type ProductForm,
  type TaskFormErrors,
} from '../task-form'
import { ErrorNote, FieldLabel, ReadFailureNote } from './task-field-controls'
import { type ColorChoices, ProductColorField } from './task-product-color'
import { ProductImagesField } from './task-product-images'
import { ProductTab, ProductTabList } from './task-product-tabs'
import { ProductFacts } from './task-product-wall'
import type { ProductImageSlot } from './use-product-image-queue'
import { useStyleLookup } from './use-style-lookup'

type ProductErrors = TaskFormErrors['products'][number]

type TaskProductsEditorProps = {
  products: readonly ProductForm[]
  /** 点过保存或提交之后才有。 */
  errors: readonly ProductErrors[] | undefined
  current: string
  onCurrentChange: (key: string) => void
  /** 正在改款号的那一款。 */
  renaming: string | null
  onRenamingChange: (key: string | null) => void
  onProductsChange: (update: (products: ProductForm[]) => ProductForm[]) => void
  slotOf: (key: string) => ProductImageSlot
}

const productName = (index: number) => `第 ${index + 1} 款商品`

/**
 * 新建 / 编辑弹窗的「商品信息」：标题一行是款号胶囊（没填款号的一款直接是输入框）、「+」与当前款的
 * 「品牌 · CT」（商品库里没有这个款号时换成那句说明；读不到时换成原因与「重试」），多款时胶囊换到下一行；
 * 下面是当前款的颜色与产品图。
 */
export function TaskProductsEditor({
  current,
  errors,
  onCurrentChange,
  onProductsChange,
  onRenamingChange,
  products,
  renaming,
  slotOf,
}: TaskProductsEditorProps) {
  const index = Math.max(
    0,
    products.findIndex((product) => product.key === current),
  )
  const active = products[index]
  const { brandName, ctCode, failure, missing } = useStyleLookup(active?.styleNo ?? '')
  const multiple = products.length > 1

  const remove = (key: string) => {
    const at = products.findIndex((product) => product.key === key)
    const rest = products.filter((product) => product.key !== key)
    onProductsChange((prev) => prev.filter((product) => product.key !== key))
    const neighbor = rest[Math.min(at, rest.length - 1)]
    if (key === current && neighbor !== undefined) onCurrentChange(neighbor.key)
  }
  const add = () => {
    const product = emptyProduct()
    onProductsChange((prev) => [...prev, product])
    onCurrentChange(product.key)
    onRenamingChange(product.key)
  }
  const confirmRename = (key: string, styleNo: string) => {
    onRenamingChange(null)
    // 清空等于没改：原来有款号的照旧，没填的仍是输入框
    if (styleNo === '') return
    onProductsChange((prev) => prev.map((each) => (each.key === key ? { ...each, styleNo } : each)))
  }

  // 当前款的颜色错误标在颜色上；其余的错误写在胶囊下面，看不见的款也能知道哪里不对
  const lines = products.flatMap((_, at) => {
    const own = errors?.[at]
    const shown = [own?.styleNo, at === index ? undefined : own?.color].filter(
      (each) => each !== undefined,
    )
    return shown.length === 0 ? [] : [`${productName(at)}：${shown.join('，')}`]
  })

  const tabs = (
    <ProductTabList
      addDisabled={products.length >= MAX_PRODUCTS}
      errors={lines}
      label="商品款号"
      onAdd={add}
    >
      {products.map((product, at) => (
        <EditorTab
          active={at === index}
          errors={errors?.[at]}
          index={at}
          key={product.key}
          onRemove={multiple ? () => remove(product.key) : undefined}
          onRenameCancel={() => onRenamingChange(null)}
          onRenameConfirm={(styleNo) => confirmRename(product.key, styleNo)}
          onRenameStart={() => {
            onCurrentChange(product.key)
            onRenamingChange(product.key)
          }}
          onSelect={() => onCurrentChange(product.key)}
          product={product}
          renaming={renaming === product.key}
        />
      ))}
    </ProductTabList>
  )

  return (
    <section className="flex flex-col gap-2" data-products>
      {/* 顶端对齐、标题与品牌一行占胶囊的高度：款号下面出错误提示时它们不跟着往下移 */}
      <div className="flex min-w-0 flex-wrap items-start gap-x-3 gap-y-1">
        <div className="flex h-8 items-center">
          <FieldLabel required>商品信息</FieldLabel>
        </div>
        {/* 按胶囊本身的宽度排：窄屏放不下时品牌换到下一行，不挤压胶囊 */}
        {multiple ? null : <div className="min-w-0 flex-auto">{tabs}</div>}
        <div
          className={cn(
            'flex h-8 min-w-0 items-center',
            multiple ? 'flex-1' : 'ml-auto max-w-full',
          )}
        >
          {failure !== null ? (
            <ReadFailureNote {...failure} />
          ) : missing !== null ? (
            <ErrorNote message={missing} />
          ) : (
            <ProductFacts brandName={brandName} ctCode={ctCode} />
          )}
        </div>
        {multiple ? <div className="min-w-0 basis-full">{tabs}</div> : null}
      </div>
      {active === undefined ? null : (
        <ActiveColor
          error={errors?.[index]?.color}
          label={`${productName(index)}的颜色`}
          onChange={(color) =>
            onProductsChange((prev) =>
              prev.map((each) => (each.key === active.key ? { ...each, color } : each)),
            )
          }
          styleNo={active.styleNo}
          value={active.color}
        />
      )}
      {active === undefined ? null : (
        <ProductImagesField
          // 换款时弹层、筛选与放大图都重来
          key={active.key}
          label={`${productName(index)}的产品图`}
          onChange={(imageUrls) =>
            onProductsChange((prev) =>
              prev.map((each) => (each.key === active.key ? { ...each, imageUrls } : each)),
            )
          }
          slot={slotOf(active.key)}
          styleNo={active.styleNo}
          urls={active.imageUrls}
        />
      )}
    </section>
  )
}

type ActiveColorProps = {
  label: string
  styleNo: string
  value: string
  error: string | undefined
  onChange: (color: string) => void
}

/** 当前款的颜色：选项来自这一款的商品图；没填款号或查不到颜色时只能选「不限颜色」。 */
function ActiveColor({ error, label, onChange, styleNo, value }: ActiveColorProps) {
  const catalog = useCatalogImages(styleNo === '' ? null : styleNo)
  const choices: ColorChoices =
    styleNo === ''
      ? { note: '填写款号后可选这款的颜色', options: [], status: 'ready' }
      : catalog.isError
        ? {
            message: catalogReadError(catalog.error),
            onRetry: () => void catalog.refetch(),
            status: 'failed',
          }
        : catalog.isPending
          ? { status: 'pending' }
          : colorChoicesOf(colorOptionsOf(catalog.data))
  return (
    <ProductColorField
      choices={choices}
      error={error}
      label={label}
      onChange={onChange}
      value={value}
    />
  )
}

const colorChoicesOf = (options: readonly StyleColorOption[]): ColorChoices =>
  options.length === 0
    ? { note: '商品库里没有这款的颜色', options, status: 'ready' }
    : { options, status: 'ready' }

/** 这一款的默认封面：所选颜色的第一张商品图，没有就第一张。 */
const defaultCoverOf = (images: readonly CatalogImage[], color: string): string | null =>
  (images.find((image) => sameColor(image.colorName, color)) ?? images[0])?.url ?? null

type EditorTabProps = {
  product: ProductForm
  index: number
  active: boolean
  errors: ProductErrors | undefined
  renaming: boolean
  onSelect: () => void
  onRenameStart: () => void
  onRenameConfirm: (styleNo: string) => void
  onRenameCancel: () => void
  onRemove: (() => void) | undefined
}

/** 编辑时的胶囊：缩略图是第一张产品图，没有就用该款商品图里的第一张。 */
function EditorTab({ errors, product, ...props }: EditorTabProps) {
  const images = useCatalogImages(product.styleNo === '' ? null : product.styleNo).data ?? []
  const messages = [errors?.styleNo, errors?.color].filter((each) => each !== undefined)
  return (
    <ProductTab
      active={props.active}
      count={product.imageUrls.length}
      edit={{
        onRemove: props.onRemove,
        onRenameCancel: props.onRenameCancel,
        onRenameConfirm: props.onRenameConfirm,
        onRenameStart: props.onRenameStart,
        renaming: props.renaming,
        styleNoError: errors?.styleNo,
      }}
      error={messages.length === 0 ? undefined : messages.join('，')}
      index={props.index}
      onSelect={props.onSelect}
      styleNo={product.styleNo}
      thumbUrl={product.imageUrls[0] ?? defaultCoverOf(images, product.color)}
    />
  )
}
