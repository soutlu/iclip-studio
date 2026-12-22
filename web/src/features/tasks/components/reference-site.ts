import type { IconName } from '@/shared/icons'

type ReferenceSite = { name: string; icon: IconName }

const SITES: readonly (ReferenceSite & { hosts: readonly string[] })[] = [
  { hosts: ['tiktok.com', 'douyin.com'], icon: 'platform-tiktok', name: 'TikTok' },
  { hosts: ['instagram.com'], icon: 'platform-instagram', name: 'Instagram' },
  { hosts: ['youtube.com', 'youtu.be'], icon: 'platform-youtube', name: 'YouTube' },
  { hosts: ['facebook.com', 'fb.watch'], icon: 'platform-facebook', name: 'Facebook' },
]

/** 参考视频的链接来自哪个网站；不认识的写主机名。 */
export const referenceSiteOf = (url: string): ReferenceSite => {
  const host = URL.parse(url)?.hostname.replace(/^www\./, '') ?? ''
  const known = SITES.find(({ hosts }) =>
    hosts.some((each) => host === each || host.endsWith(`.${each}`)),
  )
  return known ?? { icon: 'link', name: host }
}
