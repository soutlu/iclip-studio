import { useEffect, useState } from 'react'
import { Tag } from '@/shared/ui/tag'

type TokenSwatch = {
  token: string
  label: string
}

type TokenGroup = {
  title: string
  items: TokenSwatch[]
}

const COLOR_GROUPS: TokenGroup[] = [
  {
    title: '品牌与语义主色',
    items: [
      { token: '--color-primary', label: 'Primary' },
      { token: '--color-primary-container', label: 'Primary Container' },
      { token: '--color-secondary', label: 'Secondary' },
      { token: '--color-secondary-container', label: 'Secondary Container' },
      { token: '--color-tertiary', label: 'Tertiary' },
      { token: '--color-tertiary-container', label: 'Tertiary Container' },
      { token: '--color-error', label: 'Error' },
      { token: '--color-error-container', label: 'Error Container' },
      { token: '--color-action-neutral', label: 'Action Neutral' },
    ],
  },
  {
    title: '表面梯度与材质',
    items: [
      { token: '--color-background', label: 'Background' },
      { token: '--color-surface', label: 'Surface' },
      { token: '--color-surface-container-lowest', label: 'Container Lowest' },
      { token: '--color-surface-container-low', label: 'Container Low' },
      { token: '--color-surface-container', label: 'Container' },
      { token: '--color-surface-container-high', label: 'Container High' },
      { token: '--color-surface-container-highest', label: 'Container Highest' },
      { token: '--color-card', label: 'Card' },
      { token: '--color-control-well', label: 'Control Well' },
    ],
  },
  {
    title: '文字与边界层级',
    items: [
      { token: '--color-on-surface', label: 'On Surface' },
      { token: '--color-on-surface-variant', label: 'On Surface Variant' },
      { token: '--color-on-surface-muted', label: 'On Surface Muted' },
      { token: '--color-on-surface-faint', label: 'On Surface Faint' },
      { token: '--color-focus-ring', label: 'Focus Ring' },
      { token: '--color-outline', label: 'Outline' },
      { token: '--color-outline-variant', label: 'Outline Variant' },
      { token: '--color-hairline', label: 'Hairline' },
      { token: '--color-border-hover', label: 'Border Hover' },
    ],
  },
  {
    title: '分类色与有序图表色阶',
    items: [
      { token: '--color-tone-slate', label: 'Tone Slate' },
      { token: '--color-tone-teal', label: 'Tone Teal' },
      { token: '--color-tone-umber', label: 'Tone Umber' },
      { token: '--color-tone-copper', label: 'Tone Copper' },
      { token: '--color-tone-ochre', label: 'Tone Ochre' },
      { token: '--color-chart-ord-1', label: 'Chart Ord 1' },
      { token: '--color-chart-ord-2', label: 'Chart Ord 2' },
      { token: '--color-chart-ord-3', label: 'Chart Ord 3' },
      { token: '--color-chart-ord-4', label: 'Chart Ord 4' },
      { token: '--color-chart-ord-5', label: 'Chart Ord 5' },
    ],
  },
  {
    title: '镜头点缀色与代码着色',
    items: [
      { token: '--color-accent-1', label: 'Accent 1' },
      { token: '--color-accent-2', label: 'Accent 2' },
      { token: '--color-accent-3', label: 'Accent 3' },
      { token: '--color-accent-4', label: 'Accent 4' },
      { token: '--color-accent-5', label: 'Accent 5' },
      { token: '--color-accent-6', label: 'Accent 6' },
      { token: '--color-accent-7', label: 'Accent 7' },
      { token: '--color-accent-8', label: 'Accent 8' },
      { token: '--color-code-key', label: 'Code Key' },
      { token: '--color-code-string', label: 'Code String' },
      { token: '--color-code-literal', label: 'Code Literal' },
    ],
  },
]

