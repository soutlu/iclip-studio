const MIB = 1024 * 1024

/** TikTok 收的视频上限，与后端一致：投放平台为 TikTok 的单，交付与发布都按它判定。 */
export const TIKTOK_MAX_VIDEO_BYTES = 100 * MIB

/** 上限的写法，如「100 MB」。 */
export const TIKTOK_MAX_VIDEO_SIZE = `${TIKTOK_MAX_VIDEO_BYTES / MIB} MB`

/** 需求单的投放平台是不是 TikTok：不分大小写，与后端一致。 */
export const targetsTikTok = (platform: string | null): boolean =>
  platform?.trim().toLowerCase() === 'tiktok'
