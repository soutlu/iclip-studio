import { describe, expect, it } from 'vitest'
import type { z } from 'zod'
import drafts from '../../../../contract/mcp-views/drafts.json'
import style from '../../../../contract/mcp-views/style.json'
import taskDetail from '../../../../contract/mcp-views/task-detail.json'
import taskList from '../../../../contract/mcp-views/task-list.json'
import {
  draftsViewSchema,
  isFresh,
  styleViewSchema,
  taskDetailViewSchema,
  taskListViewSchema,
} from './views'

// 后端从真实构建函数产出的样例；两端字段漂移时这里失败
const SAMPLES: [string, unknown, z.ZodType][] = [
  ['drafts', drafts, draftsViewSchema],
  ['task-list', taskList, taskListViewSchema],
  ['task-detail', taskDetail, taskDetailViewSchema],
  ['style', style, styleViewSchema],
]

describe('卡片视图 schema', () => {
  it.each(SAMPLES)('%s 样例原样通过校验', (_name, value, schema) => {
    expect(schema.parse(value)).toEqual(value)
  })

  it('视图生成 5 分钟内算新鲜，更旧的要重新取', () => {
    const now = Date.parse('2026-12-19T08:05:00Z')
    expect(isFresh('2026-12-19T08:00:00Z', now)).toBe(true)
    expect(isFresh('2026-12-19T07:59:59Z', now)).toBe(false)
  })
})
