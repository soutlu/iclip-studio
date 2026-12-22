import { DeliveryVersions } from '@/features/tasks/components/delivery-versions'
import { PlayMark } from '@/features/tasks/components/play-mark'
import type { MediaRatios } from '@/features/tasks/media-ratios'
import { momentShortLabel } from '@/features/tasks/task-dates'
import { Icon } from '@/shared/icons'
import { useCardRuntime } from './card-runtime-context'
import { deliveryRatioOf, posterOf } from './delivery-poster'
import { TileImage } from './panel-materials'
import type { PanelViewer } from './use-panel-viewer'
import type { Delivery } from './views'

type DeliveryStageProps = {
  /** 交付过的各版，按版本号升序。 */
  deliveries: readonly Delivery[]
  /** 正在看的那一版。 */
  shown: Delivery
  onPick: (version: number) => void
  /** 请求进行中，不能换版。 */
  locked: boolean
  ratios: MediaRatios
  viewer: PanelViewer
}

/** 面板左边的交付视频，多版时在标题旁切换；同一版还带着交付链接的写在画面下面。 */
export function DeliveryStage({
  deliveries,
  locked,
  onPick,
  ratios,
  shown,
  viewer,
}: DeliveryStageProps) {
  const { delivery_url: link, video } = shown
  const poster = posterOf(shown)
  return (
    <section aria-label="交付视频" className="task-panel-video" data-part="video">
      <DeliveryVersions
        disabled={locked}
        onPick={(id) => onPick(Number(id))}
        value={String(shown.version)}
        versions={deliveries.toReversed().map((each) => ({
          id: String(each.version),
          title: `${each.producer} · ${momentShortLabel(each.delivered_at)}`,
          version: each.version,
        }))}
      />
      <div className="relative" style={{ aspectRatio: deliveryRatioOf(shown, ratios) }}>
        {video !== null ? (
          <button
            aria-label={`播放 ${video.file_name}`}
            className="task-tile-face cursor-pointer ui-focus"
            onClick={() =>
              viewer.open({ kind: 'video', name: video.file_name, poster, url: video.url })
            }
            type="button"
          >
            {poster === undefined ? null : <TileImage ratios={ratios} src={poster} />}
            <PlayMark className="size-15" />
          </button>
        ) : (
          <span className="task-tile-face">
            <span className="grid size-full place-content-center justify-items-center gap-2 p-4 text-center">
              <Icon
                label={link === null ? '没有交付视频' : '交付链接'}
                name={link === null ? 'video' : 'link'}
                size="lg"
              />
              {link === null ? null : <DeliveryLink url={link} />}
            </span>
          </span>
        )}
      </div>
      {link === null || video === null ? null : (
        <p className="mt-2 flex min-w-0 items-center gap-1 text-on-surface-variant">
          <Icon className="shrink-0" decorative name="link" size="xs" />
          <DeliveryLink url={link} />
        </p>
      )}
    </section>
  )
}

/** 交付链接：宿主能打开链接时点了由宿主打开，不能时是可选中的地址。 */
function DeliveryLink({ url }: { url: string }) {
  const { canOpenLinks, openLink } = useCardRuntime()
  const text = url.replace(/^https?:\/\//, '')
  return canOpenLinks ? (
    <button
      aria-label="打开交付链接"
      className="line-clamp-3 min-w-0 cursor-pointer rounded-xs text-label break-all text-on-surface-variant ui-focus hover:text-on-surface"
      onClick={() => openLink(url)}
      title={url}
      type="button"
    >
      {text}
    </button>
  ) : (
    <span className="min-w-0 text-label break-all text-on-surface-variant select-text">{url}</span>
  )
}
