import type { Overview } from '../audit.api'
import { relativeDelta } from '../overview-delta'
import { deltaTitleOf, EMPTY, fmtCount, fmtLength, lengthParts } from '../overview-format'
import { DeltaText, MiniHead, Panel, StackBar, StackKeys, Stat } from './overview-bits'

export function LengthPanel({ overview }: { overview: Overview }) {
  const current = overview.current.metrics
  const previous = overview.previous.metrics
  const hasLength = current.lengthVideos > 0
  const [lengthValue, lengthUnit] = lengthParts(current.lengthSeconds)
  const otherLengthSeconds = Math.round(
    current.lengthSeconds - current.finalLengthSeconds - current.discardedLengthSeconds,
  )
  const lengthShares = [
    { color: 'var(--color-chart-1)', name: '最终出片长度', seconds: current.finalLengthSeconds },
    { color: 'var(--color-chart-3)', name: '废片长度', seconds: current.discardedLengthSeconds },
    ...(otherLengthSeconds > 0
      ? [{ color: 'var(--color-chart-neutral)', name: '其他', seconds: otherLengthSeconds }]
      : []),
  ]
  return (
    <Panel>
      <MiniHead
        end={
          hasLength ? (
            <DeltaText
              delta={relativeDelta(current.lengthSeconds, previous.lengthSeconds, 'down')}
              title={deltaTitleOf(overview)}
            />
          ) : null
        }
        info="仅统计成功出片的秒数，失败的不计入。一个镜头成功生成多条时，最后一条计入最终出片长度，其余计入废片长度。最后一条由样片转出时，该样片计入其他；没有对话或镜号的出片也计入其他。"
        title="视频生成总时长"
      />
      {hasLength ? (
        <>
          <Stat
            sub={`${fmtCount(current.completedVideos)} 条成功出片，平均每条 ${fmtLength(current.lengthSeconds / current.lengthVideos)}`}
            unit={lengthUnit}
            value={lengthValue}
          />
          <StackBar parts={lengthShares.map(({ color, seconds }) => ({ color, value: seconds }))} />
          <StackKeys
            items={lengthShares.map(({ color, name, seconds }) => ({
              color,
              name,
              value: fmtLength(seconds),
            }))}
          />
        </>
      ) : (
        <Stat sub={`${fmtCount(current.completedVideos)} 条成功出片，暂无片长数据`} value={EMPTY} />
      )}
    </Panel>
  )
}