const CONTRAST_PAIRS: Array<{ label: string; fg: string; bg: string; min: number }> = [
  { label: '主操作按钮', fg: '--color-on-primary', bg: '--color-primary', min: 4.5 },
  { label: '中性主动作', fg: '--color-on-action-neutral', bg: '--color-action-neutral', min: 4.5 },
  { label: '主文字 / 卡片', fg: '--color-on-surface', bg: '--color-card', min: 4.5 },
  {
    label: '弱文字 / 表面容器',
    fg: '--color-on-surface-faint',
    bg: '--color-surface-container',
    min: 4.5,
  },
  { label: '危险提示 / 危险底', fg: '--color-danger-text', bg: '--color-danger-bg', min: 4.5 },
  { label: '图表色阶 3', fg: '--color-on-chart-ord-3', bg: '--color-chart-ord-3', min: 4.5 },
  { label: '分类色板 / 白字', fg: '--color-on-tone', bg: '--color-tone-slate', min: 4.5 },
  { label: '焦点环 / 卡片', fg: '--color-focus-ring', bg: '--color-card', min: 3.0 },
]

const TYPE_SCALE: Array<{ name: string; className: string; sample: string }> = [
  { name: 'caption', className: 'text-caption', sample: '刻度与分区角标 11px / 16px' },
  { name: 'label', className: 'text-label', sample: '标签与日期 12px / 16px' },
  { name: 'body-sm', className: 'text-body-sm', sample: '紧凑正文与辅助说明 12px / 16px' },
  { name: 'ui', className: 'text-ui', sample: '高密度工作台与属性面板 13px / 18px' },
  { name: 'body', className: 'text-body', sample: '常规正文与标准控件 14px / 20px' },
  { name: 'title', className: 'text-title font-medium', sample: '卡片标题与区块小标 16px / 24px' },
  {
    name: 'title-lg',
    className: 'text-title-lg font-medium',
    sample: '弹窗标题与分区主标 22px / 28px',
  },
  { name: 'headline', className: 'text-headline font-semibold', sample: '页面主标题 28px / 36px' },
  {
    name: 'headline-lg',
    className: 'text-headline-lg font-semibold',
    sample: '品牌大标题 32px / 40px',
  },
]

const ELEVATIONS: Array<{ name: string; className: string }> = [
  { name: 'shadow-control-well', className: 'shadow-control-well bg-control-well' },
  { name: 'shadow-card', className: 'shadow-card bg-card' },
  { name: 'shadow-1', className: 'shadow-1 bg-card' },
  { name: 'shadow-2', className: 'shadow-2 bg-card' },
  { name: 'shadow-3', className: 'shadow-3 bg-card' },
  { name: 'shadow-panel', className: 'shadow-panel bg-card' },
  { name: 'shadow-float', className: 'shadow-float bg-card' },
]

type Rgb = { r: number; g: number; b: number; a: number }

function parseComputedRgb(raw: string): Rgb | null {
  const nums = raw.match(/\d+(?:\.\d+)?/g)
  if (!nums || nums.length < 3) return null
  return {
    r: Number(nums[0]),
    g: Number(nums[1]),
    b: Number(nums[2]),
    a: nums.length >= 4 ? Number(nums[3]) : 1,
  }
}

function compositeOver(fg: Rgb, bg: Rgb): Rgb {
  const a = fg.a
  return {
    r: fg.r * a + bg.r * (1 - a),
    g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a),
    a: 1,
  }
}

