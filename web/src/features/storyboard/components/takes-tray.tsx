import { Fragment, useEffect, useRef, useState } from 'react'
import { Icon } from '@/shared/icons'
import { videoModelShortName } from '@/shared/lib/video-model-support'
import { qualityLabelOf, takeCardSize, type Take } from '../takes'
import { TakeCard } from './take-card'
import { useHorizontalWheel } from './use-horizontal-wheel'
import { useScrollFade } from './use-scroll-fade'
import { workbenchControl } from './workbench-control'
import './takes-tray.css'

type TakeSelection = {
  selectedId: string | undefined
  onSelect: (jobId: string) => void
}

type TakesTrayProps = TakeSelection & {
  takes: readonly Take[] | undefined
  error: string | undefined
}

export function TakesTray({ error, takes, ...selection }: TakesTrayProps) {
  if (error !== undefined)
    return (
      <section aria-label="本组素材片" className="storyboard-takes">
        <p className="storyboard-takes-head text-error" role="alert">
          {error}
        </p>
      </section>
    )
  if (takes === undefined || takes.length === 0) return null
  return <TakesRail takes={takes} {...selection} />
}

function TakesRail({ onSelect, selectedId, takes }: TakeSelection & { takes: readonly Take[] }) {
  const railRef = useRef<HTMLDivElement | null>(null)
  const { fade, width } = useScrollFade(railRef)
  useHorizontalWheel(railRef)
  const [now] = useState(() => new Date())
  const [hoveredId, setHoveredId] = useState<string>()
  const hovered = takes.find((take) => take.job.id === hoveredId)
  const summarized = hovered ?? takes.find((take) => take.job.id === selectedId)
  const newest = takes[0]?.job.id
  useEffect(() => {
    if (railRef.current !== null) railRef.current.scrollLeft = 0
  }, [newest])
  useEffect(() => {
    const rail = railRef.current
    const card = rail?.querySelector('[aria-pressed="true"]')
    if (rail === null || card === null || card === undefined) return
    const view = rail.getBoundingClientRect()
    const box = card.getBoundingClientRect()
    if (box.left < view.left) rail.scrollLeft -= view.left - box.left
    else if (box.right > view.right) rail.scrollLeft += box.right - view.right
  }, [selectedId])
  const page = (direction: -1 | 1) => {
    const rail = railRef.current
    if (rail !== null)
      rail.scrollBy({ behavior: 'smooth', left: direction * rail.clientWidth * 0.8 })
  }
  const control = workbenchControl({ shape: 'icon', size: 'sm' })

  return (
    <section aria-label="本组素材片" className="storyboard-takes">
      <div className="storyboard-takes-head">
        <h3 className="storyboard-takes-title">
          本组素材片<span className="storyboard-takes-count">{takes.length}</span>
        </h3>
        {summarized === undefined ? null : (
          <TakeSummary previewing={hovered !== undefined} take={summarized} />
        )}
        {fade === 'none' ? null : (
          <div className="storyboard-takes-pager">
            <button
              aria-label="向前滚动"
              className={control}
              disabled={fade === 'end'}
              onClick={() => page(-1)}
              title="向前滚动"
              type="button"
            >
              <Icon decorative name="back" size="xs" />
            </button>
            <button
              aria-label="向后滚动"
              className={control}
              disabled={fade === 'start'}
              onClick={() => page(1)}
              title="向后滚动"
              type="button"
            >
              <Icon decorative name="next" size="xs" />
            </button>
          </div>
        )}
      </div>
      <div className="storyboard-takes-rail storyboard-scroll-fade" data-fade={fade} ref={railRef}>
        <ul className="storyboard-takes-list">
          {takes.map((take) => (
            <TakeCard
              key={take.job.id}
              now={now}
              onHover={(over) => setHoveredId(over ? take.job.id : undefined)}
              onSelect={() => onSelect(take.job.id)}
              selected={take.job.id === selectedId}
              size={takeCardSize(take.aspect, width)}
              take={take}
            />
          ))}
        </ul>
      </div>
    </section>
  )
}

type SummaryPart = { key: string; text: string; className?: string; title?: string }

/** 标题栏摘要：模型 · 画质 · 状态，有的才显示；一段都没有时连同前面的竖线一起不显示。 */
function TakeSummary({ previewing, take }: { previewing: boolean; take: Take }) {
  const quality = qualityLabelOf(take)
  const parts: SummaryPart[] = []
  if (take.model !== undefined)
    parts.push({
      className: 'storyboard-takes-model',
      key: 'model',
      text: videoModelShortName(take.model),
      title: take.model,
    })
  if (quality !== undefined) parts.push({ key: 'quality', text: quality })
  if (take.state === 'running') parts.push({ key: 'state', text: '生成中' })
  if (take.state === 'failed')
    parts.push({ className: 'text-error', key: 'state', text: '生成失败' })
  if (parts.length === 0) return null
  return (
    <p className="storyboard-takes-summary" data-previewing={previewing || undefined}>
      {parts.map((part, index) => (
        <Fragment key={part.key}>
          {index === 0 ? null : ' · '}
          <span className={part.className} title={part.title}>
            {part.text}
          </span>
        </Fragment>
      ))}
    </p>
  )
}
