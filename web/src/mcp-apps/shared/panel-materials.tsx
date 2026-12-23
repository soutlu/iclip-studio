import { useState } from 'react'
import {
  MaterialGroup,
  MaterialSection,
  StyleSections,
} from '@/features/tasks/components/material-group'
import { MaterialTile } from '@/features/tasks/components/material-tile'
import { OverlayButton, REVEAL } from '@/features/tasks/components/overlay-button'
import { PlayMark } from '@/features/tasks/components/play-mark'
import { ReferenceLinkBody } from '@/features/tasks/components/reference-link-body'
import { referenceSiteOf } from '@/features/tasks/components/reference-site'
import { PORTRAIT_RATIO, type MediaRatios } from '@/features/tasks/media-ratios'
import { Icon } from '@/shared/icons'
import { imageThumbnailUrl, videoSnapshotUrl } from '@/shared/lib/media-url'
import { cn } from '@/shared/lib/utils'
import { MediaFallback } from '@/shared/ui/media-fallback'
import { useCardRuntime } from './card-runtime-context'
import type { PanelViewer } from './use-panel-viewer'
import type { Reference, TaskDetailView } from './views'

const POSTER_WIDTH = 720

type Product = TaskDetailView['products'][number]

type PanelMaterialsProps = {
  products: readonly Product[]
  references: readonly Reference[]
  ratios: MediaRatios
  viewer: PanelViewer
}

/** 面板里的素材：一款一块，款号在上、各颜色的图并排在下；接着是参考视频。等高、按原比例摆开。 */
export function PanelMaterials({ products, ratios, references, viewer }: PanelMaterialsProps) {
  const { canOpenLinks } = useCardRuntime()
  const sources = references.map(({ source_url, url }) => source_url ?? url)
  return (
    <div className="task-panel-materials flex flex-col gap-2">
      <div className="task-materials" data-part="materials">
        <StyleSections products={products} styleNoOf={({ style_no }) => style_no}>
          {(product, position) => (
            <ProductGroup
              key={product.color}
              label={`第 ${position + 1} 款商品的产品图`}
              product={product}
              ratios={ratios}
              viewer={viewer}
            />
          )}
        </StyleSections>
        {references.length === 0 ? null : (
          <MaterialSection name="参考视频">
            <MaterialGroup label="参考视频">
              {references.map((reference, index) => (
                <ReferenceTile
                  key={reference.url}
                  name={`参考视频 ${index + 1}`}
                  ratios={ratios}
                  reference={reference}
                  viewer={viewer}
                />
              ))}
            </MaterialGroup>
          </MaterialSection>
        )}
      </div>
      {/* 宿主不能替卡片打开链接时，写出地址供复制 */}
      {canOpenLinks || sources.length === 0 ? null : (
        <ul aria-label="参考视频的链接" className="flex flex-col gap-1">
          {sources.map((source) => (
            <li className="text-label break-all text-on-surface-variant select-text" key={source}>
              {source}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function ProductGroup({
  label,
  product,
  ratios,
  viewer,
}: {
  product: Product
  label: string
  ratios: MediaRatios
  viewer: PanelViewer
}) {
  const { image_urls: urls, style_no: styleNo } = product
  const color = product.color === '' ? '未选颜色' : product.color
  const images = urls.map((url, index) => ({ name: `${styleNo} 的产品图 ${index + 1}`, url }))
  return (
    <MaterialGroup label={`${styleNo} ${color}`} note={color}>
      {urls.map((url, index) => {
        const src = imageThumbnailUrl(url, 'resize,h_400/format,webp')
        return (
          <MaterialTile key={url} ratio={ratios.ratioOf(src, 1)}>
            <button
              aria-label={`查看${label} ${index + 1}`}
              className="task-tile-face cursor-zoom-in ui-focus"
              onClick={() => viewer.open({ images, kind: 'gallery', name: styleNo, start: index })}
              type="button"
            >
              <TileImage ratios={ratios} src={src} />
            </button>
          </MaterialTile>
        )
      })}
      {urls.length > 0 ? null : (
        <MaterialTile ratio={1}>
          <span className="task-tile-face text-on-surface-muted">
            <span className="grid size-full place-items-center">
              <Icon label="暂无产品图" name="image" size="lg" />
            </span>
          </span>
        </MaterialTile>
      )}
    </MaterialGroup>
  )
}

/** 铺满一格的图；读不到时（限时地址过期等）显示失败占位。 */
export function TileImage({ ratios, src }: { src: string; ratios: MediaRatios }) {
  const [failed, setFailed] = useState<string | null>(null)
  if (failed === src) return <MediaFallback compact kind="image" />
  return (
    <img
      alt=""
      className="absolute inset-0 size-full object-cover"
      decoding="async"
      draggable={false}
      onError={() => setFailed(src)}
      onLoad={(event) => ratios.measure(src, event.currentTarget)}
      src={src}
    />
  )
}

function ReferenceTile({
  name,
  ratios,
  reference,
  viewer,
}: {
  name: string
  reference: Reference
  ratios: MediaRatios
  viewer: PanelViewer
}) {
  const { canOpenLinks, openLink } = useCardRuntime()
  const { error, source_url: sourceUrl, status, url } = reference
  const source = sourceUrl ?? url
  if (status === 'ready') {
    const poster = videoSnapshotUrl(url, POSTER_WIDTH)
    return (
      <MaterialTile ratio={ratios.ratioOf(poster, PORTRAIT_RATIO)}>
        <button
          aria-label={`播放${name}`}
          className="task-tile-face cursor-pointer ui-focus"
          onClick={() => viewer.open({ kind: 'video', name, poster, url })}
          type="button"
        >
          {poster === undefined ? null : <TileImage ratios={ratios} src={poster} />}
          <PlayMark className="size-8" />
        </button>
        {sourceUrl === null || !canOpenLinks ? null : (
          <span className={cn('absolute bottom-1.5 left-1.5', REVEAL)}>
            <OverlayButton
              icon={referenceSiteOf(sourceUrl).icon}
              label={`打开${name}的原链接`}
              onClick={() => openLink(sourceUrl)}
            />
          </span>
        )}
      </MaterialTile>
    )
  }
  return (
    <MaterialTile ratio={PORTRAIT_RATIO}>
      <span className="task-tile-face task-tile-link">
        {canOpenLinks ? (
          <button
            aria-label={`打开${name}的原链接`}
            className="absolute inset-0 ui-state cursor-pointer rounded-[inherit] ui-focus ui-focus-inline"
            onClick={() => openLink(source)}
            title={source}
            type="button"
          />
        ) : null}
        <ReferenceLinkBody error={error} source={source} status={status} />
      </span>
    </MaterialTile>
  )
}
