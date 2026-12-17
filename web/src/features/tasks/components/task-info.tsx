import { useRef, useState, type ReactNode } from 'react'
import { errorMessageOf } from '@/shared/api/client'
import { Icon } from '@/shared/icons'
import { imageThumbnailUrl } from '@/shared/lib/media-url'
import { MediaLightbox, type LightboxMedia } from '@/shared/ui/media-lightbox'
import { Tag } from '@/shared/ui/tag'
import { toast } from '@/shared/ui/toast'
import { DELIVERY_TYPE_LABELS, PRODUCTION_METHOD_LABELS } from '../task-labels'
import { useReplaceTaskProductImages, type Task } from '../tasks.api'
import { TaskProductImages } from './task-product-images'

type TaskProduct = Task['products'][number]

const imagesLabel = (position: number) => `第 ${position + 1} 款商品的产品图`

/** 「需求信息」页签：描述与规格、各款商品与产品图、参考链接。`editImages` 为真时产品图可以整组改。 */
export function TaskInfo({ editImages, task }: { editImages: boolean; task: Task }) {
  const specs = [
    DELIVERY_TYPE_LABELS[task.deliveryType],
    task.country,
    task.platform,
    task.durationSeconds === null ? null : `${task.durationSeconds} 秒`,
    PRODUCTION_METHOD_LABELS[task.productionMethod],
  ].filter((spec) => spec !== null && spec !== '')

  return (
    <div className="flex flex-col gap-8 pt-6">
      <Section title="需求描述">
        <p className="text-body whitespace-pre-wrap text-on-surface">
          {task.description.trim() === '' ? '暂未填写' : task.description}
        </p>
        <ul aria-label="规格" className="mt-3 flex flex-wrap gap-2">
          {specs.map((spec) => (
            <li key={spec}>
              <Tag>{spec}</Tag>
            </li>
          ))}
        </ul>
      </Section>

      <Section count={task.products.length} title="需求商品">
        <ul aria-label="需求商品" className="flex flex-col divide-y divide-hairline">
          {task.products.map((product, position) => (
            <li className="flex flex-col gap-3 py-3 first:pt-0" key={product.styleNo}>
              <ProductLine product={product} />
              <div className="pl-15">
                {editImages ? (
                  <EditableProductImages position={position} product={product} taskId={task.id} />
                ) : (
                  <ProductImageStrip label={imagesLabel(position)} urls={product.imageUrls} />
                )}
              </div>
            </li>
          ))}
        </ul>
      </Section>

      {task.referenceUrls.length > 0 ? (
        <Section title="参考链接">
          <ul className="flex flex-col gap-2">
            {task.referenceUrls.map((url) => (
              <li className="min-w-0" key={url}>
                <a
                  className="inline-flex max-w-full items-center gap-2 rounded-xs text-body text-on-surface underline decoration-hairline underline-offset-4 ui-focus hover:decoration-on-surface"
                  href={url}
                  rel="noreferrer"
                  target="_blank"
                >
                  <Icon
                    className="shrink-0 text-on-surface-variant"
                    decorative
                    name="link"
                    size="sm"
                  />
                  <span className="truncate">{url}</span>
                </a>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
    </div>
  )
}

function Section({
  children,
  count,
  title,
}: {
  children: ReactNode
  count?: number
  title: string
}) {
  return (
    <section aria-label={title}>
      <h3 className="mb-3 flex items-baseline gap-2 text-body font-semibold text-on-surface">
        {title}
        {count === undefined ? null : (
          <span className="text-label font-normal text-on-surface-muted tabular-nums">{count}</span>
        )}
      </h3>
      {children}
    </section>
  )
}

function ProductLine({ product }: { product: TaskProduct }) {
  const facts = [product.brand?.name, product.ct?.name].filter((part) => part !== undefined)
  return (
    <div className="flex min-w-0 items-center gap-3">
      <ProductCover key={product.coverUrl ?? 'none'} url={product.coverUrl} />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-body font-semibold text-on-surface">{product.styleNo}</span>
        {facts.length > 0 ? (
          <span className="truncate text-label text-on-surface-muted">{facts.join(' · ')}</span>
        ) : null}
      </div>
      <span className="shrink-0 text-body-sm text-on-surface-variant">
        {product.color === '' ? '未指定颜色' : product.color}
      </span>
    </div>
  )
}

function ProductCover({ url }: { url: string | null }) {
  const [failed, setFailed] = useState(false)
  return (
    <span className="relative grid size-12 shrink-0 place-items-center overflow-hidden rounded-md bg-surface-container-low after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:inset-ring after:inset-ring-hairline">
      {url === null || failed ? (
        <Icon className="text-outline-variant" decorative name="image" size="lg" />
      ) : (
        <img
          alt=""
          className="size-full object-cover"
          decoding="async"
          onError={() => setFailed(true)}
          src={imageThumbnailUrl(url, 'resize,s_160/format,webp')}
        />
      )}
    </span>
  )
}

/** 只读的产品图：一排小方图，点开放大。 */
function ProductImageStrip({ label, urls }: { label: string; urls: readonly string[] }) {
  const [preview, setPreview] = useState<LightboxMedia | null>(null)
  if (urls.length === 0) return null
  return (
    <>
      <div aria-label={label} className="flex flex-wrap gap-2" role="group">
        {urls.map((url, index) => (
          <button
            aria-label={`查看${label} ${index + 1}`}
            className="size-14 shrink-0 cursor-zoom-in overflow-hidden rounded-sm border-[0.5px] border-border bg-surface-container ui-focus"
            key={url}
            onClick={() => setPreview({ kind: 'image', name: `${label} ${index + 1}`, url })}
            type="button"
          >
            <img
              alt=""
              className="size-full object-cover"
              draggable={false}
              src={imageThumbnailUrl(url, 'resize,m_fill,w_112,h_112/format,webp')}
            />
          </button>
        ))}
      </div>
      <MediaLightbox media={preview} onClose={() => setPreview(null)} />
    </>
  )
}

type EditableProductImagesProps = {
  taskId: string
  position: number
  product: TaskProduct
}

/**
 * 制作人改产品图，每次改动整组 PUT。请求一条一条按顺序发：上一次没回来时只记下最新的一组，回来后再发，
 * 以最后一次为准；本地先显示改后的样子，队列发完或失败后回到服务器上的值，失败时提示。
 */
function EditableProductImages({ position, product, taskId }: EditableProductImagesProps) {
  const replace = useReplaceTaskProductImages()
  // 不能用 effect 把服务器值同步进来：每个 PUT 回来都会写缓存，会把排在后面的改动盖掉
  const [override, setOverride] = useState<string[] | null>(null)
  const queuedRef = useRef<string[] | null>(null)
  const sendingRef = useRef(false)

  const drain = async () => {
    if (sendingRef.current) return
    sendingRef.current = true
    try {
      while (queuedRef.current !== null) {
        const imageUrls = queuedRef.current
        queuedRef.current = null
        await replace.mutateAsync({ imageUrls, position, taskId })
      }
    } catch (cause) {
      queuedRef.current = null
      toast.error(errorMessageOf(cause, '保存产品图失败'))
    } finally {
      sendingRef.current = false
      setOverride(null)
    }
  }

  return (
    <TaskProductImages
      label={imagesLabel(position)}
      onChange={(urls) => {
        setOverride(urls)
        queuedRef.current = urls
        void drain()
      }}
      styleNo={product.styleNo}
      value={override ?? product.imageUrls}
    />
  )
}
