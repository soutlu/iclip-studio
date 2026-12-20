import { callsOf, errorResult, expect, hostLog, openCard, test, textResult } from './card-host'
import {
  acceptedView,
  changesRequestedView,
  detailView,
  openDetail,
  pickVersion,
  redeliveredView,
  taskName,
  versionButton,
} from './task-detail-views'

// 需求详情卡：验收通过与提修改意见
test.use({ timezoneId: 'Asia/Shanghai' })

const CONFLICT = '这一版已不是待验收的版本，请刷新后再操作'

test('带新鲜视图出卡时直接渲染：默认看最新一版，名称取这一版的交付文件名，可验收', async ({
  page,
}) => {
  const card = await openCard(page, { card: 'task-review' })
  await expect(taskName(card)).toHaveText('20261215_DREAM PAIRS_A1001_TikTok_1101_US_V2')
  await expect(versionButton(card)).toHaveText('第 2 版 · 最新')
  await expect(card.getByRole('button', { name: '验收通过' })).toBeVisible()
  await expect(card.getByRole('button', { name: '提修改意见' })).toBeVisible()
  expect(await callsOf(page)).toEqual([])
})

test('出卡结果没带视图时按编号取详情视图', async ({ page }) => {
  const card = await openCard(page, {
    card: 'task-review',
    toolInput: { number: 1101 },
    toolResult: textResult({ number: 1101, status: 'delivered' }),
  })
  await expect(card.getByRole('button', { name: '验收通过' })).toBeVisible()
  expect(await callsOf(page)).toEqual([
    { arguments: { number: 1101 }, name: 'app_get_video_task_view' },
  ])
})

test('视图不允许处理时没有验收与提修改意见', async ({ page }) => {
  const card = await openDetail(page, detailView({ can_resolve: false }))
  await expect(taskName(card)).toBeVisible()
  await expect(card.getByRole('button', { name: '验收通过' })).toHaveCount(0)
  await expect(card.getByRole('button', { name: '提修改意见' })).toHaveCount(0)
})

test('验收通过原位确认，写明编号与版本；成功后操作区写这一版的验收时间并同步上下文', async ({
  page,
}) => {
  let accepted = false
  const card = await openCard(page, {
    card: 'task-review',
    respond: (name) => {
      if (name === 'accept_video_task') accepted = true
      return name === 'app_get_video_task_view' && accepted ? textResult(acceptedView()) : null
    },
  })
  await card.getByRole('button', { name: '验收通过' }).click()
  const confirm = card.getByRole('group', { name: '确认验收' })
  await expect(confirm).toContainText('确认验收 #1101 · V2？')
  await expect(confirm).toContainText('验收后可发布，不能再提修改意见。')
  expect(await callsOf(page)).toEqual([])
  await confirm.getByRole('button', { name: '确认验收' }).click()

  await expect(card.getByText('V2 已验收 · 12/20 18:00')).toBeVisible()
  await expect(card.getByRole('button', { name: '验收通过' })).toHaveCount(0)
  const log = await hostLog(page)
  expect(log.calls).toEqual([
    { arguments: { expected_version: 2, number: 1101 }, name: 'accept_video_task' },
    { arguments: { number: 1101 }, name: 'app_get_video_task_view' },
  ])
  expect(log.contexts).toEqual(['用户在卡片上完成了以下操作：\n#1101 第 2 版已验收'])
})

test('请求进行中只有确认按钮转圈，版本选择与跳到别的版本都不可用', async ({ page }) => {
  let release = () => {}
  const gate = new Promise<null>((resolve) => {
    release = () => resolve(null)
  })
  const card = await openCard(page, {
    card: 'task-review',
    respond: (name) => (name === 'accept_video_task' ? gate : null),
  })
  await card.getByRole('button', { name: '验收通过' }).click()
  const confirm = card.getByRole('group', { name: '确认验收' })
  await confirm.getByRole('button', { name: '确认验收' }).click()

  await expect(confirm.getByRole('button', { name: '确认验收' })).toBeDisabled()
  await expect(confirm.getByRole('button', { name: '取消' })).toBeDisabled()
  await expect(versionButton(card)).toBeDisabled()
  await expect(card.getByRole('button', { name: /^来自 V1/ })).toBeDisabled()
  release()
  await expect(versionButton(card)).toBeEnabled()
})

test('验收已成功但没取到新状态时如实说明，不再给这一版验收操作', async ({ page }) => {
  const card = await openCard(page, {
    card: 'task-review',
    respond: (name) => (name === 'app_get_video_task_view' ? errorResult('服务暂时不可用') : null),
  })
  await card.getByRole('button', { name: '验收通过' }).click()
  await card
    .getByRole('group', { name: '确认验收' })
    .getByRole('button', { name: '确认验收' })
    .click()

  await expect(card.getByText('已验收通过，暂时没有取到最新状态')).toBeVisible()
  await expect(card.getByRole('button', { name: '验收通过' })).toBeHidden()
  await expect(card.getByRole('button', { name: '提修改意见' })).toBeHidden()
  expect((await callsOf(page)).map((call) => call.name)).toEqual([
    'accept_video_task',
    'app_get_video_task_view',
  ])
})

