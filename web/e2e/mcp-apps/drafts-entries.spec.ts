import { callsOf, expect, horizontalOverflow, openCard, test, textResult } from './card-host'
import {
  ONE_STYLE,
  SUBMITTED,
  TWO_STYLES,
  checkbox,
  draftItem,
  draftOf,
  draftStore,
  draftsResult,
  expandedRows,
  manyDrafts,
  openDrafts,
  pager,
  samplesIn,
  specsOf,
  toggleRow,
} from './drafts-views'

// 需求草稿卡：三种入口、草稿行与原位展开

const heading = (card: Parameters<typeof draftItem>[0]) => card.getByRole('heading', { level: 1 })

test('新建两张多款草稿：标题「待提交需求」，全部展开、全部勾选，不调任何工具；名称是按规则的预览', async ({
  page,
}) => {
  const created = [draftOf(2001), draftOf(2002)]
  const card = await openDrafts(page, { drafts: created, entry: 'create' })
  await expect(heading(card)).toHaveText('待提交需求')
  await expect(expandedRows(card)).toHaveCount(2)
  await expect(checkbox(card, 2001)).toBeChecked()
  await expect(checkbox(card, 2002)).toBeChecked()
  await expect(card.getByRole('button', { name: '提交 2 条需求' })).toBeEnabled()
  // 名称按正式命名规则预览：日期段随当天变化，不比
  await expect(
    draftItem(card, 2001).getByTitle(/^\d{8}_DREAM PAIRS_A1001_TikTok_2001_US$/),
  ).toBeVisible()
  await expect(draftItem(card, 2001)).toContainText('2 款')
  await expect(draftItem(card, 2001)).toContainText('#2001 · DREAM PAIRS · EXC')
  expect(await callsOf(page)).toEqual([])
})

test('新建入口出卡结果没带视图时，按结果里的编号取这一批', async ({ page }) => {
  const card = await openDrafts(page, {
    drafts: [TWO_STYLES, ONE_STYLE],
    entry: 'create',
    respond: (name, args) =>
      name === 'app_get_video_task_drafts_view' ? draftsResult(samplesIn(args)) : null,
    stale: true,
  })
  await expect(draftItem(card, 1205)).toBeVisible()
  expect(await callsOf(page)).toEqual([
    { arguments: { numbers: [1205, 1204] }, name: 'app_get_video_task_drafts_view' },
  ])
})

test('列表入口不带新鲜视图出卡：自己取第一页，取数时不带编号；仍有翻页，下一页可用', async ({
  page,
}) => {
  const store = draftStore(manyDrafts(47))
  const card = await openDrafts(page, {
    drafts: manyDrafts(20),
    entry: 'list',
    respond: store.respond,
    stale: true,
  })
  await expect(heading(card)).toHaveText('我的草稿')
  await expect(pager(card)).toContainText('1–20')
  const next = card.getByRole('button', { name: '下一页' })
  await expect(next).toBeEnabled()
  await next.click()
  await expect(pager(card)).toContainText('21–40')
  expect((await callsOf(page)).map((call) => call.arguments)).toEqual([{}, { cursor: 'o20' }])
})

test('列表 47 张分三页：全部收起，原位展开且同一时间只展开一张；翻页来回，范围照视图的位置', async ({
  page,
}) => {
  const store = draftStore(manyDrafts(47))
  const card = await openDrafts(page, {
    drafts: manyDrafts(20),
    entry: 'list',
    next: 'o20',
    respond: store.respond,
  })
  await expect(expandedRows(card)).toHaveCount(0)
  await expect(checkbox(card, 2000)).not.toBeChecked()

  await toggleRow(card, 1999)
  await expect(expandedRows(card)).toHaveCount(1)
  await expect(specsOf(card, 1999)).toContainText('创建时间')
  await toggleRow(card, 1998)
  await expect(expandedRows(card)).toHaveCount(1)
  await expect(draftItem(card, 1998).locator('button[aria-expanded]')).toHaveAttribute(
    'aria-expanded',
    'true',
  )
  // 点勾选框只改勾选，不展开
  await checkbox(card, 1997).click()
  await expect(expandedRows(card)).toHaveCount(1)
  await toggleRow(card, 1998)
  await expect(expandedRows(card)).toHaveCount(0)

  const next = card.getByRole('button', { name: '下一页' })
  const previous = card.getByRole('button', { name: '上一页' })
  await next.click()
  await expect(pager(card)).toContainText('21–40')
  await next.click()
  await expect(pager(card)).toContainText('41–47')
  await expect(next).toBeDisabled()
  await previous.click()
  await expect(pager(card)).toContainText('21–40')
  await previous.click()
  await expect(pager(card)).toContainText('1–20')
  await expect(previous).toBeDisabled()
  expect((await callsOf(page)).map((call) => call.arguments)).toEqual([
    { cursor: 'o20' },
    { cursor: 'o40' },
    { cursor: 'o20' },
    {},
  ])
})

