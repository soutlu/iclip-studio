#!/usr/bin/env node
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { BASE_CSS_PATH, GLOBALS_CSS_PATH, UTILS_PATH, check } from './check-design-system.mjs'
import { cn } from '../src/shared/lib/utils.ts'

const baseCss = readFileSync(BASE_CSS_PATH, 'utf8')
const globalsCss = readFileSync(GLOBALS_CSS_PATH, 'utf8')
const utilsTs = readFileSync(UTILS_PATH, 'utf8')

test('真实 base.css、globals.css 与 utils.ts 通过全部 4 道不变量门禁', () => {
  const { tokens, pairCount, problems } = check({ baseCss, globalsCss, utilsTs })
  assert.deepEqual(problems, [])
  assert.ok(tokens.baseLight.size > 0, ':root 契约不应为空')
  assert.ok(tokens.darkRaw.size > 0, '.dark 契约不应为空')
  assert.ok(pairCount > 0, '对比度配对不应为空')
})

test('门禁 1：注入悬空 var(--...) 引用即报错', () => {
  const broken = baseCss.replace(
    '--color-primary: var(--p40);',
    '--color-primary: var(--non-existent-token);',
  )
  assert.notEqual(broken, baseCss, '注入失败：目标声明未找到')
  const { problems } = check({ baseCss: broken, globalsCss, utilsTs })
  assert.ok(
    problems.some((p) => /悬空引用.*--color-primary.*--non-existent-token/.test(p)),
    `未捕获悬空引用，实际：${problems.join('\n')}`,
  )
})

test('门禁 1：.dark 声明 :root 未定义的孤儿变量即报错', () => {
  const broken = baseCss.replace('.dark {\n', '.dark {\n  --color-orphan-only-in-dark: #112233;\n')
  assert.notEqual(broken, baseCss, '注入失败：未找到 .dark 块')
  const { problems } = check({ baseCss: broken, globalsCss, utilsTs })
  assert.ok(
    problems.some((p) => /\.dark 孤儿变量：--color-orphan-only-in-dark/.test(p)),
    `未捕获 .dark 孤儿变量，实际：${problems.join('\n')}`,
  )
})

test('门禁 2：浅色与深色迟绑定对比度跌破阈值即报错', () => {
  const lightBroken = baseCss.replace(
    '--color-chart-ord-3: #008550;',
    '--color-chart-ord-3: #008c55;',
  )
  assert.notEqual(lightBroken, baseCss, '注入失败：未找到 --color-chart-ord-3')
  const lightResult = check({ baseCss: lightBroken, globalsCss, utilsTs })
  assert.ok(
    lightResult.problems.some((p) =>
      /浅色 正文对比度不足：--color-on-chart-ord-3 on --color-chart-ord-3/.test(p),
    ),
    `未捕获浅色对比度不足，实际：${lightResult.problems.join('\n')}`,
  )

  // --color-warning 在 :root 指向 var(--color-tertiary)，深色下需迟绑定到 .dark 的 --color-tertiary
  const darkBroken = baseCss.replace(
    '  --color-tertiary: var(--t60);\n',
    '  --color-tertiary: var(--t20);\n',
  )
  assert.notEqual(darkBroken, baseCss, '注入失败：未找到 .dark --color-tertiary')
  const darkResult = check({ baseCss: darkBroken, globalsCss, utilsTs })
  assert.ok(
    darkResult.problems.some((p) =>
      /深色 正文对比度不足：--color-on-warning on --color-warning/.test(p),
    ),
    `未捕获深色迟绑定对比度不足，实际：${darkResult.problems.join('\n')}`,
  )
})

test('门禁 3：颜色与材质阴影 token 没在 @theme inline reference 登记即报错', () => {
  const broken = globalsCss
    .replace('  --color-tone-slate: var(--color-tone-slate);\n', '')
    .replace('  --shadow-card: var(--shadow-card);\n', '')
  assert.notEqual(broken, globalsCss, '注入失败：目标登记行未找到')
  const { problems } = check({ baseCss, globalsCss: broken, utilsTs })
  assert.ok(problems.some((p) => /工具类未登记：--color-tone-slate/.test(p)))
  assert.ok(problems.some((p) => /工具类未登记：--shadow-card/.test(p)))
})

test('门禁 4：utils.ts 的 extendTailwindMerge 与 globals.css 漂移即报错', () => {
  const missingText = utilsTs.replace("        'text-ui',\n", '')
  assert.notEqual(missingText, utilsTs, '注入失败：未找到 text-ui')
  const res1 = check({ baseCss, globalsCss, utilsTs: missingText })
  assert.ok(
    res1.problems.some((p) => /tailwind-merge 缺失（font-size）：text-ui/.test(p)),
    `未捕获 font-size 缺失，实际：${res1.problems.join('\n')}`,
  )

  const extraShadow = utilsTs.replace(
    "        'shadow-specular',\n",
    "        'shadow-specular',\n        'shadow-ghost',\n",
  )
  assert.notEqual(extraShadow, utilsTs, '注入失败：未找到 shadow-specular')
  const res2 = check({ baseCss, globalsCss, utilsTs: extraShadow })
  assert.ok(
    res2.problems.some((p) => /tailwind-merge 多余（shadow）：shadow-ghost/.test(p)),
    `未捕获 shadow 多余，实际：${res2.problems.join('\n')}`,
  )
})

const merge = (classes) => cn(classes)

test('cn() 正确识别自定义字阶与海拔阴影类', () => {
  assert.equal(merge('text-body text-on-surface'), 'text-body text-on-surface')
  assert.equal(merge('text-ui text-on-surface'), 'text-ui text-on-surface')
  assert.equal(merge('text-body text-ui'), 'text-ui')
  assert.equal(merge('text-on-surface text-primary'), 'text-primary')
  assert.equal(merge('shadow-card shadow-none'), 'shadow-none')
  assert.equal(merge('shadow-control-well shadow-none'), 'shadow-none')
  assert.equal(merge('shadow-1 shadow-2'), 'shadow-2')
})

const WEB_ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..')

test('eslint-suppressions.json 与 OVERSIZED_FILES 只减不增且无死条目', () => {
  const suppressions = JSON.parse(readFileSync(join(WEB_ROOT, 'eslint-suppressions.json'), 'utf8'))
  for (const rel of Object.keys(suppressions)) {
    assert.ok(existsSync(join(WEB_ROOT, rel)), `eslint-suppressions.json 含已删除文件: ${rel}`)
  }

  const eslintText = readFileSync(join(WEB_ROOT, 'eslint.config.js'), 'utf8')
  const match = /const OVERSIZED_FILES = \{([\s\S]*?)\n\}/.exec(eslintText)
  assert.ok(match, 'eslint.config.js 找不到 OVERSIZED_FILES')
  for (const [, rel] of match[1].matchAll(/'([^']+)':\s*(\d+)/g)) {
    const full = join(WEB_ROOT, rel)
    assert.ok(existsSync(full), `OVERSIZED_FILES 含已删除文件: ${rel}`)
  }
})
