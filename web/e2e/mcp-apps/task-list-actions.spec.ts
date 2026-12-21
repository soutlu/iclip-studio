import { type Card, callsOf, errorResult, expect, hostLog, test, textResult } from './card-host'
import { acceptedView, changesRequestedView, detailView } from './task-detail-views'
import {
  DELIVERED,
  type ListRow,
  listResult,
  openList,
  pager,
  rowItem,
  rowOf,
} from './task-list-views'

// 需求查询卡：在展开的行里验收或提修改意见之后
test.use({ timezoneId: 'Asia/Shanghai' })

/** 处理过的单离开列表后，列表上方的那句结果说明。 */
const resultLine = (card: Card) => card.getByRole('status').filter({ hasText: '已验收通过' })

/** 展开一行，验收通过并确认。 */
const acceptIn = async (card: Card, number: number) => {
  const row = rowItem(card, number)
  await row.getByRole('button', { expanded: false }).click()
  await row.getByRole('button', { name: '验收通过' }).click()
  await row
    .getByRole('group', { name: '确认验收' })
    .getByRole('button', { name: '确认验收' })
    .click()
}

/**
 * 「待验收」筛选下的后端：验收过的单不再出现在列表里，详情变成已验收；`pages` 是按游标分的各页（第一页游标为 null），
 * 按翻页顺序排。位置按游标算：之前各页还剩的条数，上一页的游标是前一页的（前一页是第一页时为 null）。
 */
const deliveredBackend = (pages: Map<string | null, { rows: ListRow[]; next: string | null }>) => {
  const accepted = new Set<number>()
  const left = (rows: ListRow[]) => rows.filter((row) => !accepted.has(row.number))
  const cursors = [...pages.keys()]
  return {
    accepted,
    respond: (name: string, args: Record<string, unknown>) => {
      const number = Number(args['number'])
      if (name === 'accept_video_task') accepted.add(number)
      if (name === 'app_get_video_task_view') {
        return textResult({ ...(accepted.has(number) ? acceptedView() : detailView()), number })
      }
      if (name !== 'app_list_video_tasks_view') return null
      const cursor = (args['cursor'] ?? null) as string | null
      const found = pages.get(cursor)
      if (found === undefined) throw new Error(`没有游标 ${String(cursor)} 这一页`)
      const at = cursors.indexOf(cursor)
      const offset = cursors
        .slice(0, at)
        .reduce((sum, each) => sum + left(pages.get(each)?.rows ?? []).length, 0)
      // 后一页都被处理完时，前一页也就没有下一页了
      const later = found.next === null ? undefined : pages.get(found.next)
      const next = later !== undefined && left(later.rows).length > 0 ? found.next : null
      return listResult(left(found.rows), { next, offset, previous: cursors[at - 1] ?? null })
    },
  }
}

test('在「待验收」下验收一张单：重新读取当前筛选，它离开列表并留下一句结果说明，操作结果同步给模型', async ({
  page,
}) => {
  const other = rowOf(1201, DELIVERED)
  const backend = deliveredBackend(new Map([[null, { next: null, rows: [DELIVERED, other] }]]))
  const card = await openList(page, {
    input: { status: 'delivered' },
    respond: backend.respond,
    tasks: [DELIVERED, other],
  })
  await acceptIn(card, DELIVERED.number)

  await expect(resultLine(card)).toHaveText('#1108 已验收通过')
  await expect(rowItem(card, DELIVERED.number)).toHaveCount(0)
  await expect(rowItem(card, other.number)).toBeVisible()
  await expect(pager(card)).toHaveCount(0)
  await expect(card.getByText('1 条', { exact: true })).toHaveCount(0)
  const log = await hostLog(page)
  expect(log.calls).toEqual([
    { arguments: { number: 1108 }, name: 'app_get_video_task_view' },
    { arguments: { expected_version: 2, number: 1108 }, name: 'accept_video_task' },
    { arguments: { number: 1108 }, name: 'app_get_video_task_view' },
    { arguments: { status: 'delivered' }, name: 'app_list_video_tasks_view' },
  ])
  expect(log.contexts).toEqual(['用户在卡片上完成了以下操作：\n#1108 第 2 版已验收'])
})