test('提修改意见：空着提交原位提示；填写后带版本号提交，成功后显示这一版的意见并等待新版交付', async ({
  page,
}) => {
  let requested = false
  const card = await openCard(page, {
    card: 'task-review',
    respond: (name) => {
      if (name === 'request_video_task_changes') requested = true
      return name === 'app_get_video_task_view' && requested
        ? textResult(changesRequestedView('片头节奏偏慢'))
        : null
    },
  })
  await card.getByRole('button', { name: '提修改意见' }).click()
  const form = card.getByRole('region', { name: '提修改意见' })
  await expect(form.getByLabel('修改意见')).toBeFocused()
  await form.getByRole('button', { name: '提交意见' }).click()
  await expect(form).toContainText('请填写修改意见')
  expect(await callsOf(page)).toEqual([])

  await form.getByLabel('修改意见').fill('  片头节奏偏慢  ')
  await form.getByRole('button', { name: '提交意见' }).click()
  await expect(form).toBeHidden()
  const own = card.getByRole('region', { name: '对 V2 的修改意见' })
  await expect(own).toContainText('片头节奏偏慢')
  await expect(own).toContainText('12/20 18:00')
  await expect(card.getByText('等待新版交付')).toBeVisible()
  await expect(card.getByRole('button', { name: '提修改意见' })).toHaveCount(0)
  const log = await hostLog(page)
  expect(log.calls[0]).toEqual({
    arguments: { expected_version: 2, feedback: '片头节奏偏慢', number: 1101 },
    name: 'request_video_task_changes',
  })
  expect(log.contexts).toEqual([
    '用户在卡片上完成了以下操作：\n#1101 第 2 版已提修改意见：片头节奏偏慢',
  ])
})

test('验收时版本冲突：显示那句话并重新取视图，换到新版后确认步骤关闭', async ({ page }) => {
  const card = await openCard(page, {
    card: 'task-review',
    respond: (name) => {
      if (name === 'accept_video_task') return errorResult(CONFLICT)
      return name === 'app_get_video_task_view' ? textResult(redeliveredView()) : null
    },
  })
  await card.getByRole('button', { name: '验收通过' }).click()
  await card
    .getByRole('group', { name: '确认验收' })
    .getByRole('button', { name: '确认验收' })
    .click()
  await expect(card.getByRole('alert')).toHaveText(CONFLICT)
  await expect(versionButton(card)).toHaveText('第 3 版 · 最新')
  await expect(card.getByRole('group', { name: '确认验收' })).toBeHidden()
  await expect(card.getByRole('button', { name: '验收通过' })).toBeVisible()
  expect(await callsOf(page)).toEqual([
    { arguments: { expected_version: 2, number: 1101 }, name: 'accept_video_task' },
    { arguments: { number: 1101 }, name: 'app_get_video_task_view' },
  ])
  expect((await hostLog(page)).contexts).toEqual([])
})

test('提修改意见时版本冲突：意见框关闭，换到新版后意见框是空的', async ({ page }) => {
  const card = await openCard(page, {
    card: 'task-review',
    respond: (name) => {
      if (name === 'request_video_task_changes') return errorResult(CONFLICT)
      return name === 'app_get_video_task_view' ? textResult(redeliveredView()) : null
    },
  })
  // 手动选回第 2 版再操作：换版后也要跟到最新一版
  await pickVersion(card, 1)
  await pickVersion(card, 2)
  await card.getByRole('button', { name: '提修改意见' }).click()
  const form = card.getByRole('region', { name: '提修改意见' })
  await form.getByLabel('修改意见').fill('片头节奏偏慢')
  await form.getByRole('button', { name: '提交意见' }).click()

  await expect(card.getByRole('alert')).toHaveText(CONFLICT)
  await expect(versionButton(card)).toHaveText('第 3 版 · 最新')
  await expect(form).toBeHidden()
  await card.getByRole('button', { name: '提修改意见' }).click()
  await expect(form.getByLabel('修改意见')).toHaveValue('')
  expect(await callsOf(page)).toEqual([
    {
      arguments: { expected_version: 2, feedback: '片头节奏偏慢', number: 1101 },
      name: 'request_video_task_changes',
    },
    { arguments: { number: 1101 }, name: 'app_get_video_task_view' },
  ])
})

test('没提交的修改意见切到别的版本再切回来还在', async ({ page }) => {
  const card = await openCard(page, { card: 'task-review' })
  await card.getByRole('button', { name: '提修改意见' }).click()
  const form = card.getByRole('region', { name: '提修改意见' })
  await form.getByLabel('修改意见').fill('片头节奏偏慢')
  await pickVersion(card, 1)
  await expect(form).toBeHidden()
  await pickVersion(card, 2)
  await card.getByRole('button', { name: '提修改意见' }).click()
  await expect(form.getByLabel('修改意见')).toHaveValue('片头节奏偏慢')
  expect(await callsOf(page)).toEqual([])
})