function luminance(c: Rgb): number {
  const toLin = (ch: number) => {
    const s = ch / 255
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * toLin(c.r) + 0.7152 * toLin(c.g) + 0.0722 * toLin(c.b)
}

function calcContrast(fg: Rgb, bg: Rgb): number {
  const l1 = luminance(fg)
  const l2 = luminance(bg)
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

function sampleColor(token: string, probe: HTMLSpanElement): { raw: string; rgb: Rgb | null } {
  probe.style.color = `var(${token})`
  const computed = getComputedStyle(probe).color
  return { raw: computed, rgb: parseComputedRgb(computed) }
}

type TokenSectionsProps = {
  themeVersion: number
}

export function TokenSections({ themeVersion }: TokenSectionsProps) {
  const [resolvedColors, setResolvedColors] = useState<Record<string, string>>({})
  const [pairRatios, setPairRatios] = useState<Record<string, number>>({})

  useEffect(() => {
    const frameId = requestAnimationFrame(() => {
      const probe = document.createElement('span')
      probe.className = 'sr-only'
      document.body.appendChild(probe)

      const nextColors: Record<string, string> = {}
      const rgbCache: Record<string, Rgb> = {}
      const allTokens = new Set<string>(['--color-background'])
      for (const group of COLOR_GROUPS) {
        for (const item of group.items) allTokens.add(item.token)
      }
      for (const pair of CONTRAST_PAIRS) {
        allTokens.add(pair.fg)
        allTokens.add(pair.bg)
      }

      for (const token of allTokens) {
        const { raw, rgb } = sampleColor(token, probe)
        nextColors[token] = raw
        if (rgb) rgbCache[token] = rgb
      }

      const baseBg = rgbCache['--color-background'] ?? { r: 255, g: 255, b: 255, a: 1 }
      const nextRatios: Record<string, number> = {}
      for (const pair of CONTRAST_PAIRS) {
        const fg = rgbCache[pair.fg]
        const bg = rgbCache[pair.bg]
        if (fg && bg) {
          const opaqueBg = bg.a < 1 ? compositeOver(bg, baseBg) : bg
          const opaqueFg = fg.a < 1 ? compositeOver(fg, opaqueBg) : fg
          nextRatios[pair.label] = calcContrast(opaqueFg, opaqueBg)
        }
      }

      probe.remove()
      setResolvedColors(nextColors)
      setPairRatios(nextRatios)
    })

    return () => cancelAnimationFrame(frameId)
  }, [themeVersion])

  return (
    <div className="flex flex-col gap-10">
      <section className="flex flex-col gap-6" id="tokens">
        <div className="flex flex-col gap-1">
          <h2 className="text-title-lg font-medium text-on-surface">颜色 Token（实时计算值）</h2>
          <p className="text-body-sm text-on-surface-muted">
            直接读取当前页面 DOM 计算样式，随浅色与深色主题实时更新。
          </p>
        </div>
        {COLOR_GROUPS.map((group) => (
          <div className="flex flex-col gap-3" key={group.title}>
            <h3 className="text-title font-medium text-on-surface">{group.title}</h3>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
              {group.items.map((item) => (
                <div
                  className="flex flex-col overflow-hidden rounded-md border border-hairline bg-card shadow-card"
                  key={item.token}
                >
                  <div
                    className="h-14 w-full border-b border-hairline"
                    style={{ backgroundColor: `var(${item.token})` }}
                  />
                  <div className="flex flex-col gap-0.5 p-2.5">
                    <span className="text-ui font-medium text-on-surface">{item.label}</span>
                    <code className="truncate font-mono text-caption text-on-surface-muted">
                      {item.token}
                    </code>
                    <span className="truncate font-mono text-caption text-on-surface-faint">
                      {resolvedColors[item.token] ?? '读取中'}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        ))}
      </section>

      <section className="flex flex-col gap-4" id="contrast">
        <h2 className="text-title-lg font-medium text-on-surface">实时 WCAG 对比度核验</h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {CONTRAST_PAIRS.map((pair) => {
            const ratio = pairRatios[pair.label]
            const passed = ratio !== undefined && ratio >= pair.min
            return (
              <div
                className="flex flex-col gap-2 rounded-md border border-hairline p-3.5"
                key={pair.label}
                style={{ backgroundColor: `var(${pair.bg})`, color: `var(${pair.fg})` }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-ui font-medium">{pair.label}</span>
                  <Tag variant={passed ? 'success' : 'error'}>
                    {ratio !== undefined ? `${ratio.toFixed(2)}:1` : '计算中'}
                  </Tag>
                </div>
                <span className="font-mono text-caption opacity-85">{pair.fg}</span>
                <span className="font-mono text-caption opacity-85">{pair.bg}</span>
              </div>
            )
          })}
        </div>
      </section>

      <section className="flex flex-col gap-4" id="typography">
        <h2 className="text-title-lg font-medium text-on-surface">字阶与海拔材质</h2>
        <div className="flex flex-col divide-y divide-hairline rounded-md border border-hairline bg-card px-4">
          {TYPE_SCALE.map((item) => (
            <div
              className="flex flex-wrap items-baseline justify-between gap-4 py-3"
              key={item.name}
            >
              <code className="font-mono text-label text-on-surface-muted">text-{item.name}</code>
              <span className={`${item.className} text-on-surface`}>{item.sample}</span>
            </div>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4 lg:grid-cols-7">
          {ELEVATIONS.map((item) => (
            <div
              className={`flex h-20 items-center justify-center rounded-md border border-hairline p-3 text-center ${item.className}`}
              key={item.name}
            >
              <code className="font-mono text-caption text-on-surface-variant">{item.name}</code>
            </div>
          ))}
        </div>
      </section>
    </div>
  )
}
