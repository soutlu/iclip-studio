import type { LibraryTake } from './library.api'
import type { ReferenceItem } from './references.api'

/** 视频里的一镜：起止秒、最能代表它的时刻，与画面描述；没有描述时是空字符串。 */
export type LibraryShot = { start: number; end: number; frameAt: number; text: string }

const uniformShotCount = (seconds: number): number =>
  Math.min(8, Math.max(4, Math.round(seconds / 2)))

/** 成片素材的各镜：有分镜脚本照脚本，没有时按时长均分几段，只有画面、没有描述。 */
export const takeShotsOf = (take: LibraryTake, seconds: number | null): LibraryShot[] => {
  if (take.script !== null) {
    return take.script.timeline.map(({ start, end, prompt }) => ({
      end,
      frameAt: (start + end) / 2,
      start,
      text: prompt.replace(/@Image\d+\s?/g, '').trim(),
    }))
  }
  if (seconds === null || seconds <= 0) return []
  const count = uniformShotCount(seconds)
  const span = seconds / count
  return Array.from({ length: count }, (_, order) => ({
    end: (order + 1) * span,
    frameAt: (order + 0.5) * span,
    start: order * span,
    text: '',
  }))
}

export const referenceShotsOf = (item: Pick<ReferenceItem, 'shots'>): LibraryShot[] =>
  item.shots.map(({ picture, ...shot }) => ({ ...shot, text: picture }))

export const shotIndexAt = (shots: readonly LibraryShot[], seconds: number): number => {
  const next = shots.findIndex((shot) => shot.end > seconds)
  return next === -1 ? Math.max(0, shots.length - 1) : next
}

/** 描述里含搜索词的第一镜；没有搜索词或都不含时是 null。 */
export const hitShotOf = (shots: readonly LibraryShot[], q: string): number | null => {
  const wanted = q.trim().toLowerCase()
  if (wanted === '') return null
  const index = shots.findIndex((shot) => shot.text.toLowerCase().includes(wanted))
  return index === -1 ? null : index
}

const LEAD_LENGTH = 16

/** 命中处前后的一段：离开头远时从最近的断句处截起，保证命中的词落在前两行里。 */
export const hitExcerptOf = (
  text: string,
  q: string,
): { before: string; match: string; after: string } => {
  const wanted = q.trim()
  const at = text.toLowerCase().indexOf(wanted.toLowerCase())
  if (at === -1) return { after: '', before: text, match: '' }
  const lead = text.slice(Math.max(0, at - LEAD_LENGTH), at)
  const breakAt = Math.max(...[...'，。；、：,.;:'].map((mark) => lead.lastIndexOf(mark)))
  const before = at <= LEAD_LENGTH ? text.slice(0, at) : `…${lead.slice(breakAt + 1).trimStart()}`
  return {
    after: text.slice(at + wanted.length),
    before,
    match: text.slice(at, at + wanted.length),
  }
}
