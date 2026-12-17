import { useState } from 'react'
import type { Task } from '../tasks.api'
import { ProductColorText } from './task-product-color'
import { ProductImagePicker } from './task-product-picker'
import { ProductTab, ProductTabList } from './task-product-tabs'
import { ProductFacts, ProductWall } from './task-product-wall'
import { usePickerMemory } from './use-picker-memory'
import type { ProductImageEditing } from './use-product-image-drafts'

type TaskProduct = Task['products'][number]

const imagesLabel = (position: number) => `第 ${position + 1} 款商品的产品图`

// 后端的 coverUrl 在有产品图时就是第一张；只有这一款本来没有产品图时它才是系统取的默认封面
const fallbackOf = (product: TaskProduct) =>
  product.imageUrls.length === 0 ? product.coverUrl : null

/**
 * 详情「需求信息」里的需求商品：款号胶囊切换当前款，下面是当前款的图墙。`editing` 给了（进行中单的制作人）
 * 就能加图、移除、设为首图、清空本款，改动先只存在前端；否则只读。
 */
export function TaskInfoProducts({
  editing,
  task,
}: {
  editing: ProductImageEditing | null
  task: Task
}) {
  const [current, setCurrent] = useState(0)
  const position = Math.min(current, task.products.length - 1)
  const product = task.products[position]
  const imagesOf = (at: number) => editing?.imagesOf(at) ?? task.products[at]?.imageUrls ?? []

  return (
    <div className="flex flex-col gap-3">
      <ProductTabList label="需求商品款号">
        {task.products.map((each, at) => (
          <ProductTab
            active={at === position}
            count={imagesOf(at).length}
            index={at}
            key={each.styleNo}
            onSelect={() => setCurrent(at)}
            styleNo={each.styleNo}
            thumbUrl={imagesOf(at)[0] ?? fallbackOf(each)}
          />
        ))}
      </ProductTabList>
      {product === undefined ? null : editing === null ? (
        <ProductWall
          details={<ProductDetails product={product} />}
          fallbackUrl={fallbackOf(product)}
          key={position}
          label={imagesLabel(position)}
          urls={product.imageUrls}
        />
      ) : (
        <ProducerWall editing={editing} key={position} position={position} product={product} />
      )}
    </div>
  )
}

function ProductDetails({ product }: { product: TaskProduct }) {
  return (
    <>
      <ProductFacts brandName={product.brand?.name} ctName={product.ct?.name} />
      <ProductColorText value={product.color} />
    </>
  )
}

type ProducerWallProps = {
  editing: ProductImageEditing
  position: number
  product: TaskProduct
}

function ProducerWall({ editing, position, product }: ProducerWallProps) {
  const picker = usePickerMemory()
  const slot = editing.slot(position)
  const urls = editing.imagesOf(position)
  return (
    <ProductWall
      details={<ProductDetails product={product} />}
      edit={{
        onChange: (next) => editing.change(position, next),
        onClear: () => editing.change(position, []),
        onPickerOpen: () => picker.reset(product.styleNo, product.color),
        picker: <ProductImagePicker picker={picker} slot={slot} />,
        slot,
      }}
      fallbackUrl={urls.length > 0 ? null : fallbackOf(product)}
      label={imagesLabel(position)}
      urls={urls}
    />
  )
}
