import type { IconName } from '@/shared/icons'

/** 投放平台的图标；没有对应图标的用网页图标。 */
const PLATFORM_ICONS: Readonly<Record<string, IconName>> = {
  Amazon: 'platform-amazon',
  Facebook: 'platform-facebook',
  Instagram: 'platform-instagram',
  TikTok: 'platform-tiktok',
  YouTube: 'platform-youtube',
  抖音: 'platform-tiktok',
}

export const platformIconOf = (platform: string): IconName => PLATFORM_ICONS[platform] ?? 'web'