test('第二页只剩这一张：处理完退回第一页', async ({ page }) => {
  const first = [rowOf(1201, DELIVERED), rowOf(1202, DELIVERED)]
  const last = rowOf(1203, DELIVERED)
  const backend = deliveredBackend(
    new Map([
      [null, { next: 'c2', rows: first }],
      ['c2', { next: null, rows: [last] }],
    ]),
  )
  const card = await openList(page, {
    input: { limit: 2, status: 'delivered' },
    next: 'c2',
    respond: backend.respond,
    tasks: first,
  })
  await card.getByRole('button', { name: '下一页' }).click()
  await expect(pager(card)).toContainText('3–3')
  await acceptIn(card, last.number)

  await expect(resultLine(card)).toHaveText('#1203 已验收通过')
  await expect(rowItem(card, 1201)).toBeVisible()
  await expect(rowItem(card, 1202)).toBeVisible()
  await expect(pager(card)).toHaveCount(0)
  await expect(card.getByText('2 条', { exact: true })).toHaveCount(0)
  expect((await callsOf(page)).slice(-2)).toEqual([
    {
      arguments: { cursor: 'c2', limit: 2, status: 'delivered' },
      name: 'app_list_video_tasks_view',
    },
    { arguments: { limit: 2, status: 'delivered' }, name: 'app_list_video_tasks_view' },
  ])
})

test('验收成功但重新读取列表失败：保留结果说明并可重新读取，不再提交第二次', async ({ page }) => {
  const backend = deliveredBackend(new Map([[null, { next: null, rows: [DELIVERED] }]]))
  let listDown = true
  const card = await openList(page, {
    input: { status: 'delivered' },
    respond: (name, args) =>
      name === 'app_list_video_tasks_view' && listDown
        ? errorResult('服务暂时不可用')
        : backend.respond(name, args),
    tasks: [DELIVERED],
  })
  await acceptIn(card, DELIVERED.number)

  const alert = card.getByRole('alert').filter({ hasText: '列表暂时没有更新' })
  await expect(alert).toContainText('#1108 已验收通过，列表暂时没有更新')
  await expect(
    rowItem(card, DELIVERED.number).getByRole('button', { name: '验收通过' }),
  ).toHaveCount(0)

  listDown = false
  await alert.getByRole('button', { name: '重新读取' }).click()
  await expect(resultLine(card)).toHaveText('#1108 已验收通过')
  await expect(rowItem(card, DELIVERED.number)).toHaveCount(0)
  await expect(card.getByText('没有符合条件的需求单')).toBeVisible()
  const names = (await callsOf(page)).map((call) => call.name)
  expect(names.filter((name) => name === 'accept_video_task')).toHaveLength(1)
  expect(names.filter((name) => name === 'app_list_video_tasks_view')).toHaveLength(2)
})

test('在「全部」下提修改意见：这一行留在列表、状态跟着更新，不另写结果说明', async ({ page }) => {
  let requested = false
  const card = await openList(page, {
    respond: (name, args) => {
      if (name === 'request_video_task_changes') requested = true
      if (!requested) return null
      if (name === 'app_get_video_task_view') {
        return textResult({ ...changesRequestedView('片头节奏偏慢'), number: args['number'] })
      }
      return name === 'app_list_video_tasks_view'
        ? listResult([
            {
              ...DELIVERED,
              stage: 'changes_requested',
              stage_label: '待修改',
              status: 'producing',
            },
          ])
        : null
    },
    tasks: [DELIVERED],
  })
  const row = rowItem(card, DELIVERED.number)
  await row.getByRole('button', { expanded: false }).click()
  await row.getByRole('button', { name: '提修改意见' }).click()
  const form = row.getByRole('region', { name: '提修改意见' })
  await form.getByLabel('修改意见').fill('片头节奏偏慢')
  await form.getByRole('button', { name: '提交意见' }).click()

  await expect(row.getByRole('button', { expanded: true })).toContainText('待修改')
  await expect(row.getByText('等待新版交付')).toBeVisible()
  await expect(card.getByText(/修改意见已提交/)).toHaveCount(0)
  expect((await callsOf(page)).map((call) => call.name)).toEqual([
    'app_get_video_task_view',
    'request_video_task_changes',
    'app_get_video_task_view',
    'app_list_video_tasks_view',
  ])
  expect((await hostLog(page)).contexts).toEqual([
    '用户在卡片上完成了以下操作：\n#1108 第 2 版已提修改意见：片头节奏偏慢',
  ])
})
