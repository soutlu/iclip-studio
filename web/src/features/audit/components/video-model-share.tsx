import { videoModelShortName } from '@/shared/lib/video-model-support'
import type { Overview } from '../audit.api'
import { fmtCount, fmtRate } from '../overview-format'
import { LegendItem, Mark, MiniHead, Panel } from './overview-bits'

// 按全部出片条数排名取图表分类色；排在色板之后的模型并成一段「其余模型」，用中性灰。
const PALETTE = [
  'var(--color-chart-1)',
  'var(--color-chart-2)',
  'var(--color-chart-3)',
  'var(--color-chart-4)',
] as const

// 分类色没有配对的字色，借有序色阶最深一档的配对字色：浅色外观为白字、深色外观为深字。
// 中性灰的明暗与分类色相反，段内字改用正文色。
const SEGMENT_INK = 'var(--color-on-chart-ord-5)'
const REST = { color: 'var(--color-chart-neutral)', ink: 'var(--color-on-surface)' }

type Slice = {
  key: string
  name: string
  color: string
  ink: string
  videos: number
  sameStyle: number
}

const ROWS = [
  { label: '全部出片', count: (slice: Slice) => slice.videos },
  { label: '做同款', count: (slice: Slice) => slice.sameStyle },
  { label: '其他出片', count: (slice: Slice) => slice.videos - slice.sameStyle },
] as const

function slicesOf(shares: Overview['videoModels']): Slice[] {
  const ranked = shares.toSorted((a, b) => b.videos - a.videos)
  const named = ranked.slice(0, PALETTE.length).map((share, index) => ({
    color: PALETTE[index] ?? REST.color,
    ink: SEGMENT_INK,
    key: share.model ?? '',
    name: share.model === null ? '未记录' : videoModelShortName(share.model),
    sameStyle: share.sameStyleVideos,
    videos: share.videos,
  }))
  const rest = ranked.slice(PALETTE.length)
  if (rest.length === 0) return named
  return [
    ...named,
    {
      ...REST,
      key: '\0rest',
      name: '其余模型',
      sameStyle: rest.reduce((sum, share) => sum + share.sameStyleVideos, 0),
      videos: rest.reduce((sum, share) => sum + share.videos, 0),
    },
  ]
}

function ShareBar({
  slices,
  count,
}: {
  slices: readonly Slice[]
  count: (slice: Slice) => number
}) {
  const total = slices.reduce((sum, slice) => sum + count(slice), 0)
  if (total === 0) return <span className="flex h-7.5 items-center">暂无出片</span>
  return (
    <div className="flex h-7.5 gap-0.5 overflow-hidden rounded-sm">
      {slices.map((slice) => {
        const share = count(slice) / total
        return (
          <i
            className="flex min-w-0 items-center justify-center text-label font-semibold not-italic"
            key={slice.key}
            style={{ background: slice.color, color: slice.ink, flex: `${share} 0 0` }}
            title={`${slice.name}：${fmtRate(share)}`}
          >
            {share >= 0.1 ? fmtRate(share) : ''}
          </i>
        )
      })}
    </div>
  )
}

export function VideoModelShare({ shares }: { shares: Overview['videoModels'] }) {
  const slices = slicesOf(shares)
  const all = shares.reduce((sum, share) => sum + share.videos, 0)
  const sameStyle = shares.reduce((sum, share) => sum + share.sameStyleVideos, 0)
  return (
    <Panel>
      <MiniHead
        end={
          all === 0 ? null : (
            <span className="text-label text-on-surface-muted">
              全部 {fmtCount(all)} 条 · 做同款 {fmtCount(sameStyle)} 条 · 其他{' '}
              {fmtCount(all - sameStyle)} 条
            </span>
          )
        }
        info="按所选时间范围内成功出片的条数统计，样片转出的 1080p 也算一条"
        title="视频模型占比"
      />
      {all === 0 ? (
        <p className="mt-0.5 text-body text-on-surface-variant">所选时间范围内暂无出片</p>
      ) : (
        <>
          <div className="mt-2 flex flex-col gap-2.5">
            {ROWS.map((row) => (
              <div
                className="grid grid-cols-[64px_1fr] items-center gap-3 text-label text-on-surface-muted"
                key={row.label}
              >
                <span>{row.label}</span>
                <ShareBar count={row.count} slices={slices} />
              </div>
            ))}
          </div>
          <div className="mt-2.5 flex flex-wrap items-center gap-x-6 gap-y-1 text-label sm:ml-19">
            {slices.map((slice) => (
              <LegendItem key={slice.key} marks={<Mark color={slice.color} kind="swatch" />}>
                <span className="text-on-surface-variant">{slice.name}</span>
              </LegendItem>
            ))}
          </div>
        </>
      )}
    </Panel>
  )
}
