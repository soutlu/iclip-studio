import {
  callsOf,
  errorResult,
  expect,
  hostLog,
  openCard,
  sample,
  test,
  textResult,
} from './card-host'

type Delivery = { version: number; outcome: string | null; delivered_at: string }
const DETAIL = sample<{ deliveries: Delivery[] }>('task-detail')
const CONFLICT = '这一版已不是待验收的版本，请刷新后再操作'

/** 制作人撤回第 2 版、重新交付第 3 版之后的详情视图。 */
const redeliveredView = () => {
  const second = DETAIL.deliveries.find((each) => each.version === 2)
  if (second === undefined) throw new Error('样例里没有第 2 版')
  return {
    ...DETAIL,
    deliveries: [
      ...DETAIL.deliveries.map((each) =>
        each.version === 2 ? { ...each, outcome: '已撤回' } : each,
      ),
      { ...second, delivered_at: '2026-12-19T09:00:00Z', outcome: '待验收', version: 3 },
    ],
    generated_at: new Date().toISOString(),
    version: 3,
  }
}

test('带新鲜视图出卡时直接渲染，默认看最新一版并可验收', async ({ page }) => {
  const card = await openCard(page, { card: 'task-review' })
  await expect(card.getByRole('heading', { level: 1 })).toHaveText(
    '20261215_DREAM PAIRS_A1001_TikTok_1101_US',
  )
  await expect(card.getByRole('radio', { name: '第 2 版' })).toBeChecked()
  await expect(card.getByRole('button', { name: '验收通过' })).toBeVisible()
  expect(await callsOf(page)).toEqual([])
})

test('出卡结果没带视图时按编号取详情视图', async ({ page }) => {
  const card = await openCard(page, {
    card: 'task-review',
    toolInput: { number: 1101 },
    toolResult: textResult({ number: 1101, status: 'delivered' }),
  })
  await expect(card.getByRole('button', { name: '验收通过' })).toBeVisible()
  expect(await callsOf(page)).toEqual([{ arguments: { number: 1101 }, name: 'app_get_task_view' }])
})

test('切到较早的一版时显示它的修改意见，不出现验收操作', async ({ page }) => {
  const card = await openCard(page, { card: 'task-review' })
  await card.getByRole('radio', { name: '第 1 版' }).click()
  await expect(card.getByText('背景换成白色，结尾加上品牌标识。')).toBeVisible()
  await expect(card.getByRole('button', { name: '验收通过' })).toBeHidden()
  await expect(card.getByRole('button', { name: '提修改意见' })).toBeHidden()
})

test('验收通过要原位确认，带正在看的版本号，成功后刷新并同步上下文', async ({ page }) => {
  const card = await openCard(page, { card: 'task-review' })
  await card.getByRole('button', { name: '验收通过' }).click()
  await expect(
    card.getByText('验收后需求单完成，这一版可以发布，之后不能再提修改意见。'),
  ).toBeVisible()
  expect(await callsOf(page)).toEqual([])
  await card
    .getByRole('group', { name: '验收通过' })
    .getByRole('button', { name: '验收通过' })
    .click()

  await expect.poll(async () => (await callsOf(page)).length).toBe(2)
  const log = await hostLog(page)
  expect(log.calls).toEqual([
    { arguments: { expected_version: 2, number: 1101 }, name: 'accept_task' },
    { arguments: { number: 1101 }, name: 'app_get_task_view' },
  ])
  expect(log.contexts).toEqual(['用户在卡片上完成了以下操作：\n#1101 第 2 版已验收'])
})

test('验收已成功但没取到新状态时如实说明，不再给这一版验收操作', async ({ page }) => {
  const card = await openCard(page, {
    card: 'task-review',
    respond: (name) => (name === 'app_get_task_view' ? errorResult('服务暂时不可用') : null),
  })
  await card.getByRole('button', { name: '验收通过' }).click()
  await card
    .getByRole('group', { name: '验收通过' })
    .getByRole('button', { name: '验收通过' })
    .click()

  await expect(card.getByText('已验收通过，暂时没有取到最新状态')).toBeVisible()
  await expect(card.getByRole('button', { name: '验收通过' })).toBeHidden()
  await expect(card.getByRole('button', { name: '提修改意见' })).toBeHidden()
  expect((await callsOf(page)).map((call) => call.name)).toEqual([
    'accept_task',
    'app_get_task_view',
  ])
})

