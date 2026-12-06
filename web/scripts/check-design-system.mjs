#!/usr/bin/env node
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..')
export const BASE_CSS_PATH = join(ROOT, 'src', 'app', 'base.css')
export const GLOBALS_CSS_PATH = join(ROOT, 'src', 'app', 'globals.css')
export const UTILS_PATH = join(ROOT, 'src', 'shared', 'lib', 'utils.ts')

const stripComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '')
export const normalize = (value) => value.replace(/\s+/g, '').toLowerCase()

const blockBody = (text, openIndex) => {
  let depth = 0
  for (let i = openIndex; i < text.length; i += 1) {
    if (text[i] === '{') depth += 1
    else if (text[i] === '}') {
      depth -= 1
      if (depth === 0) return text.slice(openIndex + 1, i)
    }
  }
  throw new Error('CSS 花括号不配对')
}

const readDeclarations = (body, into) => {
  let depth = 0
  let buffer = ''
  for (const ch of body) {
    if (ch === '{') depth += 1
    else if (ch === '}') depth -= 1
    else if (ch === ';' && depth === 0) {
      const m = /^\s*(--[\w*-]+)\s*:([\s\S]*)$/.exec(buffer)
      if (m) into.set(m[1], m[2].trim())
      buffer = ''
      continue
    }
    if (depth === 0 && ch !== '{' && ch !== '}') buffer += ch
  }
}

export function collectTokens({ baseCss, globalsCss }) {
  const baseLight = new Map()
  const darkRaw = new Map()
  const themeTokens = new Map()
  const registered = new Map()

  const scan = (css, onBlock) => {
    const text = stripComments(css)
    let cursor = 0
    while (cursor < text.length) {
      const open = text.indexOf('{', cursor)
      if (open < 0) break
      const prelude = text.slice(cursor, open).split(';').pop().trim().replace(/\s+/g, ' ')
      const body = blockBody(text, open)
      cursor = open + body.length + 2
      onBlock(prelude, body)
    }
  }

  scan(baseCss, (prelude, body) => {
    if (prelude === ':root') readDeclarations(body, baseLight)
    else if (prelude === '.dark') readDeclarations(body, darkRaw)
  })

  scan(globalsCss, (prelude, body) => {
    if (prelude.startsWith('@theme') && prelude.includes('reference')) {
      readDeclarations(body, registered)
    } else if (prelude.startsWith('@theme')) {
      readDeclarations(body, themeTokens)
    }
  })

  for (const [name, value] of themeTokens) {
    if (normalize(value) === 'initial') themeTokens.delete(name)
  }

  const lightRaw = new Map([...themeTokens, ...baseLight])
  return { baseLight, darkRaw, themeTokens, registered, lightRaw }
}

const findMatchingParen = (text, openIdx) => {
  let depth = 0
  for (let i = openIdx; i < text.length; i += 1) {
    if (text[i] === '(') depth += 1
    else if (text[i] === ')') {
      depth -= 1
      if (depth === 0) return i
    }
  }
  return -1
}

const splitTopLevel = (text, delimiter = ',') => {
  const parts = []
  let depth = 0
  let start = 0
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (ch === '(') depth += 1
    else if (ch === ')') depth -= 1
    else if (ch === delimiter && depth === 0) {
      parts.push(text.slice(start, i).trim())
      start = i + 1
    }
  }
  parts.push(text.slice(start).trim())
  return parts
}

