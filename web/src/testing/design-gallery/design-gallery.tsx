import { useState } from 'react'
import { Button } from '@/shared/ui/button'
import { Tag } from '@/shared/ui/tag'
import { ComponentSections } from './component-sections'
import { TokenSections } from './token-sections'

const NAV_LINKS = [
  { href: '#tokens', label: '颜色 Token' },
  { href: '#contrast', label: '对比度' },
  { href: '#typography', label: '字阶与阴影' },
  { href: '#buttons', label: '按钮' },
  { href: '#fields', label: '表单与选择' },
  { href: '#feedback', label: '反馈与浮层' },
  { href: '#icons', label: '图标库' },
] as const

export function DesignGallery() {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains('dark'))
  const [compact, setCompact] = useState(false)
  const [themeVersion, setThemeVersion] = useState(0)

  const handleToggleTheme = () => {
    const next = !dark
    document.documentElement.classList.toggle('dark', next)
    setDark(next)
    setThemeVersion((v) => v + 1)
  }

  return (
    <div className="min-h-screen bg-background text-on-surface">
      <header className="layer-sidebar sticky top-0 border-b border-hairline bg-surface/95 backdrop-blur-sm">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-6 py-3">
          <div className="flex items-center gap-2.5">
            <h1 className="text-title font-semibold text-on-surface">iClip 设计系统画廊</h1>
            <Tag variant="soft">仅开发期</Tag>
          </div>

          <nav aria-label="画廊分区导航" className="flex flex-wrap items-center gap-3">
            {NAV_LINKS.map((item) => (
              <a
                className="text-ui text-on-surface-variant hover:text-on-surface"
                href={item.href}
                key={item.href}
              >
                {item.label}
              </a>
            ))}
          </nav>

          <div className="flex items-center gap-2">
            <Button onClick={() => setCompact((v) => !v)} size="compact" variant="outlined">
              {compact ? '宽屏视图' : '紧凑视图'}
            </Button>
            <Button
              leadingIcon={dark ? 'theme-light' : 'theme-dark'}
              onClick={handleToggleTheme}
              size="compact"
              variant="inverted"
            >
              {dark ? '切换浅色' : '切换深色'}
            </Button>
          </div>
        </div>
      </header>

      <main
        className={`mx-auto flex flex-col gap-12 px-6 py-8 ${compact ? 'max-w-3xl' : 'max-w-7xl'}`}
      >
        <TokenSections themeVersion={themeVersion} />
        <ComponentSections />
      </main>
    </div>
  )
}
