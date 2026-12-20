import type { ReactNode } from 'react'
import { Tag } from '@/shared/ui/tag'
import { LinkText } from './link-text'
import { CardImage, CardVideo } from './media'
import { brandLine, countryLabel, durationLabel } from './task-format'
import type { Reference, ShownProduct } from './views'

/** 各款商品：款号、颜色、品牌 · CT，下面一排展示图。 */
export function ProductList({ products }: { products: readonly ShownProduct[] }) {
  return (
    <ul aria-label="商品" className="flex flex-col gap-4">
      {products.map((product) => (
        <li className="flex min-w-0 flex-col gap-2" key={product.style_no}>
          <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <span className="font-semibold tracking-wide">{product.style_no}</span>
            <Tag>{product.color}</Tag>
            <span className="truncate text-label text-on-surface-muted">{brandLine(product)}</span>
          </p>
          <ProductImages product={product} />
        </li>
      ))}
    </ul>
  )
}

function ProductImages({ product }: { product: ShownProduct }) {
  if (product.image_urls.length === 0) {
    return <CardImage className="size-20" name={`${product.style_no} 的商品图`} url={null} />
  }
  return (
    <div className="flex flex-wrap gap-2">
      {product.image_urls.map((url, index) => (
        <CardImage
          className="size-20"
          key={url}
          name={`${product.style_no} 的商品图 ${index + 1}`}
          url={url}
        />
      ))}
    </div>
  )
}

type Spec = { label: string; value: string | null }

/** 规格：交付类型、制作方式、目标国家、使用平台、视频时长，没填的写「未填」。 */
export function SpecGrid({
  task,
}: {
  task: {
    delivery_type: string
    production_method: string
    country: string
    platform: string | null
    duration_seconds: number | null
  }
}) {
  const specs: Spec[] = [
    { label: '交付类型', value: task.delivery_type },
    { label: '制作方式', value: task.production_method },
    { label: '目标国家', value: countryLabel(task.country) },
    { label: '使用平台', value: task.platform },
    { label: '视频时长', value: durationLabel(task.duration_seconds) },
  ]
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-3 border-y border-hairline py-3 @md:grid-cols-3 @2xl:grid-cols-5">
      {specs.map(({ label, value }) => (
        <div className="flex min-w-0 flex-col gap-0.5" key={label}>
          <dt className="text-label text-on-surface-muted">{label}</dt>
          <dd className={value === null ? 'text-on-surface-faint' : 'truncate font-medium'}>
            {value ?? '未填'}
          </dd>
        </div>
      ))}
    </dl>
  )
}

export function TaskDescription({ text }: { text: string }) {
  return text.trim() === '' ? (
    <p className="text-body-sm text-on-surface-muted">暂未填写需求描述</p>
  ) : (
    <p className="wrap-anywhere whitespace-pre-wrap">{text}</p>
  )
}

/** 一节的小标题与内容。 */
export function FactSection({ children, title }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex min-w-0 flex-col gap-2">
      <h3 className="text-label text-on-surface-muted">{title}</h3>
      {children}
    </section>
  )
}

/**
 * 参考项，按下单时的顺序：已转存的原位播放，普通链接，正在转存的写明，转存失败的写原因。没有时不显示。
 */
export function ReferenceList({ references }: { references: readonly Reference[] }) {
  if (references.length === 0) return null
  return (
    <FactSection title="参考视频">
      <ul className="flex flex-col gap-3">
        {references.map((reference, index) => (
          <li className="flex min-w-0 flex-col items-start gap-1" key={reference.url}>
            {/* 地址在上、视频在下：上一条的转存状态与下一条的视频不会挨在一起看错归属 */}
            {reference.source_url === null ? (
              <span className="text-body-sm text-on-surface-muted">上传的视频</span>
            ) : (
              <LinkText className="max-w-full" url={reference.source_url} />
            )}
            {reference.status === 'ready' ? (
              <CardVideo
                className="aspect-[9/16] w-32 overflow-hidden rounded-md"
                label={`参考视频 ${index + 1}`}
                url={reference.url}
              />
            ) : null}
            {reference.status === 'pending' ? (
              <span className="text-caption text-on-surface-muted">正在转存</span>
            ) : reference.status === 'failed' ? (
              <span className="text-caption break-all text-error">
                {reference.error ?? '转存失败'}
              </span>
            ) : null}
          </li>
        ))}
      </ul>
    </FactSection>
  )
}
