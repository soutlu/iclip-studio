import { colorOptionsOf, useCatalogImages } from '@/shared/style-images'
import { emptyProduct, MAX_PRODUCTS, type ProductForm, type TaskFormErrors } from '../task-form'
import { FieldLabel } from './task-field-controls'
import { ProductColorField } from './task-product-color'
import { ProductImagePicker } from './task-product-picker'
import { ProductTab, ProductTabList } from './task-product-tabs'
import { ProductFacts, ProductWall } from './task-product-wall'
import { defaultCoverOf, usePickerMemory } from './use-picker-memory'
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
const messagesOf = (errors: ProductErrors | undefined) =>
  [errors?.styleNo, errors?.color].filter((each) => each !== undefined)

/** 新建 / 编辑弹窗的「商品信息」：顶部款号胶囊切换当前款，下面是当前款的颜色与图墙。 */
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
    const product = products.find((each) => each.key === key)
    if (product === undefined) return
    if (styleNo === '') {
      // 刚点「+」加出来、一个字没填的款直接丢掉；原来有款号的就当没改
      if (product.styleNo.trim() === '' && products.length > 1) remove(key)
      return
    }
    onProductsChange((prev) => prev.map((each) => (each.key === key ? { ...each, styleNo } : each)))
  }

  // 当前款的颜色错误标在颜色上；其余的错误写在胶囊下面，看不见的款也能知道哪里不对
  const lines = products.flatMap((product, at) => {
    const own = errors?.[at]
    const shown =
      at === index ? [own?.styleNo].filter((each) => each !== undefined) : messagesOf(own)
    return shown.length === 0 ? [] : [`${productName(at)}：${shown.join('，')}`]
  })

  return (
    <section className="flex flex-col gap-3" data-products>
      <FieldLabel required>商品信息</FieldLabel>
      <ProductTabList
        addDisabled={products.length >= MAX_PRODUCTS}
        errors={lines}
        label="商品款号"
        onAdd={add}
      >
        {products.map((product, at) => (
          <EditorTab
            active={at === index}
            error={messagesOf(errors?.[at]).join('，') || undefined}
            index={at}
            key={product.key}
            onRemove={products.length > 1 ? () => remove(product.key) : undefined}
            onRenameCancel={() => {
              onRenamingChange(null)
              if (product.styleNo.trim() === '' && products.length > 1) remove(product.key)
            }}
            onRenameConfirm={(styleNo) => confirmRename(product.key, styleNo)}
            onRenameStart={() => onRenamingChange(product.key)}
            onSelect={() => onCurrentChange(product.key)}
            product={product}
            renaming={renaming === product.key}
            styleNoError={errors?.[at]?.styleNo}
          />
        ))}
      </ProductTabList>
      {active === undefined ? null : (
        <EditorWall
          colorError={errors?.[index]?.color}
          index={index}
          // 换款时弹层与放大图都重来
          key={active.key}
          onChange={(patch) =>
            onProductsChange((prev) =>
              prev.map((each) => (each.key === active.key ? { ...each, ...patch } : each)),
            )
          }
          product={active}
          slot={slotOf(active.key)}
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
  styleNoError: string | undefined
  renaming: boolean
  onSelect: () => void
  onRenameStart: () => void
  onRenameConfirm: (styleNo: string) => void
  onRenameCancel: () => void
  onRemove: (() => void) | undefined
}

/** 编辑时的胶囊：缩略图是第一张产品图，没有就用该款商品图里所选颜色的第一张。 */
function EditorTab({ product, ...props }: EditorTabProps) {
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
        styleNoError: props.styleNoError,
      }}
      error={props.error}
      index={props.index}
      onSelect={props.onSelect}
      styleNo={product.styleNo}
      thumbUrl={product.imageUrls[0] ?? defaultCoverOf(images, product.color)}
    />
  )
}

type EditorWallProps = {
  product: ProductForm
  index: number
  colorError: string | undefined
  slot: ProductImageSlot
  onChange: (patch: Partial<ProductForm>) => void
}

function EditorWall({ colorError, index, onChange, product, slot }: EditorWallProps) {
  const name = productName(index)
  const styleNo = product.styleNo
  const catalog = useCatalogImages(styleNo === '' ? null : styleNo)
  const images = catalog.data ?? []
  const { brandName, ctName } = useStyleLookup(styleNo)
  const picker = usePickerMemory()
  // 查不到款号、没配置或读取失败时颜色退化为输入框
  const options =
    styleNo === '' || catalog.isError ? [] : catalog.isPending ? null : colorOptionsOf(images)

  return (
    <ProductWall
      details={
        <>
          <ProductFacts brandName={brandName} ctName={ctName} />
          <ProductColorField
            error={colorError}
            label={`${name}的颜色`}
            onChange={(color) => onChange({ color })}
            options={options}
            value={product.color}
          />
        </>
      }
      edit={{
        onChange: (imageUrls) => onChange({ imageUrls }),
        onPickerOpen: () => picker.reset(styleNo, product.color),
        picker: <ProductImagePicker picker={picker} slot={slot} />,
        slot,
      }}
      fallbackUrl={product.imageUrls.length > 0 ? null : defaultCoverOf(images, product.color)}
      label={`${name}的产品图`}
      urls={product.imageUrls}
    />
  )
}
