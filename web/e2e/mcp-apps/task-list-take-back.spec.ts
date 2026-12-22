import type { Page } from '@playwright/test'
import { callsOf, expect, hostLog, refusedResult, test, textResult } from './card-host'
import {
  CLAIMED,
  type ListRow,
  PRODUCING,
  SUBMITTED,
  actionBar,
  checkbox,
  filterOf,
  listResult,
  openList,
  rowButton,
  rowItem,
  rowOf,
  undeliveredView,
} from './task-list-views'

// 需求查询卡：批量撤回与删除，和展开里的单张撤回

const OTHER = rowOf(1201)
const ROWS = [OTHER, SUBMITTED, CLAIMED, PRODUCING]

/** 像后端一样应答：撤回、删除的单离开列表；`started` 里的单其实已经开始制作，带着它的整批被拒。 */
const backendOf = (rows: ListRow[], started: ReadonlySet<number> = new Set()) => {
  let left = rows
  const nowLocked = (row: ListRow): ListRow =>
    started.has(row.number)
      ? {
          ...row,
          stage: 'producing',
          stage_label: '制作中',
          status: 'producing',
          take_back: 'locked',
        }
      : row
  return (name: string, args: Record<string, unknown>) => {
    if (name === 'app_list_video_tasks_view') {
      return listResult(
        left.map(nowLocked).filter((row) => ['all', row.status].includes(String(args['status']))),
      )
    }
    if (name === 'app_get_video_task_view') {
      const row = left.find((each) => each.number === args['number'])
      return row === undefined ? null : textResult({ ...undeliveredView(row) })
    }
    if (name !== 'withdraw_video_tasks' && name !== 'delete_video_tasks') return null
    const numbers = args['numbers'] as number[]
    const refused = numbers.filter((number) => started.has(number))
    if (refused.length > 0) {
      const message = '已关联对话，不能撤回或删除'
      return refusedResult(
        message,
        refused.map((number) => ({ code: 'task_started', message, number })),
      )
    }
    left = left.filter((row) => !numbers.includes(row.number))
    return null
  }
}

const open = (page: Page, started?: ReadonlySet<number>) =>
  openList(page, { respond: backendOf(ROWS, started), tasks: ROWS })

test('批量撤回：确认里写出认领的人，成功后离开列表、底部写结果，操作同步给模型', async ({
  page,
}) => {
  const card = await open(page)
  const bar = actionBar(card)
  await expect(bar).toHaveCount(0)
  await checkbox(card, SUBMITTED.number).click()
  await checkbox(card, CLAIMED.number).click()
  await expect(bar).toContainText('已选 2 条')
  await expect(bar).toContainText('李四已认领')

  await bar.getByRole('button', { name: '撤回' }).click()
  await expect(bar).toContainText('撤回 2 条到草稿箱？')
  await expect(bar).toContainText('李四已认领，编号不变，改完可重新提交')
  expect(await callsOf(page)).toEqual([])
  await bar.getByRole('button', { name: '撤回' }).click()

  await expect(card.getByRole('status')).toHaveText('已撤回 2 条到草稿箱')
  await expect(rowItem(card, SUBMITTED.number)).toHaveCount(0)
  await expect(rowItem(card, CLAIMED.number)).toHaveCount(0)
  await expect(rowItem(card, OTHER.number)).toBeVisible()
  await expect(card.getByText('2 条', { exact: true })).toBeVisible()
  const log = await hostLog(page)
  expect(log.calls).toEqual([
    { arguments: { numbers: [1112, 1105] }, name: 'withdraw_video_tasks' },
    { arguments: { status: 'all' }, name: 'app_list_video_tasks_view' },
  ])
  expect(log.contexts.at(-1)).toBe(
    '用户在卡片上完成了以下操作：\n#1112 已撤回到草稿箱\n#1105 已撤回到草稿箱',
  )
  // 结果只留几秒
  await expect(card.getByRole('status')).toHaveCount(0, { timeout: 8000 })
})

test('全选只选能撤回、删除的；批量删除成功；「✕」清空选择', async ({ page }) => {
  const card = await open(page)
  const bar = actionBar(card)
  await checkbox(card, OTHER.number).click()
  await bar.getByRole('button', { name: '全选' }).click()
  await expect(bar).toContainText('已选 3 条')
  await expect(bar.getByRole('button', { name: '全选' })).toHaveCount(0)
  await bar.getByRole('button', { name: '清空选择' }).click()
  await expect(bar).toHaveCount(0)
  await expect(card.getByRole('checkbox', { checked: true })).toHaveCount(0)

  await checkbox(card, OTHER.number).click()
  await bar.getByRole('button', { name: '全选' }).click()
  await bar.getByRole('button', { name: '删除' }).click()
  await expect(bar).toContainText('删除 3 条需求？')
  await expect(bar).toContainText('删除后无法恢复')
  await bar.getByRole('button', { name: '删除' }).click()
  await expect(card.getByRole('status')).toHaveText('已删除 3 条')
  await expect(rowItem(card, PRODUCING.number)).toBeVisible()
  await expect(card.getByRole('checkbox')).toHaveCount(0)
  expect((await callsOf(page))[0]).toEqual({
    arguments: { numbers: [1201, 1112, 1105] },
    name: 'delete_video_tasks',
  })
})