const extractVarNames = (expr) => {
  const names = []
  const re = /var\(/g
  let match
  while ((match = re.exec(expr)) !== null) {
    const openIdx = match.index + 3
    const closeIdx = findMatchingParen(expr, openIdx)
    if (closeIdx < 0) continue
    const inner = expr.slice(openIdx + 1, closeIdx)
    const [varPart] = splitTopLevel(inner, ',')
    const trimmed = varPart.trim()
    if (trimmed.startsWith('--')) names.push(trimmed)
  }
  return names
}

const expandVars = (expr, env, stack = new Set()) => {
  let out = ''
  let i = 0
  while (i < expr.length) {
    if (expr.startsWith('var(', i)) {
      const openIdx = i + 3
      const closeIdx = findMatchingParen(expr, openIdx)
      if (closeIdx < 0) throw new Error(`括号不配对：${expr}`)
      const inner = expr.slice(openIdx + 1, closeIdx)
      const commaParts = splitTopLevel(inner, ',')
      const name = commaParts[0].trim()
      const fallback = commaParts.slice(1).join(',').trim()
      if (stack.has(name)) {
        throw new Error(`循环引用：${[...stack, name].join(' -> ')}`)
      }
      if (env.has(name)) {
        const nextStack = new Set(stack)
        nextStack.add(name)
        out += expandVars(env.get(name), env, nextStack)
      } else if (fallback) {
        out += expandVars(fallback, env, stack)
      } else {
        throw new Error(`未定义变量：${name}`)
      }
      i = closeIdx + 1
    } else {
      out += expr[i]
      i += 1
    }
  }
  return out
}

const evalNumericExpr = (raw) => {
  const cleaned = raw.trim()
  let expr = cleaned
  let isPercent = false
  if (expr.startsWith('calc(') && findMatchingParen(expr, 4) === expr.length - 1) {
    expr = expr.slice(5, -1).trim()
  }
  if (expr.includes('%')) {
    isPercent = true
    expr = expr.replace(/%/g, '')
  }
  const tokens = expr.match(/\d*\.?\d+|[()+\-*/]/g)
  if (!tokens || tokens.join('') !== expr.replace(/\s+/g, '')) {
    throw new Error(`无法解析数值表达式：${raw}`)
  }
  let pos = 0
  const parseExpr = () => {
    let val = parseTerm()
    while (tokens[pos] === '+' || tokens[pos] === '-') {
      const op = tokens[pos++]
      const rhs = parseTerm()
      val = op === '+' ? val + rhs : val - rhs
    }
    return val
  }
  const parseTerm = () => {
    let val = parseFactor()
    while (tokens[pos] === '*' || tokens[pos] === '/') {
      const op = tokens[pos++]
      const rhs = parseFactor()
      val = op === '*' ? val * rhs : val / rhs
    }
    return val
  }
  const parseFactor = () => {
    if (tokens[pos] === '(') {
      pos += 1
      const val = parseExpr()
      if (tokens[pos++] !== ')') throw new Error(`calc 括号不配对：${raw}`)
      return val
    }
    if (tokens[pos] === '-') {
      pos += 1
      return -parseFactor()
    }
    const num = Number(tokens[pos++])
    if (Number.isNaN(num)) throw new Error(`calc 非法数字：${raw}`)
    return num
  }
  const value = parseExpr()
  return { value, isPercent }
}

const parseHex = (hex) => {
  const h = hex.slice(1)
  if (h.length === 3 || h.length === 4) {
    const r = parseInt(h[0] + h[0], 16)
    const g = parseInt(h[1] + h[1], 16)
    const b = parseInt(h[2] + h[2], 16)
    const a = h.length === 4 ? parseInt(h[3] + h[3], 16) / 255 : 1
    return { r, g, b, a }
  }
  if (h.length === 6 || h.length === 8) {
    const r = parseInt(h.slice(0, 2), 16)
    const g = parseInt(h.slice(2, 4), 16)
    const b = parseInt(h.slice(4, 6), 16)
    const a = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1
    return { r, g, b, a }
  }
  throw new Error(`非法 hex 颜色：${hex}`)
}

const parseRgbFunc = (str) => {
  const open = str.indexOf('(')
  const close = findMatchingParen(str, open)
  const inner = str.slice(open + 1, close).trim()
  let rgbPart = inner
  let alphaPart = null
  if (inner.includes('/')) {
    const [left, right] = inner.split('/')
    rgbPart = left.trim()
    alphaPart = right.trim()
  }
  const channels = rgbPart.includes(',')
    ? rgbPart.split(',').map((s) => s.trim())
    : rgbPart.split(/\s+/).map((s) => s.trim())
  if (channels.length === 4 && alphaPart === null) {
    alphaPart = channels.pop()
  }
  if (channels.length !== 3) throw new Error(`非法 rgb 颜色：${str}`)
  const [r, g, b] = channels.map((c) => {
    const { value, isPercent } = evalNumericExpr(c)
    return isPercent ? (value / 100) * 255 : value
  })
  let a = 1
  if (alphaPart !== null) {
    const { value, isPercent } = evalNumericExpr(alphaPart)
    a = isPercent ? value / 100 : value
  }
  return { r, g, b, a: Math.max(0, Math.min(1, a)) }
}

const splitMixPart = (part) => {
  const tokens = []
  let depth = 0
  let start = 0
  for (let i = 0; i < part.length; i += 1) {
    const ch = part[i]
    if (ch === '(') depth += 1
    else if (ch === ')') depth -= 1
    else if (/\s/.test(ch) && depth === 0) {
      if (i > start) tokens.push(part.slice(start, i))
      start = i + 1
    }
  }
  if (start < part.length) tokens.push(part.slice(start))
  if (tokens.length === 1) return { colorStr: tokens[0], pct: null }
  const isPctToken = (t) => t.endsWith('%') || t.startsWith('calc(')
  if (isPctToken(tokens[tokens.length - 1])) {
    const pct = evalNumericExpr(tokens[tokens.length - 1]).value
    return { colorStr: tokens.slice(0, -1).join(' '), pct }
  }
  if (isPctToken(tokens[0])) {
    const pct = evalNumericExpr(tokens[0]).value
    return { colorStr: tokens.slice(1).join(' '), pct }
  }
  return { colorStr: part, pct: null }
}

const parseColorLiteral = (raw) => {
  const str = raw.trim()
  const lower = str.toLowerCase()
  if (lower === 'transparent') return { r: 0, g: 0, b: 0, a: 0 }
  if (str.startsWith('#')) return parseHex(str)
  if (lower.startsWith('rgb(') || lower.startsWith('rgba(')) return parseRgbFunc(str)
  if (lower.startsWith('color-mix(')) {
    const close = findMatchingParen(str, str.indexOf('('))
    const inner = str.slice(str.indexOf('(') + 1, close)
    const args = splitTopLevel(inner, ',')
    if (args.length !== 3) throw new Error(`color-mix 参数数量异常：${str}`)
    const space = args[0].trim().toLowerCase().replace(/\s+/g, ' ')
    if (space !== 'in srgb') throw new Error(`仅支持 color-mix(in srgb, ...)：${str}`)
    const left = splitMixPart(args[1])
    const right = splitMixPart(args[2])
    let p1 = left.pct
    let p2 = right.pct
    if (p1 === null && p2 === null) {
      p1 = 50
      p2 = 50
    } else if (p1 === null) {
      p1 = 100 - p2
    } else if (p2 === null) {
      p2 = 100 - p1
    }
    const sum = p1 + p2
    if (sum <= 0) return { r: 0, g: 0, b: 0, a: 0 }
    const alphaMultiplier = sum < 100 ? sum / 100 : 1
    const w1 = p1 / sum
    const w2 = p2 / sum
    const c1 = parseColorLiteral(left.colorStr)
    const c2 = parseColorLiteral(right.colorStr)
    const premulA = c1.a * w1 + c2.a * w2
    if (premulA <= 0) return { r: 0, g: 0, b: 0, a: 0 }
    const r = (c1.r * c1.a * w1 + c2.r * c2.a * w2) / premulA
    const g = (c1.g * c1.a * w1 + c2.g * c2.a * w2) / premulA
    const b = (c1.b * c1.a * w1 + c2.b * c2.a * w2) / premulA
    return { r, g, b, a: Math.max(0, Math.min(1, premulA * alphaMultiplier)) }
  }
  throw new Error(`无法解析颜色值：${raw}`)
}

export function resolveColor(expr, env) {
  const expanded = expandVars(expr, env)
  return parseColorLiteral(expanded)
}

const compositeOver = (fg, bg) => {
  const a = fg.a
  return {
    r: fg.r * a + bg.r * (1 - a),
    g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a),
    a: 1,
  }
}

