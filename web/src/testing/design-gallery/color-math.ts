export type Rgb = { r: number; g: number; b: number; a: number }

export function parseComputedColor(raw: string): Rgb | null {
  const nums = raw.match(/\d+(?:\.\d+)?/g)
  if (!nums || nums.length < 3) return null
  const isUnitRange = raw.trim().toLowerCase().startsWith('color(')
  const scale = isUnitRange ? 255 : 1
  return {
    r: Math.max(0, Math.min(255, Number(nums[0]) * scale)),
    g: Math.max(0, Math.min(255, Number(nums[1]) * scale)),
    b: Math.max(0, Math.min(255, Number(nums[2]) * scale)),
    a: nums.length >= 4 ? Math.max(0, Math.min(1, Number(nums[3]))) : 1,
  }
}

export function formatColorHex(rgb: Rgb): string {
  const hex = [rgb.r, rgb.g, rgb.b]
    .map((ch) => Math.round(ch).toString(16).padStart(2, '0').toUpperCase())
    .join('')
  const prefix = String.fromCharCode(35)
  if (rgb.a < 0.995) {
    return `${prefix}${hex} · ${Math.round(rgb.a * 100)}%`
  }
  return `${prefix}${hex}`
}

export function compositeOver(fg: Rgb, bg: Rgb): Rgb {
  const a = fg.a
  return {
    r: fg.r * a + bg.r * (1 - a),
    g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a),
    a: 1,
  }
}

function relativeLuminance(c: Rgb): number {
  const toLinear = (ch: number) => {
    const s = ch / 255
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * toLinear(c.r) + 0.7152 * toLinear(c.g) + 0.0722 * toLinear(c.b)
}

export function calcContrast(fg: Rgb, bg: Rgb): number {
  const l1 = relativeLuminance(fg)
  const l2 = relativeLuminance(bg)
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

export function measureContrast(fg: Rgb, bg: Rgb, baseBg: Rgb): number {
  const opaqueBg = bg.a < 1 ? compositeOver(bg, baseBg) : bg
  const opaqueFg = fg.a < 1 ? compositeOver(fg, opaqueBg) : fg
  return calcContrast(opaqueFg, opaqueBg)
}

export function sampleTokens(tokenNames: Iterable<string>): Record<string, Rgb> {
  const probe = document.createElement('span')
  probe.className = 'sr-only'
  document.body.appendChild(probe)

  const result: Record<string, Rgb> = {}
  for (const token of tokenNames) {
    probe.style.color = `var(${token})`
    const parsed = parseComputedColor(getComputedStyle(probe).color)
    if (parsed) result[token] = parsed
  }

  probe.remove()
  return result
}
