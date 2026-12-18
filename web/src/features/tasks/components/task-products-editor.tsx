import { cn } from '@/shared/lib/utils'
import { useCatalogImages } from '@/shared/style-images'
import { emptyProduct, MAX_PRODUCTS, type ProductForm, type TaskFormErrors } from '../task-form'
import { FieldLabel } from './task-field-controls'
import { ProductImagesField } from './task-product-images'
import { ProductTab, ProductTabList } from './task-product-tabs'
import { ProductFacts } from './task-product-wall'
import { defaultCoverOf } from './use-picker-memory'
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
 * 「品牌 · CT」，多款时胶囊换到下一行；下面是当前款的产品图。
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
  const { brandName, ctName } = useStyleLookup(active?.styleNo ?? '')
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

  // 款号的错误写在胶囊下面，看不见的款也能知道哪里不对
  const lines = products.flatMap((_, at) => {
    const message = errors?.[at]?.styleNo
    return message === undefined ? [] : [`${productName(at)}：${message}`]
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
          error={errors?.[at]?.styleNo}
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
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <FieldLabel required>商品信息</FieldLabel>
        {multiple ? null : <div className="min-w-0 flex-1">{tabs}</div>}
        <div className={cn('min-w-0', multiple ? 'flex-1' : 'ml-auto max-w-full')}>
          <ProductFacts brandName={brandName} ctName={ctName} />
        </div>
        {multiple ? <div className="min-w-0 basis-full">{tabs}</div> : null}
      </div>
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

type EditorTabProps = {
  product: ProductForm
  index: number
  active: boolean
  error: string | undefined
  renaming: boolean
  onSelect: () => void
  onRenameStart: () => void
  onRenameConfirm: (styleNo: string) => void
  onRenameCancel: () => void
  onRemove: (() => void) | undefined
}

/** 编辑时的胶囊：缩略图是第一张产品图，没有就用该款商品图里的第一张。 */
function EditorTab({ error, product, ...props }: EditorTabProps) {
  const images = useCatalogImages(product.styleNo === '' ? null : product.styleNo).data ?? []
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
        styleNoError: error,
      }}
      error={error}
      index={props.index}
      onSelect={props.onSelect}
      styleNo={product.styleNo}
      thumbUrl={product.imageUrls[0] ?? defaultCoverOf(images, product.color)}
    />
  )
}
