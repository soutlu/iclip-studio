import { useEffect, useState } from 'react'
import { toast } from '@/shared/ui/toast'
import { formatColorHex, measureContrast, sampleTokens, type Rgb } from './color-math'
import { GalleryCard, SectionBlock } from './layout-primitives'

type RoleChip = {
  name: string
  bg: string
  fg: string
}

const CORE_ROLES: RoleChip[] = [
  { name: 'primary', bg: '--color-primary', fg: '--color-on-primary' },
  { name: 'action', bg: '--color-action-neutral', fg: '--color-on-action-neutral' },
  { name: 'secondary', bg: '--color-secondary', fg: '--color-on-secondary' },
  { name: 'tertiary', bg: '--color-tertiary', fg: '--color-on-tertiary' },
  { name: 'error', bg: '--color-error', fg: '--color-on-error' },
  { name: 'inverse', bg: '--color-inverse-surface', fg: '--color-inverse-on-surface' },
]

const CONTAINER_ROLES: RoleChip[] = [
  { name: 'primary', bg: '--color-primary-container', fg: '--color-on-primary-container' },
  { name: 'secondary', bg: '--color-secondary-container', fg: '--color-on-secondary-container' },
  { name: 'tertiary', bg: '--color-tertiary-container', fg: '--color-on-tertiary-container' },
  { name: 'error', bg: '--color-error-container', fg: '--color-on-error-container' },
]

const SURFACE_LADDER: Array<{ token: string; label: string }> = [
  { token: '--color-background', label: 'bg' },
  { token: '--color-surface', label: 'surface' },
  { token: '--color-surface-container-lowest', label: 'lowest' },
  { token: '--color-surface-container-low', label: 'low' },
  { token: '--color-surface-container', label: 'container' },
  { token: '--color-surface-container-high', label: 'high' },
  { token: '--color-surface-container-highest', label: 'highest' },
  { token: '--color-card', label: 'card' },
  { token: '--color-control-well', label: 'well' },
]

const INK_LEVELS: Array<{ token: string; label: string }> = [
  { token: '--color-on-surface', label: '100' },
  { token: '--color-on-surface-variant', label: 'variant' },
  { token: '--color-on-surface-muted', label: 'muted' },
  { token: '--color-on-surface-faint', label: 'faint' },
]

const LINE_LEVELS: Array<{ token: string; label: string }> = [
  { token: '--color-focus-ring', label: 'focus' },
  { token: '--color-focus-halo', label: 'halo' },
  { token: '--color-outline', label: 'outline' },
  { token: '--color-outline-variant', label: 'variant' },
  { token: '--color-hairline', label: 'hairline' },
]

const CHART_ORD: Array<{ bg: string; fg: string }> = [
  { bg: '--color-chart-ord-1', fg: '--color-on-chart-ord-1' },
  { bg: '--color-chart-ord-2', fg: '--color-on-chart-ord-2' },
  { bg: '--color-chart-ord-3', fg: '--color-on-chart-ord-3' },
  { bg: '--color-chart-ord-4', fg: '--color-on-chart-ord-4' },
  { bg: '--color-chart-ord-5', fg: '--color-on-chart-ord-5' },
]

const TONE_SLOTS = [
  '--color-tone-slate',
  '--color-tone-teal',
  '--color-tone-umber',
  '--color-tone-copper',
  '--color-tone-ochre',
] as const

const ACCENT_SLOTS = [
  '--color-accent-1',
  '--color-accent-2',
  '--color-accent-3',
  '--color-accent-4',
  '--color-accent-5',
  '--color-accent-6',
  '--color-accent-7',
  '--color-accent-8',
] as const

const ALL_TOKENS = new Set<string>([
  '--color-background',
  '--color-on-tone',
  ...CORE_ROLES.flatMap((r) => [r.bg, r.fg]),
  ...CONTAINER_ROLES.flatMap((r) => [r.bg, r.fg]),
  ...SURFACE_LADDER.map((s) => s.token),
  ...INK_LEVELS.map((i) => i.token),
  ...LINE_LEVELS.map((l) => l.token),
  ...CHART_ORD.flatMap((c) => [c.bg, c.fg]),
  ...TONE_SLOTS,
  ...ACCENT_SLOTS,
])

function copyToken(token: string) {
  void navigator.clipboard?.writeText(`var(${token})`)
  toast.success(`已复制 ${token}`)
}

type TokenSectionsProps = {
  themeVersion: number
}

