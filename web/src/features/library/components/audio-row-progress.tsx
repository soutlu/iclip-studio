import type { ReferenceAudio } from '@/shared/api/reference-audios'
import { formatClock } from '@/shared/lib/duration'
import { useAuditionRatio, Waveform, type Audition } from '@/shared/ui/audition'

// 只有正在放（或暂停着）的那一行挂这几块：它们订阅每帧的进度，整列不跟着重画

type RowProgressProps = { audio: ReferenceAudio; audition: Audition }

/** 时长那格：放着时换成当前播放到的时刻。 */
export function RowClock({ audio, audition }: RowProgressProps) {
  const { timeMs } = useAuditionRatio(audition, audio.durationMs)
  return formatClock(timeMs / 1000)
}

type RowWaveformProps = RowProgressProps & {
  current: boolean
  onPick: (ratio: number) => void
}

/** 一行的波形：当前这条按进度上色，别的整条淡色；点哪里从哪里开始放。 */
export function RowWaveform({ audio, audition, current, onPick }: RowWaveformProps) {
  return current ? (
    <CurrentWaveform audio={audio} audition={audition} onPick={onPick} />
  ) : (
    <Waveform className="h-10" onPick={onPick} peaks={audio.peaks} />
  )
}

function CurrentWaveform({ audio, audition, onPick }: Omit<RowWaveformProps, 'current'>) {
  const { ratio } = useAuditionRatio(audition, audio.durationMs)
  return <Waveform className="h-10" onPick={onPick} peaks={audio.peaks} progress={ratio} />
}
