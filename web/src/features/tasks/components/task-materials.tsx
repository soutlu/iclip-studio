import { useState, type ReactNode } from 'react'
import { Icon } from '@/shared/icons'
import { imageThumbnailUrl } from '@/shared/lib/media-url'
import { useFileDropTarget } from '@/shared/ui/file-drop'
import { MediaLightbox } from '@/shared/ui/media-lightbox'
import type { MediaRatios } from '../media-ratios'
import type { Task } from '../tasks.api'
import { ProductImageAdder, ReferenceAdder } from './material-adders'
import { AddTileFace, BusyTile, MaterialTile } from './material-tile'
import { FieldError } from './task-field-controls'
import { ReferenceTile } from './task-reference-tile'
import type { MaterialEditing, ReferenceItem, TaskMaterials } from './use-task-materials'
import { useTileSorting } from './use-tile-sorting'

type TaskProduct = Task['products'][number]

/** 文件落在哪一组上：第几款，或参考视频。 */
export type DropGroup = number | 'references'

type TaskMaterialsSectionProps = {
  task: Task
  materials: TaskMaterials
  ratios: MediaRatios
  /** 下单人或制作人：转存失败的参考视频可以重试。 */
  canRetry: boolean
  onFiles: (files: readonly File[], group: DropGroup) => void
  /** 还没有交付视频时最后一格是「上传交付视频」；不该出现时为 null。 */
  onChooseDelivery: (() => void) | null
}

/**
 * 面板里的素材：每款一组产品图，接着是参考视频，全部等高、按原比例摆开，点开放大看。制作人能加图、加视频、移除、
 * 拖动排序，也能把文件直接拖到某一组上。
 */
export function TaskMaterialsSection({
  canRetry,
  materials,
  onChooseDelivery,
  onFiles,
  ratios,
  task,
}: TaskMaterialsSectionProps) {
  const { editing, references } = materials
  const errors =
    editing === null
      ? []
      : [
          ...task.products.map((_, position) => editing.slot(position).error),
          editing.referenceError,
        ].filter((error) => error !== null)
  return (
    <div className="task-panel-materials flex flex-col gap-2">
      <div className="task-materials" data-part="materials">
        {task.products.map((product, position) => (
          <ProductGroup
            editing={editing}
            joined={position > 0 && task.products[position - 1]?.styleNo === product.styleNo}
            key={`${product.styleNo}:${product.color}`}
            onFiles={(files) => onFiles(files, position)}
            position={position}
            product={product}
            ratios={ratios}
            urls={materials.imagesOf(position)}
          />
        ))}
        {references.length === 0 && editing === null ? null : (
          <ReferenceGroup
            canRetry={canRetry}
            editing={editing}
            onFiles={(files) => onFiles(files, 'references')}
            ratios={ratios}
            references={references}
            taskId={task.id}
          />
        )}
        {onChooseDelivery === null ? null : (
          <div data-part="group">
            <ul data-part="tiles">
              <MaterialTile ratio={1.24}>
                <button
                  className="task-tile-add task-tile-deliver ui-focus"
                  onClick={onChooseDelivery}
                  title="点击或拖入视频"
                  type="button"
                >
                  <AddTileFace icon="upload" text="上传交付视频" />
                </button>
              </MaterialTile>
            </ul>
          </div>
        )}
      </div>
      {errors.map((error) => (
        <div key={error} role="alert">
          <FieldError message={error} />
        </div>
      ))}
    </div>
  )
}

/** 一组素材：上面是格子，下面写名称与说明。`onFiles` 给了就能把文件拖上来。 */
function Group({
  children,
  joined = false,
  name,
  note,
  onFiles,
}: {
  children: ReactNode
  name: string
  note?: string
  joined?: boolean
  onFiles: ((files: readonly File[]) => void) | null
}) {
  const receive = (files: File[]) => onFiles?.(files)
  const drop = useFileDropTarget({ blocked: false, onDirectory: receive, onFiles: receive })
  return (
    <div
      aria-label={note === undefined ? name : `${name} ${note}`}
      data-drop={drop.dragOver ? '' : undefined}
      data-joined={joined ? '' : undefined}
      data-part="group"
      role="group"
      {...(onFiles === null ? {} : drop.dragHandlers)}
    >
      <ul className="flex flex-wrap gap-2" data-part="tiles">
        {children}
      </ul>
      <p className="mt-1.5 flex w-max flex-col gap-0.5 text-label" data-part="label">
        <b className="font-semibold text-on-surface">{name}</b>
        {note === undefined ? null : <span className="text-on-surface-variant">{note}</span>}
      </p>
    </div>
  )
}

