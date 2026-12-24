import {
  videoModelFamily,
  videoModelShortName,
  type VideoModelFamily,
} from '@/shared/lib/video-model-support'
import type { Overview } from '../audit.api'
import { fmtCount, fmtRate } from '../overview-format'
import { LegendItem, Mark, MiniHead, Panel } from './overview-bits'

type ModelGroup = VideoModelFamily | 'other'
type Tone = { color: string; ink: string }

// 同系列的模型用同一个图表色，系列内按条数由实到浅；不认识的模型和未记录的归为一组。
const GROUP_TONES: Record<ModelGroup, Tone> = {
  other: { color: 'var(--color-chart-3)', ink: 'var(--color-on-tone)' },
  seedance: { color: 'var(--color-chart-1)', ink: 'var(--color-on-primary)' },
  wan: { color: 'var(--color-chart-2)', ink: 'var(--color-on-tone)' },
}
const TINTS = [50, 25, 12] as const
const NAMED_LIMIT = TINTS.length + 1

const tinted = (color: string, percent: number): Tone => ({
  color: `color-mix(in srgb, ${color} ${percent}%, transparent)`,
  ink: 'var(--color-on-surface)',
})
const toneOf = (group: ModelGroup, step: number): Tone => {
  const tint = TINTS[step - 1]
  return tint === undefined ? GROUP_TONES[group] : tinted(GROUP_TONES[group].color, tint)
}
const REST = tinted('var(--color-chart-neutral)', 50)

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

type ModelCount = Pick<Slice, 'name' | 'videos' | 'sameStyle'> & { group: ModelGroup }

// 同一个模型按上游账号有多个 id，按短名合并。
function modelsOf(shares: Overview['videoModels']): ModelCount[] {
  const models = new Map<string, ModelCount>()
  for (const { model, sameStyleVideos, videos } of shares) {
    const name = model === null ? '未记录' : videoModelShortName(model)
    const merged = models.get(name)
    models.set(name, {
      group: (model === null ? undefined : videoModelFamily(model)) ?? 'other',
      name,
      sameStyle: (merged?.sameStyle ?? 0) + sameStyleVideos,
      videos: (merged?.videos ?? 0) + videos,
    })
  }
  return [...models.values()].toSorted((a, b) => b.videos - a.videos)
}

// 条数最多的几个模型单列，同组的排在一起；排在后面的并成一段。
function slicesOf(shares: Overview['videoModels']): Slice[] {
  const ranked = modelsOf(shares)
  const groups = new Map<ModelGroup, Slice[]>()
  for (const { group, ...model } of ranked.slice(0, NAMED_LIMIT)) {
    const siblings = groups.get(group) ?? []
    groups.set(group, [
      ...siblings,
      { ...model, ...toneOf(group, siblings.length), key: model.name },
    ])
  }
  const named = [...groups.values()].flat()
  const rest = ranked.slice(NAMED_LIMIT)
  if (rest.length === 0) return named
  return [
    ...named,
    {
      ...REST,
      key: '\0rest',
      name: '其余模型',
      sameStyle: rest.reduce((sum, model) => sum + model.sameStyle, 0),
      videos: rest.reduce((sum, model) => sum + model.videos, 0),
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
        if (share === 0) return null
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