test('选中之后其中一条刚开始制作：整批不动，写出是哪一条，可接着撤回其余的', async ({ page }) => {
  const card = await open(page, new Set([CLAIMED.number]))
  const bar = actionBar(card)
  await checkbox(card, SUBMITTED.number).click()
  await checkbox(card, CLAIMED.number).click()
  await bar.getByRole('button', { name: '撤回' }).click()
  await bar.getByRole('button', { name: '撤回' }).click()

  await expect(bar).toContainText('A1001 刚开始制作')
  await expect(bar).toContainText('已关联对话，不能再撤回')
  await expect(rowItem(card, SUBMITTED.number)).toBeVisible()
  await expect(rowItem(card, CLAIMED.number)).toContainText('制作中')
  await expect(checkbox(card, CLAIMED.number)).toHaveCount(0)

  await bar.getByRole('button', { name: '撤回其余 1 条' }).click()
  await expect(card.getByRole('status')).toHaveText('已撤回 1 条到草稿箱')
  await expect(rowItem(card, SUBMITTED.number)).toHaveCount(0)
  await expect(rowItem(card, CLAIMED.number)).toBeVisible()
  const withdrawals = (await callsOf(page)).filter((call) => call.name === 'withdraw_video_tasks')
  expect(withdrawals.map((call) => call.arguments)).toEqual([
    { numbers: [1112, 1105] },
    { numbers: [1112] },
  ])
})

test('撤回调用本身出错：不重发，按最新状态显示并说明', async ({ page }) => {
  const backend = backendOf(ROWS)
  const card = await openList(page, {
    respond: (name, args) => {
      const result = backend(name, args)
      // 实际已经撤回，但回复没有送到
      if (name === 'withdraw_video_tasks') throw new Error('宿主断开')
      return result
    },
    tasks: ROWS,
  })
  await checkbox(card, SUBMITTED.number).click()
  await actionBar(card).getByRole('button', { name: '撤回' }).click()
  await actionBar(card).getByRole('button', { name: '撤回' }).click()
  await expect(card.getByRole('alert')).toHaveText('没有收到处理结果，已按最新状态显示')
  await expect(rowItem(card, SUBMITTED.number)).toHaveCount(0)
  await expect(actionBar(card)).toHaveCount(0)
  expect((await callsOf(page)).map((call) => call.name)).toEqual([
    'withdraw_video_tasks',
    'app_list_video_tasks_view',
  ])
})

test('切换筛选清空选择', async ({ page }) => {
  const card = await open(page)
  await checkbox(card, SUBMITTED.number).click()
  await expect(actionBar(card)).toContainText('已选 1 条')
  await filterOf(card, '待认领').click()
  await expect(filterOf(card, '待认领')).toBeChecked()
  await expect(checkbox(card, SUBMITTED.number)).not.toBeChecked()
  await expect(actionBar(card)).toHaveCount(0)
})

test('展开里撤回一张：在底部栏里确认，成功后离开列表；已开始制作的没有这两个动作', async ({
  page,
}) => {
  const card = await open(page)
  await rowButton(card, PRODUCING.number).click()
  const locked = rowItem(card, PRODUCING.number)
  await expect(locked.getByRole('region', { name: '需求内容' })).toBeVisible()
  await expect(locked.getByRole('button', { name: '撤回' })).toHaveCount(0)
  await expect(locked.getByRole('button', { name: '删除' })).toHaveCount(0)

  await rowButton(card, CLAIMED.number).click()
  const row = rowItem(card, CLAIMED.number)
  await row.getByRole('button', { name: '撤回' }).click()
  const confirm = row.getByRole('alertdialog', { name: '撤回到草稿箱？' })
  await expect(confirm).toContainText('李四已认领，编号不变，改完可重新提交')
  await confirm.getByRole('button', { name: '撤回' }).click()
  await expect(card.getByRole('status')).toHaveText('已撤回 1 条到草稿箱')
  await expect(row).toHaveCount(0)
  expect((await callsOf(page)).filter((call) => call.name === 'withdraw_video_tasks')).toEqual([
    { arguments: { numbers: [1105] }, name: 'withdraw_video_tasks' },
  ])
})
