type VideoModelProfile = {
  matches: RegExp
  shortName: string
  /** 能直接出 1080p（不经样片转出）。 */
  direct1080p?: true
  unsupportedAspectRatios?: readonly string[]
  unsupportedResolutions?: readonly string[]
}

/** 认得的视频模型：按 id 匹配短名与能力；表的顺序就是出片栏里的显示顺序。 */
const PROFILES: readonly VideoModelProfile[] = [
  { direct1080p: true, matches: /happywan(?!-prime)/, shortName: 'HappyWan' },
  { direct1080p: true, matches: /happywan-prime/, shortName: 'HappyWan Prime' },
  { direct1080p: true, matches: /wan3/, shortName: 'Wan3', unsupportedAspectRatios: ['21:9'] },
  { matches: /seedance-2-5-flash/, shortName: 'SD2.5 Flash' },
  { matches: /seedance-2-5(?!-flash)/, shortName: 'SD2.5' },
  { matches: /seedance-2-6-flash/, shortName: 'SD2.6 Flash', unsupportedResolutions: ['480p'] },
  { matches: /seedance-2-6(?!-flash)/, shortName: 'SD2.6', unsupportedResolutions: ['480p'] },
]

const rankOf = (model: string): number => {
  const rank = PROFILES.findIndex((profile) => profile.matches.test(model))
  return rank === -1 ? PROFILES.length : rank
}

/** 界面上显示的模型短名（出片栏、审计总览）；不认识的模型显示完整 id。 */
export const videoModelShortName = (model: string): string =>
  PROFILES[rankOf(model)]?.shortName ?? model

/** 模型能否直接出 1080p；未选模型或不认识的模型一律不能。 */
export const supportsDirect1080p = (model: string | undefined): boolean =>
  model !== undefined && PROFILES[rankOf(model)]?.direct1080p === true

/** 模型能否出该画幅；未选模型或不认识的模型一律当作能出。 */
export const supportsAspectRatio = (model: string | undefined, aspectRatio: string): boolean =>
  model === undefined ||
  !(PROFILES[rankOf(model)]?.unsupportedAspectRatios?.includes(aspectRatio) ?? false)

/** 模型能否出该分辨率；未选模型或不认识的模型一律当作能出。 */
export const supportsResolution = (model: string | undefined, resolution: string): boolean =>
  model === undefined ||
  !(PROFILES[rankOf(model)]?.unsupportedResolutions?.includes(resolution) ?? false)

/** 按表的顺序排列模型；不认识的排在最后，彼此保持原来的先后。 */
export const orderVideoModels = (models: readonly string[]): string[] =>
  models.toSorted((a, b) => rankOf(a) - rankOf(b))
