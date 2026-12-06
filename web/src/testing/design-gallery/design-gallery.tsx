import { useState } from 'react'
import { ICON_NAMES } from '@/shared/icons'
import { ChipGroup, FilterChip } from '@/shared/ui/chip'
import { Tag } from '@/shared/ui/tag'
import { ComponentSections } from './component-sections'
import { ScaleSections } from './scale-sections'
import { TokenSections } from './token-sections'

const NAV_ITEMS = [
  { href: '#tokens', index: '01', label: '语义色板与表面' },
  { href: '#contrast', index: '02', label: 'WCAG 对比度' },
  { href: '#typography', index: '03', label: '字阶与海拔' },
  { href: '#buttons', index: '04', label: '按钮与图标按钮' },
  { href: '#fields', index: '05', label: '表单与选择' },
  { href: '#feedback', index: '06', label: '反馈与浮层' },
  { href: '#icons', index: '07', label: '共享图标库' },
] as const

export function DesignGallery() {
  const [theme, setTheme] = useState<'light' | 'dark'>(() =>
    document.documentElement.classList.contains('dark') ? 'dark' : 'light',
  )
  const [themeVersion, setThemeVersion] = useState(0)

  const handleThemeChange = (next: string) => {
    if (next !== 'light' && next !== 'dark') return
    document.documentElement.classList.toggle('dark', next === 'dark')
    setTheme(next)
    setThemeVersion((v) => v + 1)
  }

  return (
    <div className="min-h-screen bg-surface text-on-surface">
      <header className="layer-sidebar sticky top-0 border-b border-hairline bg-surface/90 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-7xl items-center justify-between gap-4 px-6">
          <div className="flex items-center gap-3">
            <span className="font-home-display text-title-lg font-semibold text-on-surface italic">
              iClip
            </span>
            <span className="h-4 w-px bg-hairline" />
            <span className="text-ui font-medium text-on-surface-variant">Design System</span>
            <Tag variant="soft">仅开发期</Tag>
          </div>

          <div className="flex items-center gap-3">
            <span className="hidden font-mono text-caption text-on-surface-muted tabular-nums sm:inline">
              CSS SSOT · {ICON_NAMES.length} icons
            </span>
            <ChipGroup
              onValueChange={handleThemeChange}
              size="compact"
              type="single"
              value={theme}
              variant="segmented"
            >
              <FilterChip value="light">浅色</FilterChip>
              <FilterChip value="dark">深色</FilterChip>
            </ChipGroup>
          </div>
        </div>
      </header>

      <div className="mx-auto grid max-w-7xl grid-cols-1 gap-10 px-6 py-8 lg:grid-cols-[208px_minmax(0,1fr)]">
        <aside className="hidden lg:block">
          <nav
            aria-label="设计系统目录"
            className="sticky top-20 flex flex-col gap-1 border-r border-hairline pr-4"
          >
            <span className="px-2.5 pb-2 font-mono text-caption tracking-wide text-on-surface-faint uppercase">
              On this page
            </span>
            {NAV_ITEMS.map((item) => (
              <a
                className="flex ui-state items-center gap-2.5 rounded-sm px-2.5 py-2 text-ui text-on-surface-variant ui-focus hover:text-on-surface"
                href={item.href}
                key={item.href}
              >
                <span className="font-mono text-caption text-on-surface-faint tabular-nums">
                  {item.index}
                </span>
                <span>{item.label}</span>
              </a>
            ))}
          </nav>
        </aside>

        <main className="flex min-w-0 flex-col gap-14 pb-16">
          <section className="flex flex-col gap-3 border-b border-hairline pb-8">
            <span className="font-mono text-caption tracking-wide text-on-surface-muted uppercase">
              base.css · globals.css · shared/ui
            </span>
            <h1 className="font-home-display text-headline-lg font-semibold text-on-surface sm:text-display-sm">
              iClip Design System
            </h1>
            <p className="max-w-2xl text-body text-on-surface-variant">
              直接从生产样式与共享组件原语实时渲染，界面保持纯中性克制，将视觉重心留给影像作品本身。点击色块或图标可复制对应
              Token 与名称。
            </p>
          </section>

          <TokenSections themeVersion={themeVersion} />
          <ScaleSections />
          <ComponentSections />
        </main>
      </div>
    </div>
  )
}
