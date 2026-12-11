import type { ReactNode } from 'react'
import { cn } from '@/shared/lib/utils'
import type { Metrics, Overview } from '../audit.api'
import { deltaTitleOf, EMPTY, fmtCount, fmtDuration, fmtRate, fmtTokens } from '../overview-format'
import {
  DELTA_SPECS,
  METRICS,
  metricDelta,
  relativeDelta,
  withUnit,
  type Delta,
} from '../overview-model'
import { DeltaText, Section, ToneText } from './overview-bits'
import { TableCard, TableScroll, TD, TH } from './table-bits'

const points = (value: number) => `${Math.round(value * 100)} 个百分点`

// 差值的说法：[比全部小时的词, 比全部大时的词]，以及差值绝对值的写法。
const VERSUS = {
  attempts: { words: ['少', '多'], amount: (value: number) => `${value.toFixed(1)} 次` },
  oneTake: { words: ['低', '高'], amount: points },
  effective: { words: ['低', '高'], amount: points },
  cycle: { words: ['短', '长'], amount: fmtDuration },
  perDelivery: { words: ['少', '多'], amount: fmtTokens },
} as const

type MetricRow = keyof typeof VERSUS

const METRIC_ROWS: readonly MetricRow[] = [
  'attempts',
  'oneTake',
  'effective',
  'cycle',
  'perDelivery',
]

const COLUMNS = ['指标', '做同款', '全部', '做同款比全部', '做同款环比'] as const

type Row = { label: string; sameStyle: string; all: string; versus: ReactNode; delta: Delta | null }

const valueOf = (key: MetricRow, metrics: Metrics) => {
  const raw = METRICS[key].raw(metrics)
  return raw === null ? EMPTY : withUnit(METRICS[key], raw)
}

// 做同款比全部：差值按该指标的写法取整，取整后为 0 记为持平；不设样本门槛。
function versusAll(key: MetricRow, sameStyle: Metrics, all: Metrics): ReactNode {
  const mine = METRICS[key].raw(sameStyle)
  const theirs = METRICS[key].raw(all)
  if (mine === null || theirs === null) return EMPTY
  const diff = mine - theirs
  const amount = VERSUS[key].amount(Math.abs(diff))
  if (Number.parseFloat(amount) === 0) return <ToneText tone="flat">持平</ToneText>
  const better = DELTA_SPECS[key].better === (diff > 0 ? 'up' : 'down')
  return (
    <ToneText tone={better ? 'good' : 'bad'}>
      {VERSUS[key].words[diff < 0 ? 0 : 1]} {amount}
    </ToneText>
  )
}

export function SameStyleSection({ id, overview }: { id: string; overview: Overview }) {
  const { current, previous } = overview.sameStyle
  const all = overview.current.metrics
  const share = all.completedVideos === 0 ? null : current.completedVideos / all.completedVideos
  const rows: Row[] = [
    {
      all: `${fmtCount(all.completedVideos)} 条`,
      delta: relativeDelta(current.completedVideos, previous.completedVideos, 'up'),
      label: '出片条数',
      sameStyle: `${fmtCount(current.completedVideos)} 条`,
      versus:
        share === null ? (
          EMPTY
        ) : (
          <span className="text-label text-on-surface-variant">占 {fmtRate(share)}</span>
        ),
    },
    ...METRIC_ROWS.map((key) => ({
      all: valueOf(key, all),
      delta: metricDelta(key, current, previous),
      label: METRICS[key].label,
      sameStyle: valueOf(key, current),
      versus: versusAll(key, current, all),
    })),
  ]
  const deltaTitle = deltaTitleOf(overview)
  const count = `所选时间范围内做同款出片 ${fmtCount(current.completedVideos)} 条`
  return (
    <Section
      aside={
        <span className="text-label text-on-surface-muted">
          {share === null ? count : `${count}，占全部出片 ${fmtRate(share)}`}
        </span>
      }
      id={id}
      info="从资料库「成片素材」「爆款素材库」点做同款新开的对话；「全部」列为所有出片，环比为做同款与上期相比，样本不足时不显示"
      title="做同款"
    >
      <TableCard>
        <TableScroll>
          <table
            aria-label="做同款与全部对照"
            className="w-full border-separate border-spacing-0 text-body"
          >
            <thead>
              <tr>
                {COLUMNS.map((name) => (
                  <th className={TH} key={name} scope="col">
                    {name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr className="group/row hover:bg-state-hover" key={row.label}>
                  <td className={cn(TD, 'text-on-surface')}>{row.label}</td>
                  <td className={cn(TD, 'font-semibold text-on-surface')}>{row.sameStyle}</td>
                  <td className={cn(TD, 'text-on-surface-variant')}>{row.all}</td>
                  <td className={TD}>{row.versus}</td>
                  <td className={TD}>
                    {row.delta === null ? (
                      EMPTY
                    ) : (
                      <DeltaText delta={row.delta} title={deltaTitle} />
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
      </TableCard>
    </Section>
  )
}
