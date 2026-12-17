import { StyleImagePanel } from '@/shared/style-images'
import type { ProductImageSlot } from './use-product-image-queue'
import type { usePickerMemory } from './use-picker-memory'

type ProductImagePickerProps = {
  picker: ReturnType<typeof usePickerMemory>
  slot: ProductImageSlot
}

/** 选图弹层里的全站选图面板：点图即转存并加入当前款，再点移出；满 16 张后没选的置灰。 */
export function ProductImagePicker({ picker, slot }: ProductImagePickerProps) {
  return (
    <StyleImagePanel
      full={slot.full}
      memory={picker.memory}
      onMemoryChange={picker.setMemory}
      onToggle={(item, styleNo) => slot.toggleCatalog(item.path, styleNo)}
      selected={slot.selected}
    />
  )
}