test('提修改意见：空着提交原位提示，填写后带版本号提交', async ({ page }) => {
  const card = await openCard(page, { card: 'task-review' })
  await card.getByRole('button', { name: '提修改意见' }).click()
  const form = card.getByRole('region', { name: '提修改意见' })
  await expect(form.getByLabel('修改意见')).toBeFocused()
  await form.getByRole('button', { name: '提交意见' }).click()
  await expect(form).toContainText('请填写修改意见')
  expect(await callsOf(page)).toEqual([])

  await form.getByLabel('修改意见').fill('片头节奏偏慢')
  await form.getByRole('button', { name: '提交意见' }).click()
  await expect(form).toBeHidden()
  const log = await hostLog(page)
  expect(log.calls[0]).toEqual({
    arguments: { expected_version: 2, feedback: '片头节奏偏慢', number: 1101 },
    name: 'request_task_changes',
  })
  expect(log.contexts).toEqual([
    '用户在卡片上完成了以下操作：\n#1101 第 2 版已提修改意见：片头节奏偏慢',
  ])
})

test('验收时版本冲突：显示那句话并重新取视图，换到新版后确认步骤关闭', async ({ page }) => {
  const card = await openCard(page, {
    card: 'task-review',
    respond: (name) => {
      if (name === 'accept_task') return errorResult(CONFLICT)
      return name === 'app_get_task_view' ? textResult(redeliveredView()) : null
    },
  })
  await card.getByRole('button', { name: '验收通过' }).click()
  await card
    .getByRole('group', { name: '验收通过' })
    .getByRole('button', { name: '验收通过' })
    .click()
  await expect(card.getByRole('alert')).toHaveText(CONFLICT)
  await expect(card.getByRole('radio', { name: '第 3 版' })).toBeChecked()
  await expect(card.getByRole('group', { name: '验收通过' })).toBeHidden()
  await expect(card.getByRole('button', { name: '验收通过' })).toBeVisible()
  expect(await callsOf(page)).toEqual([
    { arguments: { expected_version: 2, number: 1101 }, name: 'accept_task' },
    { arguments: { number: 1101 }, name: 'app_get_task_view' },
  ])
  expect((await hostLog(page)).contexts).toEqual([])
})

test('提修改意见时版本冲突：意见框关闭，换到新版后意见框是空的', async ({ page }) => {
  const card = await openCard(page, {
    card: 'task-review',
    respond: (name) => {
      if (name === 'request_task_changes') return errorResult(CONFLICT)
      return name === 'app_get_task_view' ? textResult(redeliveredView()) : null
    },
  })
  // 手动选回第 2 版再操作：换版后也要跟到最新一版
  await card.getByRole('radio', { name: '第 1 版' }).click()
  await card.getByRole('radio', { name: '第 2 版' }).click()
  await card.getByRole('button', { name: '提修改意见' }).click()
  const form = card.getByRole('region', { name: '提修改意见' })
  await form.getByLabel('修改意见').fill('片头节奏偏慢')
  await form.getByRole('button', { name: '提交意见' }).click()

  await expect(card.getByRole('alert')).toHaveText(CONFLICT)
  await expect(card.getByRole('radio', { name: '第 3 版' })).toBeChecked()
  await expect(form).toBeHidden()
  await card.getByRole('button', { name: '提修改意见' }).click()
  await expect(form.getByLabel('修改意见')).toHaveValue('')
  expect(await callsOf(page)).toEqual([
    {
      arguments: { expected_version: 2, feedback: '片头节奏偏慢', number: 1101 },
      name: 'request_task_changes',
    },
    { arguments: { number: 1101 }, name: 'app_get_task_view' },
  ])
})

test('没提交的修改意见切到别的版本再切回来还在', async ({ page }) => {
  const card = await openCard(page, { card: 'task-review' })
  await card.getByRole('button', { name: '提修改意见' }).click()
  const form = card.getByRole('region', { name: '提修改意见' })
  await form.getByLabel('修改意见').fill('片头节奏偏慢')
  await card.getByRole('radio', { name: '第 1 版' }).click()
  await expect(form).toBeHidden()
  await card.getByRole('radio', { name: '第 2 版' }).click()
  await card.getByRole('button', { name: '提修改意见' }).click()
  await expect(form.getByLabel('修改意见')).toHaveValue('片头节奏偏慢')
  expect(await callsOf(page)).toEqual([])
})

test('宿主能打开链接时由宿主打开；不能时只显示可选中的地址', async ({ page }) => {
  const card = await openCard(page, { card: 'task-review' })
  await card.getByRole('button', { name: 'https://drive.example.test/share/v2' }).click()
  await expect
    .poll(async () => (await hostLog(page)).links)
    .toEqual(['https://drive.example.test/share/v2'])
})

test('宿主不能打开链接时，交付链接是纯文本', async ({ page }) => {
  const card = await openCard(page, { card: 'task-review', openLinks: false })
  await expect(card.getByText('https://drive.example.test/share/v2')).toBeVisible()
  await expect(
    card.getByRole('button', { name: 'https://drive.example.test/share/v2' }),
  ).toHaveCount(0)
})
