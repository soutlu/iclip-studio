import type {
  LibraryScript,
  LibraryShotGroup,
  LibraryTake,
  LibraryVersionOut,
  LibraryVideo,
} from './library.api'

export const durationSecondsOf = (durationMs: number | null, take: LibraryTake): number | null => {
  if (durationMs !== null) return durationMs / 1000
  if (take.seconds !== null && take.seconds > 0) return take.seconds
  return take.script?.timeline.at(-1)?.end ?? null
}

export const cardTitleOf = (video: Pick<LibraryVideo, 'title'>): string => video.title ?? '接口提交'

export const formatSecond = (seconds: number): string => String(Math.round(seconds * 10) / 10)

export type PromptSegment = { start: number } & (
  { kind: 'text'; text: string } | { kind: 'image'; number: number; url: string }
)

export const promptSegmentsOf = (
  text: string,
  referenceImageUrls: readonly string[],
): PromptSegment[] => {
  const segments: PromptSegment[] = []
  let start = 0
  for (const part of text.split(/(@Image\d+)/)) {
    if (part !== '') {
      const number = Number(/^@Image(\d+)$/.exec(part)?.[1])
      const url = number > 0 ? referenceImageUrls[number - 1] : undefined
      segments.push(
        url === undefined
          ? { kind: 'text', start, text: part }
          : { kind: 'image', number, start, url },
      )
    }
    start += part.length
  }
  return segments
}

export const cutIndexAt = (script: LibraryScript, seconds: number): number =>
  script.timeline.findIndex((cut) => seconds >= cut.start && seconds < cut.end)

export type LibraryVersion = LibraryVersionOut & { label: string }

export const versionsOf = (group: LibraryShotGroup): LibraryVersion[] =>
  group.versions.map((version, order) => ({ ...version, label: `第 ${order + 1} 版` }))

export const groupNamesOf = (groups: readonly LibraryShotGroup[]): string[] => {
  const unnumbered = groups.filter((group) => group.shotIndex === null).length
  let seen = 0
  return groups.map((group) => {
    if (group.shotIndex !== null) return String(group.shotIndex)
    seen += 1
    return unnumbered > 1 ? `无镜号 ${seen}` : '无镜号'
  })
}