test('出卡调用自带游标时按列表入口：照视图给的位置写范围，上一页可用', async ({ page }) => {
  const store = draftStore(manyDrafts(47))
  const card = await openDrafts(page, {
    drafts: manyDrafts(47).slice(20, 40),
    entry: 'list',
    input: { cursor: 'o20' },
    next: 'o40',
    offset: 20,
    respond: store.respond,
  })
  await expect(heading(card)).toHaveText('我的草稿')
  await expect(pager(card)).toContainText('21–40')
  await card.getByRole('button', { name: '上一页' }).click()
  await expect(pager(card)).toContainText('1–20')
  expect((await callsOf(page)).map((call) => call.arguments)).toEqual([{}])
})

test('核对入口：「需求核对」，全部收起、全不勾选；已提交的单是正式标题与状态标签，没有勾选框，可展开但不能编辑', async ({
  page,
}) => {
  const card = await openCard(page, { card: 'drafts', entry: 'check' })
  await expect(heading(card)).toHaveText('需求核对')
  await expect(expandedRows(card)).toHaveCount(0)
  await expect(checkbox(card, 1205)).not.toBeChecked()
  await expect(card.getByRole('button', { name: '提交需求' })).toBeDisabled()

  const submitted = draftItem(card, SUBMITTED.number)
  await expect(submitted).toHaveAccessibleName('需求单 #1203')
  await expect(submitted.getByTitle('20261215_DREAM PAIRS_A1001_TikTok_1203_US')).toBeVisible()
  await expect(submitted).toContainText('待认领')
  await expect(submitted.getByRole('checkbox')).toHaveCount(0)
  await toggleRow(card, SUBMITTED.number)
  await expect(specsOf(card, SUBMITTED.number)).toBeVisible()
  await expect(submitted.getByRole('button', { name: '编辑' })).toHaveCount(0)
  await expect(submitted.getByRole('button', { name: '删除' })).toHaveCount(0)
  expect(await callsOf(page)).toEqual([])
})

test('只读账号：标题旁「只读」，没有勾选框、编辑、删除与提交', async ({ page }) => {
  const card = await openDrafts(page, {
    canWrite: false,
    drafts: [TWO_STYLES, ONE_STYLE],
    entry: 'list',
  })
  await expect(card.getByText('只读', { exact: true })).toBeVisible()
  await toggleRow(card, 1205)
  await expect(specsOf(card, 1205)).toBeVisible()
  await expect(card.getByRole('checkbox')).toHaveCount(0)
  await expect(card.getByRole('button', { name: '编辑' })).toHaveCount(0)
  await expect(card.getByRole('button', { name: '删除' })).toHaveCount(0)
  await expect(card.getByRole('button', { name: /^提交/ })).toHaveCount(0)
})

test('没有草稿时如实说明，没有提交区', async ({ page }) => {
  const card = await openCard(page, {
    card: 'drafts',
    toolInput: {},
    toolResult: textResult({ drafts: [], next_cursor: null }),
    respond: (name) => (name === 'app_get_video_task_drafts_view' ? draftsResult([]) : null),
  })
  await expect(card.getByText('暂无待提交的草稿')).toBeVisible()
  await expect(card.getByText('0 张')).toHaveCount(0)
  await expect(card.getByRole('button', { name: /^提交/ })).toHaveCount(0)
})

test('360 宽：列表入口展开一行后没有横向滚动', async ({ page }) => {
  await page.setViewportSize({ height: 900, width: 400 })
  const card = await openDrafts(page, {
    drafts: manyDrafts(20),
    entry: 'list',
    next: 'o20',
    width: 360,
  })
  await toggleRow(card, 2000)
  await expect(specsOf(card, 2000)).toBeVisible()
  expect(await horizontalOverflow(page)).toBe(0)
})