function ProductGroup({
  editing,
  joined,
  onFiles,
  position,
  product,
  ratios,
  urls,
}: {
  product: TaskProduct
  position: number
  joined: boolean
  urls: readonly string[]
  editing: MaterialEditing | null
  ratios: MediaRatios
  onFiles: (files: readonly File[]) => void
}) {
  const label = `第 ${position + 1} 款商品的产品图`
  const slot = editing?.slot(position)
  const { lifted, order, tileProps } = useTileSorting(
    urls,
    editing === null ? null : (next) => editing.changeImages(position, next),
  )
  const [viewing, setViewing] = useState<number | null>(null)
  return (
    <Group
      joined={joined}
      name={product.styleNo}
      note={product.color === '' ? '未选颜色' : product.color}
      onFiles={editing === null ? null : onFiles}
    >
      {order.map((url, index) => {
        const src = imageThumbnailUrl(url, 'resize,h_400/format,webp')
        return (
          <MaterialTile
            key={url}
            lifted={lifted === url}
            ratio={ratios.ratioOf(src, 1)}
            remove={
              editing === null
                ? undefined
                : {
                    label: `移除${label} ${index + 1}`,
                    onRemove: () =>
                      editing.changeImages(
                        position,
                        urls.filter((each) => each !== url),
                      ),
                  }
            }
            sorting={tileProps(url)}
          >
            <button
              aria-label={`查看${label} ${index + 1}`}
              className="task-tile-face cursor-zoom-in ui-focus"
              onClick={() => setViewing(index)}
              type="button"
            >
              <img
                alt=""
                className="size-full object-cover"
                draggable={false}
                onLoad={(event) => ratios.measure(src, event.currentTarget)}
                src={src}
              />
            </button>
          </MaterialTile>
        )
      })}
      {urls.length === 0 && (slot?.inFlight ?? 0) === 0 ? <EmptyProduct product={product} /> : null}
      {Array.from({ length: slot?.inFlight ?? 0 }, (_, index) => (
        <BusyTile key={`busy-${index}`} label="正在添加图片" ratio={1} />
      ))}
      {slot === undefined || slot.full ? null : (
        <ProductImageAdder label={label} product={product} slot={slot} />
      )}
      <MediaLightbox
        media={
          viewing === null
            ? null
            : {
                images: urls.map((url, index) => ({ name: `${label} ${index + 1}`, url })),
                kind: 'gallery',
                name: product.styleNo,
                start: viewing,
              }
        }
        onClose={() => setViewing(null)}
      />
    </Group>
  )
}

/** 这一款还没有产品图：显示系统取的默认封面，没有封面时是占位图标。 */
function EmptyProduct({ product }: { product: TaskProduct }) {
  const [viewing, setViewing] = useState(false)
  const { coverUrl, styleNo } = product
  if (coverUrl === null) {
    return (
      <MaterialTile ratio={1}>
        <span className="task-tile-face text-on-surface-muted">
          <span className="grid size-full place-items-center">
            <Icon label="暂无产品图" name="image" size="lg" />
          </span>
        </span>
      </MaterialTile>
    )
  }
  return (
    <MaterialTile ratio={1}>
      <button
        aria-label={`查看 ${styleNo} 的默认封面`}
        className="task-tile-face cursor-zoom-in ui-focus"
        onClick={() => setViewing(true)}
        type="button"
      >
        <FallbackCover url={coverUrl} />
      </button>
      <MediaLightbox
        media={viewing ? { kind: 'image', name: `${styleNo} 的默认封面`, url: coverUrl } : null}
        onClose={() => setViewing(false)}
      />
    </MaterialTile>
  )
}

function ReferenceGroup({
  canRetry,
  editing,
  onFiles,
  ratios,
  references,
  taskId,
}: {
  references: readonly ReferenceItem[]
  editing: MaterialEditing | null
  ratios: MediaRatios
  taskId: string
  canRetry: boolean
  onFiles: (files: readonly File[]) => void
}) {
  const urls = references.map(({ url }) => url)
  const { lifted, order, tileProps } = useTileSorting(
    urls,
    editing === null ? null : editing.changeReferences,
  )
  return (
    <Group name="参考视频" onFiles={editing === null ? null : onFiles}>
      {order.map((url, index) => {
        const item = references.find((each) => each.url === url)
        return item === undefined ? null : (
          <ReferenceTile
            canRetry={canRetry}
            item={item}
            key={item.reference?.id ?? url}
            lifted={lifted === url}
            name={`参考视频 ${index + 1}`}
            onRemove={
              editing === null
                ? undefined
                : () => editing.changeReferences(urls.filter((each) => each !== url))
            }
            ratios={ratios}
            sorting={tileProps(url)}
            taskId={taskId}
          />
        )
      })}
      {editing?.uploads.map(({ key, name, progress }) => (
        <BusyTile
          key={key}
          label={`${name} 上传进度`}
          percent={Math.round(progress * 100)}
          ratio={9 / 16}
        />
      ))}
      {editing === null ? null : (
        <ReferenceAdder
          onAdd={(url) => editing.changeReferences([...urls, url])}
          onUpload={editing.uploadReferences}
          references={references}
        />
      )}
    </Group>
  )
}

/** 默认封面：低饱和、半透明，左下角小字「默认」。 */
function FallbackCover({ url }: { url: string }) {
  return (
    <span className="relative block size-full">
      <img
        alt=""
        className="size-full object-cover opacity-60 saturate-50"
        draggable={false}
        src={imageThumbnailUrl(url, 'resize,m_fill,w_400,h_400/format,webp')}
      />
      <span className="absolute bottom-1.5 left-1.5 rounded-xs bg-surface px-1.5 text-caption text-on-surface-muted">
        默认
      </span>
    </span>
  )
}
