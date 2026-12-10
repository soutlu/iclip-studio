type VideoModelProfile = {
  matches: RegExp
  shortName: string
  /** 同一系列的模型在菜单里排在一起，系列之间画分隔线。 */
  family: string
  /** 能直接出 1080p（不经样片转出）。 */
  direct1080p?: true
  unsupportedAspectRatios?: readonly string[]
}

/** 认得的视频模型：按 id 匹配短名与能力；表的顺序就是出片栏里的显示顺序。 */
const PROFILES: readonly VideoModelProfile[] = [
  { direct1080p: true, family: 'wan', matches: /happywan/, shortName: 'HappyWan' },
  {
    direct1080p: true,
    family: 'wan',
    matches: /wan3/,
    shortName: 'Wan3',
    unsupportedAspectRatios: ['21:9'],
  },
  { family: 'seedance', matches: /seedance-2-5-flash/, shortName: 'SD2.5 Flash' },
  { family: 'seedance', matches: /seedance-2-5(?!-flash)/, shortName: 'SD2.5' },
]

const rankOf = (model: string): number => {
  const rank = PROFILES.findIndex((profile) => profile.matches.test(model))
  return rank === -1 ? PROFILES.length : rank
}

/** 出片栏里显示的短名；不认识的模型显示完整 id。 */
export const videoModelShortName = (model: string): string =>
  PROFILES[rankOf(model)]?.shortName ?? model

/** 模型所属系列；不认识的模型都归为 undefined，排在最后自成一组。 */
export const videoModelFamily = (model: string): string | undefined =>
  PROFILES[rankOf(model)]?.family

/** 模型能否直接出 1080p；未选模型或不认识的模型一律不能。 */
export const supportsDirect1080p = (model: string | undefined): boolean =>
  model !== undefined && PROFILES[rankOf(model)]?.direct1080p === true

/** 模型能否出该画幅；未选模型或不认识的模型一律当作能出。 */
export const supportsAspectRatio = (model: string | undefined, aspectRatio: string): boolean =>
  model === undefined ||
  !(PROFILES[rankOf(model)]?.unsupportedAspectRatios?.includes(aspectRatio) ?? false)

/** 按表的顺序排列模型；不认识的排在最后，彼此保持原来的先后。 */
export const orderVideoModels = (models: readonly string[]): string[] =>
  models.toSorted((a, b) => rankOf(a) - rankOf(b))