export function TokenSections({ themeVersion }: TokenSectionsProps) {
  const [colors, setColors] = useState<Record<string, Rgb>>({})

  useEffect(() => {
    const frameId = requestAnimationFrame(() => {
      setColors(sampleTokens(ALL_TOKENS))
    })
    return () => cancelAnimationFrame(frameId)
  }, [themeVersion])

  const baseBg: Rgb = colors['--color-background'] ?? { r: 255, g: 255, b: 255, a: 1 }

  const ratioOf = (fgToken: string, bgToken: string): string => {
    const fg = colors[fgToken]
    const bg = colors[bgToken]
    if (!fg || !bg) return ''
    return measureContrast(fg, bg, baseBg).toFixed(1)
  }

  const hexOf = (token: string): string => {
    const rgb = colors[token]
    return rgb ? formatColorHex(rgb) : ''
  }

  return (
    <SectionBlock title="色彩">
      <div className="grid grid-cols-3 gap-2.5 sm:grid-cols-6">
        {CORE_ROLES.map((item) => (
          <GalleryCard className="overflow-hidden" key={item.bg}>
            <button
              aria-label={`复制 ${item.bg}`}
              className="flex w-full cursor-pointer flex-col text-left ui-focus"
              onClick={() => copyToken(item.bg)}
              title={`${item.bg} · ${hexOf(item.bg)}`}
              type="button"
            >
              <div
                className="flex h-14 w-full items-end justify-between px-3 py-2"
                style={{ backgroundColor: `var(${item.bg})`, color: `var(${item.fg})` }}
              >
                <span className="text-title font-semibold">Aa</span>
                <span className="font-mono text-caption tabular-nums opacity-85">
                  {ratioOf(item.fg, item.bg)}
                </span>
              </div>
              <div className="flex flex-col gap-0.5 px-3 py-2">
                <span className="truncate font-mono text-caption text-on-surface">{item.name}</span>
                <span className="font-mono text-caption text-on-surface-faint tabular-nums">
                  {hexOf(item.bg)}
                </span>
              </div>
            </button>
          </GalleryCard>
        ))}
      </div>

      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        {CONTAINER_ROLES.map((item) => (
          <GalleryCard className="overflow-hidden" key={item.bg}>
            <button
              aria-label={`复制 ${item.bg}`}
              className="flex h-11 w-full cursor-pointer items-center justify-between px-3.5 text-left ui-focus"
              onClick={() => copyToken(item.bg)}
              style={{ backgroundColor: `var(${item.bg})`, color: `var(${item.fg})` }}
              title={item.bg}
              type="button"
            >
              <span className="font-mono text-caption font-medium whitespace-nowrap">
                {item.name}
              </span>
              <span className="font-mono text-caption whitespace-nowrap tabular-nums opacity-85">
                {hexOf(item.bg)} · {ratioOf(item.fg, item.bg)}
              </span>
            </button>
          </GalleryCard>
        ))}
      </div>

      <GalleryCard className="overflow-hidden">
        <div className="grid grid-cols-3 divide-x divide-y divide-hairline sm:grid-cols-9 sm:divide-y-0">
          {SURFACE_LADDER.map((item) => (
            <button
              aria-label={`复制 ${item.token}`}
              className="flex h-16 cursor-pointer flex-col justify-between p-2.5 text-left ui-focus"
              key={item.token}
              onClick={() => copyToken(item.token)}
              style={{ backgroundColor: `var(${item.token})` }}
              title={item.token}
              type="button"
            >
              <span className="font-mono text-caption text-on-surface-muted">{item.label}</span>
              <span className="font-mono text-caption text-on-surface-faint tabular-nums">
                {hexOf(item.token)}
              </span>
            </button>
          ))}
        </div>
      </GalleryCard>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <GalleryCard className="flex flex-col justify-between gap-4 p-4">
          <div className="grid grid-cols-4 gap-2">
            {INK_LEVELS.map((item) => (
              <button
                aria-label={`复制 ${item.token}`}
                className="flex ui-state cursor-pointer flex-col items-center gap-1 rounded-sm py-2 ui-focus"
                key={item.token}
                onClick={() => copyToken(item.token)}
                title={`${item.token} · ${hexOf(item.token)}`}
                type="button"
              >
                <span
                  className="text-title-lg font-semibold"
                  style={{ color: `var(${item.token})` }}
                >
                  Aa
                </span>
                <span className="font-mono text-caption text-on-surface-faint tabular-nums">
                  {ratioOf(item.token, '--color-surface-container')}
                </span>
              </button>
            ))}
          </div>

          <div className="grid grid-cols-5 gap-3 border-t border-hairline pt-3">
            {LINE_LEVELS.map((item) => (
              <button
                aria-label={`复制 ${item.token}`}
                className="flex cursor-pointer flex-col items-center gap-2 py-1 ui-focus"
                key={item.token}
                onClick={() => copyToken(item.token)}
                title={`${item.token} · ${hexOf(item.token)}`}
                type="button"
              >
                <span
                  className="h-0.5 w-full rounded-full"
                  style={{ backgroundColor: `var(${item.token})` }}
                />
                <span className="font-mono text-caption text-on-surface-faint">{item.label}</span>
              </button>
            ))}
          </div>
        </GalleryCard>

        <GalleryCard className="flex flex-col justify-between gap-3 p-4">
          <div className="grid grid-cols-5 overflow-hidden rounded-sm">
            {CHART_ORD.map((item) => (
              <button
                aria-label={`复制 ${item.bg}`}
                className="flex h-9 cursor-pointer items-center justify-center font-mono text-caption tabular-nums ui-focus"
                key={item.bg}
                onClick={() => copyToken(item.bg)}
                style={{ backgroundColor: `var(${item.bg})`, color: `var(${item.fg})` }}
                title={`${item.bg} · ${hexOf(item.bg)}`}
                type="button"
              >
                {ratioOf(item.fg, item.bg)}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-5 overflow-hidden rounded-sm">
            {TONE_SLOTS.map((token) => (
              <button
                aria-label={`复制 ${token}`}
                className="flex h-8 cursor-pointer items-center justify-center font-mono text-caption tabular-nums ui-focus"
                key={token}
                onClick={() => copyToken(token)}
                style={{ backgroundColor: `var(${token})`, color: 'var(--color-on-tone)' }}
                title={`${token} · ${hexOf(token)}`}
                type="button"
              >
                {ratioOf('--color-on-tone', token)}
              </button>
            ))}
          </div>

          <div className="flex items-center justify-between gap-2 pt-1">
            {ACCENT_SLOTS.map((token) => (
              <button
                aria-label={`复制 ${token}`}
                className="size-6 cursor-pointer rounded-full border border-hairline ui-focus"
                key={token}
                onClick={() => copyToken(token)}
                style={{ backgroundColor: `var(${token})` }}
                title={`${token} · ${hexOf(token)}`}
                type="button"
              />
            ))}
          </div>
        </GalleryCard>
      </div>
    </SectionBlock>
  )
}
