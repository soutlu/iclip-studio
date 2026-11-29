import type { Shot, ShotsDocument } from './shot-document'

export const ASPECT_KEY = 'aspect_ratio'
export type DirtyKey = number | typeof ASPECT_KEY

export const shotKeys = (keys: ReadonlySet<DirtyKey>): number[] =>
  [...keys].filter((key): key is number => key !== ASPECT_KEY)

export const shotOf = (document: ShotsDocument, index: number) =>
  document.shots.find((shot) => shot.index === index)

export const sameShot = (left: Shot | undefined, right: Shot | undefined) =>
  JSON.stringify(left ?? null) === JSON.stringify(right ?? null)

export const changedKeys = (base: ShotsDocument, document: ShotsDocument) => {
  const keys = new Set<DirtyKey>(
    document.shots.flatMap((shot) =>
      sameShot(shot, shotOf(base, shot.index)) ? [] : [shot.index],
    ),
  )
  if (base.aspect_ratio !== document.aspect_ratio) keys.add(ASPECT_KEY)
  return keys
}

export const replay = (
  latest: ShotsDocument,
  mine: ShotsDocument,
  dirty: ReadonlySet<DirtyKey>,
) => ({
  ...latest,
  aspect_ratio: dirty.has(ASPECT_KEY) ? mine.aspect_ratio : latest.aspect_ratio,
  shots: latest.shots.map((shot) =>
    dirty.has(shot.index) ? (shotOf(mine, shot.index) ?? shot) : shot,
  ),
})

export const conflictingKeys = (
  base: ShotsDocument,
  latest: ShotsDocument,
  mine: ShotsDocument,
  dirty: ReadonlySet<DirtyKey>,
) => {
  const keys = new Set<DirtyKey>(
    shotKeys(dirty).filter(
      (index) =>
        !sameShot(shotOf(latest, index), shotOf(base, index)) &&
        !sameShot(shotOf(latest, index), shotOf(mine, index)),
    ),
  )
  if (
    dirty.has(ASPECT_KEY) &&
    latest.aspect_ratio !== base.aspect_ratio &&
    latest.aspect_ratio !== mine.aspect_ratio
  )
    keys.add(ASPECT_KEY)
  return keys
}
