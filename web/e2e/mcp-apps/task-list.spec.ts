import {
  type Card,
  callsOf,
  errorResult,
  expect,
  hostLog,
  openCard,
  sample,
  test,
  textResult,
} from './card-host'

const LIST = sample<{ next_cursor: string; tasks: { number: number }[] }>('task-list')
const DETAIL = sample('task-detail')

const row = (card: Card, number: number) =>
  card.getByRole('listitem').filter({ hasText: `#${number} · ` })

test('带新鲜视图出卡时直接渲染，选中「全部」，不调任何工具', async ({ page }) => {
  const card = await openCard(page, { card: 'task-list' })
  const filters = card.getByRole('radiogroup', { name: '按状态筛选' })
  await expect(filters.getByRole('radio')).toHaveText(['全部', '已交付', '进行中', '已验收'])
  await expect(filters.getByRole('radio', { name: '全部' })).toBeChecked()
  await expect(card.getByRole('list', { name: '需求单列表' }).getByRole('button')).toHaveCount(
    LIST.tasks.length,
  )
  expect(await callsOf(page)).toEqual([])
})

test('四格筛选各自带对应状态重新查询', async ({ page }) => {
  const card = await openCard(page, { card: 'task-list' })
  const filters = card.getByRole('radiogroup', { name: '按状态筛选' })
  for (const label of ['已交付', '进行中', '已验收', '全部']) {
    await filters.getByRole('radio', { name: label }).click()
    await expect(filters.getByRole('radio', { name: label })).toBeChecked()
  }
  await expect(row(card, 1112)).toBeVisible()
  expect((await callsOf(page)).map((call) => call.arguments)).toEqual([
    { status: 'delivered' },
    { status: 'producing' },
    { status: 'accepted' },
    { status: 'all' },
  ])
})

test('切换筛选查询失败时，仍选中原来那一项，列表不变并显示那句话', async ({ page }) => {
  const card = await openCard(page, {
    card: 'task-list',
    respond: (name, args) =>
      name === 'app_list_video_tasks_view' && args['status'] === 'accepted'
        ? errorResult('服务暂时不可用')
        : null,
  })
  const filters = card.getByRole('radiogroup', { name: '按状态筛选' })
  await filters.getByRole('radio', { name: '已验收' }).click()

  await expect(card.getByRole('alert')).toHaveText('服务暂时不可用')
  await expect(filters.getByRole('radio', { name: '全部' })).toBeChecked()
  await expect(filters.getByRole('radio', { name: '已验收' })).not.toBeChecked()
  await expect(card.getByRole('list', { name: '需求单列表' }).getByRole('button')).toHaveCount(
    LIST.tasks.length,
  )
  await expect(card.getByRole('button', { name: '加载更多' })).toBeVisible()
  expect(await callsOf(page)).toEqual([
    { arguments: { status: 'accepted' }, name: 'app_list_video_tasks_view' },
  ])
})

test('按待认领出卡时四格都不选中；视图过期时按调用参数重新取', async ({ page }) => {
  const stale = { ...LIST, tasks: LIST.tasks.slice(0, 1) }
  const card = await openCard(page, {
    card: 'task-list',
    toolInput: { status: 'submitted' },
    toolResult: textResult({ account: '张三', next_cursor: null, tasks: [] }, { view: stale }),
  })
  await expect(row(card, 1112)).toBeVisible()
  await expect(card.getByRole('radio', { checked: true })).toHaveCount(0)
  expect(await callsOf(page)).toEqual([
    { arguments: { status: 'submitted' }, name: 'app_list_video_tasks_view' },
  ])
})

test('加载更多带游标续查，结果接在后面', async ({ page }) => {
  const card = await openCard(page, {
    card: 'task-list',
    respond: (name, args) =>
      name === 'app_list_video_tasks_view' && args['cursor'] !== undefined
        ? textResult({
            account: '张三',
            generated_at: new Date().toISOString(),
            next_cursor: null,
            tasks: [
              {
                ...LIST.tasks[0],
                number: 1001,
                title: '20261201_DREAM PAIRS_A1001_TikTok_1001_US',
              },
            ],
          })
        : null,
  })
  await card.getByRole('button', { name: '加载更多' }).click()
  await expect(row(card, 1001)).toBeVisible()
  await expect(card.getByRole('button', { name: '加载更多' })).toBeHidden()
  expect(await callsOf(page)).toEqual([
    { arguments: { cursor: LIST.next_cursor, status: 'all' }, name: 'app_list_video_tasks_view' },
  ])
})

test('点开一行才取详情；在行内验收后刷新详情与这一行的状态', async ({ page }) => {
  let accepted = false
  const card = await openCard(page, {
    card: 'task-list',
    respond: (name, args) => {
      if (name === 'accept_video_task') accepted = true
      if (name !== 'app_get_video_task_view' || !accepted) return null
      return textResult({
        ...DETAIL,
        deliveries: (DETAIL['deliveries'] as { version: number }[]).map((each) =>
          each.version === 2 ? { ...each, outcome: '已验收' } : each,
        ),
        generated_at: new Date().toISOString(),
        number: args['number'],
        stage: 'accepted',
        stage_label: '已验收',
        status: 'accepted',
      })
    },
  })
  expect(await callsOf(page)).toEqual([])
  const delivered = row(card, 1108)
  await delivered.getByRole('button', { expanded: false }).click()
  await delivered.getByRole('button', { name: '验收通过' }).click()
  await delivered
    .getByRole('group', { name: '确认验收' })
    .getByRole('button', { name: '确认验收' })
    .click()

  await expect(delivered.getByRole('button', { expanded: true })).toContainText('已验收')
  await expect(delivered.getByRole('button', { name: '验收通过' })).toBeHidden()
  const log = await hostLog(page)
  expect(log.calls).toEqual([
    { arguments: { number: 1108 }, name: 'app_get_video_task_view' },
    { arguments: { expected_version: 2, number: 1108 }, name: 'accept_video_task' },
    { arguments: { number: 1108 }, name: 'app_get_video_task_view' },
  ])
  expect(log.contexts).toEqual(['用户在卡片上完成了以下操作：\n#1108 第 2 版已验收'])
})