const relativeLuminance = ({ r, g, b }) => {
  const toLinear = (ch) => {
    const s = Math.max(0, Math.min(255, ch)) / 255
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b)
}

export function contrastRatio(fg, bg) {
  const l1 = relativeLuminance(fg)
  const l2 = relativeLuminance(bg)
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

const TEXT_CONTRAST_PAIRS = [
  ['--color-on-primary', '--color-primary'],
  ['--color-on-primary-container', '--color-primary-container'],
  ['--color-on-secondary', '--color-secondary'],
  ['--color-on-secondary-container', '--color-secondary-container'],
  ['--color-on-tertiary', '--color-tertiary'],
  ['--color-on-tertiary-container', '--color-tertiary-container'],
  ['--color-on-error', '--color-error'],
  ['--color-on-error-container', '--color-error-container'],
  ['--color-on-warning', '--color-warning'],
  ['--color-on-warning-container', '--color-warning-container'],
  ['--color-on-action-neutral', '--color-action-neutral'],
  ['--color-on-surface', '--color-background'],
  ['--color-on-surface', '--color-surface'],
  ['--color-on-surface', '--color-card'],
  ['--color-on-surface-variant', '--color-surface'],
  ['--color-on-surface-variant', '--color-surface-container'],
  ['--color-on-surface-muted', '--color-surface'],
  ['--color-on-surface-muted', '--color-surface-container-low'],
  ['--color-on-surface-faint', '--color-surface'],
  ['--color-on-surface-faint', '--color-surface-container-low'],
  ['--color-on-surface-faint', '--color-surface-container'],
  ['--color-inverse-on-surface', '--color-inverse-surface'],
  ['--color-danger-text', '--color-danger-bg'],
  ['--color-on-tone', '--color-tone-slate'],
  ['--color-on-tone', '--color-tone-teal'],
  ['--color-on-tone', '--color-tone-umber'],
  ['--color-on-tone', '--color-tone-copper'],
  ['--color-on-tone', '--color-tone-ochre'],
  ['--color-on-chart-ord-1', '--color-chart-ord-1'],
  ['--color-on-chart-ord-2', '--color-chart-ord-2'],
  ['--color-on-chart-ord-3', '--color-chart-ord-3'],
  ['--color-on-chart-ord-4', '--color-chart-ord-4'],
  ['--color-on-chart-ord-5', '--color-chart-ord-5'],
]

const UI_CONTRAST_PAIRS = [
  ['--color-focus-ring', '--color-surface'],
  ['--color-focus-ring', '--color-card'],
  ['--color-border-hover', '--color-card'],
  ['--color-tone-slate', '--color-card'],
  ['--color-tone-teal', '--color-card'],
  ['--color-tone-umber', '--color-card'],
  ['--color-tone-copper', '--color-card'],
  ['--color-tone-ochre', '--color-card'],
  ['--color-tone-slate', '--color-control-well'],
  ['--color-tone-teal', '--color-control-well'],
  ['--color-tone-umber', '--color-control-well'],
  ['--color-tone-copper', '--color-control-well'],
  ['--color-tone-ochre', '--color-control-well'],
]

const NEEDS_UTILITY =
  /^--(?:color-[\w-]+|shadow-(?:[123]|card|control-well|panel|panel-card|pill|float|specular)|radius-(?:panel|control))$/
const ALLOWED_FONT_UTILITY = /^--font-(?:home-display|mono)$/

const extractStringArray = (source, keyPattern) => {
  const re = new RegExp(`${keyPattern}\\s*:\\s*\\[([\\s\\S]*?)\\]`)
  const m = re.exec(source)
  if (!m) return null
  return [...m[1].matchAll(/['"]([^'"]+)['"]/g)].map((hit) => hit[1])
}

const diffSets = (label, expectedSet, actualList, problems) => {
  if (!actualList) {
    problems.push(`utils.ts 缺少 tailwind-merge 配置组：${label}`)
    return
  }
  const actualSet = new Set(actualList)
  for (const item of expectedSet) {
    if (!actualSet.has(item)) {
      problems.push(
        `tailwind-merge 缺失（${label}）：${item}（globals.css 已定义，utils.ts 未登记）`,
      )
    }
  }
  for (const item of actualSet) {
    if (!expectedSet.has(item)) {
      problems.push(
        `tailwind-merge 多余（${label}）：${item}（utils.ts 已登记，globals.css 无对应 token）`,
      )
    }
  }
}

export function check({ baseCss, globalsCss, utilsTs }) {
  const tokens = collectTokens({ baseCss, globalsCss })
  const { baseLight, darkRaw, themeTokens, registered, lightRaw } = tokens
  const problems = []

  // 门禁 1：引用闭合与 .dark 对称性
  const checkRefs = (blockLabel, map) => {
    for (const [name, value] of map) {
      for (const target of extractVarNames(value)) {
        if (!lightRaw.has(target)) {
          problems.push(`悬空引用：${blockLabel} 的 ${name} 引用了未定义的 ${target}`)
        }
      }
    }
  }
  checkRefs(':root', baseLight)
  checkRefs('@theme', themeTokens)
  checkRefs('.dark', darkRaw)
  checkRefs('@theme inline reference', registered)

  for (const name of darkRaw.keys()) {
    if (!baseLight.has(name)) {
      problems.push(`.dark 孤儿变量：${name}（:root 未声明）`)
    }
  }

  const lightEnv = lightRaw
  const darkEnv = new Map([...lightRaw, ...darkRaw])
  for (const [themeLabel, env] of [
    [':root', lightEnv],
    ['.dark', darkEnv],
  ]) {
    for (const [name, value] of env) {
      try {
        expandVars(value, env, new Set([name]))
      } catch (err) {
        if (err.message.startsWith('循环引用')) {
          problems.push(`${themeLabel} ${err.message}`)
        }
      }
    }
  }

  // 门禁 2：迟绑定 sRGB + color-mix + calc WCAG 对比度求解
  const checkThemeContrast = (themeName, env) => {
    let baseBg
    try {
      baseBg = resolveColor('var(--color-background)', env)
    } catch (err) {
      problems.push(`${themeName} 基准背景 --color-background 解析失败：${err.message}`)
      return
    }
    const verifyPairs = (pairs, minRatio, kindLabel) => {
      for (const [fgToken, bgToken] of pairs) {
        try {
          const fgRaw = resolveColor(`var(${fgToken})`, env)
          const bgRaw = resolveColor(`var(${bgToken})`, env)
          const bgOpaque = bgRaw.a < 1 ? compositeOver(bgRaw, baseBg) : bgRaw
          const fgOpaque = fgRaw.a < 1 ? compositeOver(fgRaw, bgOpaque) : fgRaw
          const ratio = contrastRatio(fgOpaque, bgOpaque)
          if (ratio < minRatio) {
            problems.push(
              `${themeName} ${kindLabel}对比度不足：${fgToken} on ${bgToken} = ${ratio.toFixed(2)}:1（要求 >= ${minRatio.toFixed(1)}:1）`,
            )
          }
        } catch (err) {
          problems.push(`${themeName} 颜色解析失败（${fgToken} / ${bgToken}）：${err.message}`)
        }
      }
    }
    verifyPairs(TEXT_CONTRAST_PAIRS, 4.5, '正文')
    verifyPairs(UI_CONTRAST_PAIRS, 3.0, 'UI ')
  }

  if (problems.length === 0) {
    checkThemeContrast('浅色', lightEnv)
    checkThemeContrast('深色', darkEnv)
  }

  // 门禁 3：@theme inline reference 完整性与防死项
  for (const name of baseLight.keys()) {
    if (NEEDS_UTILITY.test(name)) {
      if (!registered.has(name)) {
        problems.push(`工具类未登记：${name}（globals.css 的 @theme inline reference 缺这一行）`)
      } else if (normalize(registered.get(name)) !== normalize(`var(${name})`)) {
        problems.push(`工具类映射异常：${name} 应指向 var(${name})，实际为 ${registered.get(name)}`)
      }
    }
  }
  for (const [name, value] of registered) {
    if (!lightRaw.has(name)) {
      problems.push(`工具类无效或多余登记：${name}（:root 与 @theme 未声明）`)
    } else if (!NEEDS_UTILITY.test(name) && !ALLOWED_FONT_UTILITY.test(name)) {
      problems.push(`工具类无效或多余登记：${name}（不在允许登记的工具类集合内）`)
    } else if (normalize(value) !== normalize(`var(${name})`)) {
      problems.push(`工具类映射异常：${name} 应指向 var(${name})，实际为 ${value}`)
    }
  }

  // 门禁 4：globals.css 与 utils.ts extendTailwindMerge 100% 集合对齐
  const expectedFontSizes = new Set()
  for (const name of themeTokens.keys()) {
    if (name.startsWith('--text-') && !name.endsWith('--line-height') && name !== '--text-*') {
      expectedFontSizes.add(`text-${name.slice('--text-'.length)}`)
    }
  }
  const expectedShadows = new Set()
  const expectedRadii = new Set()
  for (const name of registered.keys()) {
    if (name.startsWith('--shadow-'))
      expectedShadows.add(`shadow-${name.slice('--shadow-'.length)}`)
    if (name.startsWith('--radius-')) expectedRadii.add(name.slice('--radius-'.length))
  }

  diffSets(
    'font-size',
    expectedFontSizes,
    extractStringArray(utilsTs, '[\'"]font-size[\'"]'),
    problems,
  )
  diffSets(
    'shadow',
    expectedShadows,
    extractStringArray(utilsTs, '(?:[\'"]shadow[\'"]|\\bshadow\\b)'),
    problems,
  )
  diffSets('theme.radius', expectedRadii, extractStringArray(utilsTs, '\\bradius\\b'), problems)

  return {
    tokens,
    pairCount: (TEXT_CONTRAST_PAIRS.length + UI_CONTRAST_PAIRS.length) * 2,
    problems,
  }
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]
if (isMain) {
  const { tokens, pairCount, problems } = check({
    baseCss: readFileSync(BASE_CSS_PATH, 'utf8'),
    globalsCss: readFileSync(GLOBALS_CSS_PATH, 'utf8'),
    utilsTs: readFileSync(UTILS_PATH, 'utf8'),
  })
  if (problems.length) {
    console.error('设计系统不变量校验失败（事实源：src/app/base.css + src/app/globals.css）：')
    for (const line of problems) console.error(`  ✗ ${line}`)
    process.exit(1)
  }
  console.log(
    `✓ 设计系统不变量校验通过：:root ${tokens.baseLight.size} 个 · .dark ${tokens.darkRaw.size} 个 · 工具类 ${tokens.registered.size} 个 · 对比度配对 ${pairCount} 组`,
  )
}
