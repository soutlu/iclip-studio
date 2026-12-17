import { useState } from 'react'
import { Icon } from '@/shared/icons'
import { imageThumbnailUrl } from '@/shared/lib/media-url'
import { useCatalogImages } from '@/shared/style-images'
import { IconButton } from '@/shared/ui/button'
import { Tag } from '@/shared/ui/tag'
import {
  ANY_COLOR,
  MAX_COLOR_CHARS,
  MAX_STYLE_NO_CHARS,
  normalizeStyleNo,
  type ProductForm,
} from '../task-form'
import { ComboInput, FieldError, TrailingInput } from './task-field-controls'
import { TaskProductImages } from './task-product-images'
import { useStyleLookup } from './use-style-lookup'

type TaskProductRowProps = {
  index: number
  product: ProductForm
  errors: { styleNo?: string; color?: string } | undefined
  removable: boolean
  onChange: (patch: Partial<ProductForm>) => void
  onRemove: () => void
  onBusyChange: (busy: boolean) => void
}

/** 一款商品：缩略图、款号（查到品牌就在框内显示）、颜色、删除，下面一排产品图。 */
export function TaskProductRow({
  errors,
  index,
  onBusyChange,
  onChange,
  onRemove,
  product,
  removable,
}: TaskProductRowProps) {
  const { brandName, settled } = useStyleLookup(product.styleNo)
  const catalog = useCatalogImages(settled)
  const images = catalog.data ?? []
  const colors = [...new Set(images.map((image) => image.colorName))]
  const color = product.color.trim()
  const cover =
    product.imageUrls[0] ??
    (images.find((image) => image.colorName === color) ?? images[0])?.url ??
    null
  const name = `第 ${index + 1} 款商品`

  return (
    <li className="flex flex-col gap-2">
      <div className="flex items-start gap-2">
        <Thumbnail url={cover} />
        <div className="grid min-w-0 flex-1 gap-2 sm:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <div className="flex min-w-0 flex-col gap-1">
            <TrailingInput
              aria-invalid={errors?.styleNo !== undefined || undefined}
              aria-label={`${name}的款号`}
              autoComplete="off"
              maxLength={MAX_STYLE_NO_CHARS}
              onBlur={() => {
                const normalized = normalizeStyleNo(product.styleNo)
                if (normalized !== product.styleNo) onChange({ styleNo: normalized })
              }}
              onChange={(event) => onChange({ styleNo: event.target.value.toUpperCase() })}
              placeholder="输入款号"
              reserve={brandName === null ? '' : 'pr-32'}
              spellCheck={false}
              trailing={
                brandName === null ? null : (
                  <Tag className="mr-1.5 max-w-28 truncate" title={brandName}>
                    {brandName}
                  </Tag>
                )
              }
              value={product.styleNo}
            />
            <FieldError message={errors?.styleNo} />
          </div>
          <div className="flex min-w-0 flex-col gap-1">
            <ComboInput
              aria-invalid={errors?.color !== undefined || undefined}
              aria-label={`${name}的颜色`}
              maxLength={MAX_COLOR_CHARS}
              menuLabel={`选择${name}的颜色`}
              onChange={(next) => onChange({ color: next })}
              options={[...colors, ANY_COLOR]}
              placeholder="选择或填写颜色"
              value={product.color}
            />
            <FieldError message={errors?.color} />
          </div>
        </div>
        {removable ? (
          <IconButton label={`删除${name}`} name="delete" onClick={onRemove} size="lg" />
        ) : null}
      </div>
      <div className="pl-13">
        <TaskProductImages
          label={`${name}的产品图`}
          onBusyChange={onBusyChange}
          onChange={(imageUrls) => onChange({ imageUrls })}
          styleNo={settled ?? ''}
          value={product.imageUrls}
        />
      </div>
    </li>
  )
}

/** 该款的缩略图：第一张产品图，没有就用该款商品图，都没有显示占位图标；读不到也回到占位。 */
function Thumbnail({ url }: { url: string | null }) {
  const [failed, setFailed] = useState<string | null>(null)
  const shown = url !== null && failed !== url
  return (
    <span className="grid size-11 shrink-0 place-items-center overflow-hidden rounded-sm border-[0.5px] border-border bg-surface-container text-on-surface-variant">
      {shown ? (
        <img
          alt=""
          className="size-full object-cover"
          onError={() => setFailed(url)}
          src={imageThumbnailUrl(url, 'resize,m_fill,w_88,h_88/format,webp')}
        />
      ) : (
        <Icon decorative name="image" />
      )}
    </span>
  )
}
