import type { ReactNode } from 'react'
import { cn } from '@/shared/lib/utils'
import type { Metrics, Overview } from '../audit.api'
import {
  deltaTitleOf,
  EMPTY,
  fmtCount,
  fmtDuration,
  fmtRate,
  fmtTokens,
  statParts,
} from '../overview-format'
import { relativeDelta } from '../overview-delta'
import { DELTA_SPECS, METRICS, metricDelta, withUnit } from '../overview-model'
import {
  DeltaText,
  MiniHead,
  Panel,
  Section,
  StackBar,
  StackKeys,
  Stat,
  ToneText,
} from './overview-bits'

const points = (value: number) => `${Math.round(value * 100)} 个百分点`

// 差值的说法：[比其他出片小时的词, 比其他出片大时的词]，以及差值绝对值的写法。
const VERSUS = {
  attempts: { words: ['少', '多'], amount: (value: number) => `${value.toFixed(1)} 次` },
  oneTake: { words: ['低', '高'], amount: points },
  effective: { words: ['低', '高'], amount: points },
  cycle: { words: ['短', '长'], amount: fmtDuration },
  perDelivery: { words: ['少', '多'], amount: fmtTokens },
} as const

type MetricCardKey = keyof typeof VERSUS

const METRIC_CARDS: readonly MetricCardKey[] = [
  'attempts',
  'oneTake',
  'effective',
  'cycle',
  'perDelivery',
]

const SAME_STYLE_COLOR = 'var(--color-chart-1)'
const OTHERS_COLOR = 'var(--color-chart-2)'

// 做同款比其他出片：差值按该指标的写法取整，取整后为 0 记为持平；不设样本门槛。
function versusOthers(key: MetricCardKey, mine: number | null, theirs: number | null): ReactNode {
  if (mine === null || theirs === null) return EMPTY
  const diff = mine - theirs
  const amount = VERSUS[key].amount(Math.abs(diff))
  if (Number.parseFloat(amount) === 0) return <ToneText tone="flat">与其他出片持平</ToneText>
  const better = DELTA_SPECS[key].better === (diff > 0 ? 'up' : 'down')
  return (
    <ToneText tone={better ? 'good' : 'bad'}>
      比其他出片{VERSUS[key].words[diff < 0 ? 0 : 1]} {amount}
    </ToneText>
  )
}

type CompareRow = { label: string; value: number; text: string; color: string; ink: string }

// 做同款与其他出片各一根短条，长度按两者中较大的值折算。
function CompareBars({ rows }: { rows: readonly CompareRow[] }) {
  const max = Math.max(...rows.map((row) => row.value))
  return (
    <div className="mt-3 flex flex-col gap-1.5">
      {rows.map((row) => (
        <div className="flex items-center gap-2 text-label" key={row.label}>
          <span className="w-12 shrink-0 text-on-surface-variant">{row.label}</span>
          <span aria-hidden className="flex h-2 flex-1">
            <i
              className="rounded-full"
              style={{
                background: row.color,
                width: `${max === 0 ? 0 : (row.value / max) * 100}%`,
              }}
            />
          </span>
          <span className={cn('w-16 shrink-0 text-right tabular-nums', row.ink)}>{row.text}</span>
        </div>
      ))}
    </div>
  )
}

function MetricCard({
  metric,
  current,
  previous,
  others,
  deltaTitle,
}: {
  metric: MetricCardKey
  current: Metrics
  previous: Metrics
  others: Metrics
  deltaTitle: string
}) {
  const spec = METRICS[metric]
  const [value, unit] = statParts(metric, current)
  const delta = metricDelta(metric, current, previous)
  const mine = spec.raw(current)
  const theirs = spec.raw(others)
  return (
    <Panel>
      <MiniHead
        end={delta === null ? null : <DeltaText delta={delta} title={deltaTitle} />}
        title={spec.label}
      />
      <Stat sub={versusOthers(metric, mine, theirs)} unit={unit} value={value} />
      {mine === null || theirs === null ? null : (
        <CompareBars
          rows={[
            {
              color: SAME_STYLE_COLOR,
              ink: 'font-semibold text-on-surface',
              label: '做同款',
              text: withUnit(spec, mine),
              value: mine,
            },
            {
              color: OTHERS_COLOR,
              ink: 'font-medium text-on-surface-variant',
              label: '其他',
              text: withUnit(spec, theirs),
              value: theirs,
            },
          ]}
        />
      )}
    </Panel>
  )
}

export function SameStyleSection({ id, overview }: { id: string; overview: Overview }) {
  const { current, previous, others } = overview.sameStyle
  const all = overview.current.metrics
  const share = all.completedVideos === 0 ? null : current.completedVideos / all.completedVideos
  const deltaTitle = deltaTitleOf(overview)
  const count = `所选时间范围内做同款出片 ${fmtCount(current.completedVideos)} 条`
  return (
    <Section
      aside={
        <span className="text-label text-on-surface-muted">
          {share === null
            ? count
            : `${count}，占全部出片 ${fmtRate(share)}；各项与其他出片（${fmtCount(others.completedVideos)} 条）对比`}
        </span>
      }
      id={id}
      info="从资料库「成片素材」点做同款新开的对话；其他出片为同一时间范围内不是做同款的出片。每件出片的 token 含没有出片的对话的消耗。"
      title="做同款"
    >
      <div className="grid gap-3 md:grid-cols-3">
        <Panel>
          <MiniHead
            end={
              <DeltaText
                delta={relativeDelta(current.completedVideos, previous.completedVideos, 'up')}
                title={deltaTitle}
              />
            }
            title="出片条数"
          />
          <Stat
            sub={share === null ? EMPTY : `占全部出片 ${fmtRate(share)}`}
            unit="条"
            value={fmtCount(current.completedVideos)}
          />
          <StackBar
            parts={[
              { color: SAME_STYLE_COLOR, value: current.completedVideos },
              { color: OTHERS_COLOR, value: others.completedVideos },
            ]}
          />
          <StackKeys
            items={[
              {
                color: SAME_STYLE_COLOR,
                name: '做同款',
                value: `${fmtCount(current.completedVideos)} 条`,
              },
              {
                color: OTHERS_COLOR,
                name: '其他出片',
                value: `${fmtCount(others.completedVideos)} 条`,
              },
            ]}
          />
        </Panel>
        {METRIC_CARDS.map((metric) => (
          <MetricCard
            current={current}
            deltaTitle={deltaTitle}
            key={metric}
            metric={metric}
            others={others}
            previous={previous}
          />
        ))}
      </div>
    </Section>
  )
}
