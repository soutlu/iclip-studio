import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toast, Toaster } from '@/shared/ui/toast'
import { TabsRoot } from '@/shared/ui/tabs'
import { mockTagId } from '@/testing/mocks/library-tags'
import { addMockReference, resetMockReferences } from '@/testing/mocks/references'
import { server } from '@/testing/mocks/server'
import { renderWithProviders } from '@/testing/render'
import { stubScrollViewport } from '@/testing/scroll-viewport'
import { DEFAULT_REFERENCE_SCOPE } from '../references.api'
import { ReferencesRoute } from './references-route'

function Harness({ initialReference }: { initialReference: string }) {
  const [scope, setScope] = useState(DEFAULT_REFERENCE_SCOPE)
  const [id, setId] = useState<string | null>(initialReference)
  return (
    <>
      <TabsRoot value="references">
        <ReferencesRoute
          myUserName="tester"
          onReferenceChange={setId}
          onScopeChange={(n) => {
            setScope(n)
            setId(null)
          }}
          referenceId={id}
          scope={scope}
        />
      </TabsRoot>
      <Toaster />
    </>
  )
}

const tags = (...names: string[]) => names.map(mockTagId)
const BASE = {
  createdAt: '2026-09-23T11:00:00Z',
  document: '# 出场元素\n\n第一版拆解',
  tagIds: tags('AMZ', '短靴', '卫衣', '动态上身展示'),
}
const TEST_VIDEO = {
  createdAt: '2026-09-23T11:30:00Z',
  errorMessage: null,
  jobId: '5ef00000-0000-4000-8000-000000009001',
  model: 'wan3.0-video-prime',
  resolution: '480p',
  stale: true,
  status: 'completed',
  url: 'https://assets.example.com/test.mp4',
} as const
const FAILED_TEST_VIDEO = {
  ...TEST_VIDEO,
  errorMessage: '上游生成超时',
  jobId: '5ef00000-0000-4000-8000-000000009002',
  model: 'happywan',
  status: 'failed',
  url: null,
} as const
const btn = (name: string | RegExp, s: HTMLElement) => within(s).getByRole('button', { name })
const qBtn = (name: string | RegExp, s: HTMLElement) => within(s).queryByRole('button', { name })
const confirmGroup = (s: HTMLElement) => within(s).queryByRole('group', { name: /含手动修改/ })
const openDetail = async (overrides: Parameters<typeof addMockReference>[0] = {}) => {
  const row = addMockReference({ ...BASE, id: crypto.randomUUID(), ...overrides })
  const view = await renderWithProviders(<Harness initialReference={row.id} />)
  return { ...view, dialog: await screen.findByRole('dialog'), row }
}
const loadOriginal = (dialog: HTMLElement) => {
  vi.spyOn(HTMLVideoElement.prototype, 'videoWidth', 'get').mockReturnValue(720)
  vi.spyOn(HTMLVideoElement.prototype, 'videoHeight', 'get').mockReturnValue(1280)
  vi.spyOn(HTMLMediaElement.prototype, 'readyState', 'get').mockReturnValue(
    HTMLMediaElement.HAVE_ENOUGH_DATA,
  )
  fireEvent.loadedMetadata(within(dialog).getByLabelText('原片', { selector: 'video' }))
}

type Write = { method: string; path: string; body: unknown }
const recordWrites = () => {
  const writes: Write[] = []
  server.events.on('request:start', ({ request: req }) => {
    const p = new URL(req.url).pathname
    if (req.method !== 'GET' && p.includes('/api/references')) {
      void req
        .clone()
        .text()
        .then((t) => {
          writes.push({
            body: t ? (JSON.parse(t) as unknown) : undefined,
            method: req.method,
            path: p.replace('/api', ''),
          })
        })
    }
  })
  return writes
}

beforeEach(() => {
  stubScrollViewport({ role: 'main', name: '资料库' }, { width: 1200, height: 900 })
  resetMockReferences([])
})
afterEach(() => {
  toast.dismiss()
  vi.unstubAllGlobals()
})

describe('参考视频详情', () => {
  it('AI 维度提示、多选弹层连续勾选不关、整份 PUT 以最后一次为准、409 回滚', async () => {
    const writes = recordWrites()
    const user = userEvent.setup()
    const v1 = await openDetail()
    const d1 = within(v1.dialog)
    await d1.findByText('第一版拆解')
    expect(
      within(d1.getByRole('group', { name: '品类' })).getByRole('img', { name: /重写/ }),
    ).toBeInTheDocument()
    expect(within(d1.getByRole('group', { name: '品牌' })).queryByRole('img')).toBeNull()
    expect(qBtn('添加品牌', v1.dialog)).toBeNull()

    await user.click(btn('移除卫衣', v1.dialog))
    expect(d1.queryByText('卫衣')).toBeNull()

    await user.click(btn('添加平台&渠道', v1.dialog))
    const platforms = within(await screen.findByRole('dialog', { name: '添加平台&渠道' }))
    await user.click(platforms.getByRole('checkbox', { name: 'TikTok' }))
    await user.click(platforms.getByRole('checkbox', { name: 'DTC' }))
    await user.click(platforms.getByRole('checkbox', { name: 'AMZ' }))
    expect(platforms.getByRole('checkbox', { name: 'TikTok' })).toHaveAttribute(
      'aria-checked',
      'true',
    )
    expect(platforms.getByRole('checkbox', { name: 'AMZ' })).toHaveAttribute(
      'aria-checked',
      'false',
    )
    expect(btn('移除DTC', v1.dialog)).toBeInTheDocument()
    expect(qBtn('移除AMZ', v1.dialog)).toBeNull()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: '添加平台&渠道' })).toBeNull()
    expect(v1.dialog).toBeInTheDocument()

    await user.click(btn('添加内容结构', v1.dialog))
    const picker = within(await screen.findByRole('dialog', { name: '添加内容结构' }))
    fireEvent.change(picker.getByRole('combobox', { name: '搜索内容结构' }), {
      target: { value: '开箱' },
    })
    await user.click(picker.getByRole('option', { name: '标准开箱流程' }))
    expect(picker.getByRole('option', { name: '标准开箱流程' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    const final = tags('DTC', 'TikTok', '短靴', '动态上身展示', '标准开箱流程')
    await waitFor(() =>
      expect(writes.at(-1)).toEqual({
        body: { tagIds: final },
        method: 'PUT',
        path: `/references/videos/${v1.row.id}/tags`,
      }),
    )
    await user.keyboard('{Escape}')

    server.use(
      http.put('*/api/references/videos/:id/tags', () =>
        HttpResponse.json({ detail: '正在打标' }, { status: 409 }),
      ),
    )
    await user.click(btn('移除短靴', v1.dialog))
    expect(await screen.findByText('正在打标，标签无法保存；请在打标完成后重试')).toBeVisible()
    expect(await d1.findByText('短靴')).toBeVisible()
  })

  it('重新打标、重新拆解就地确认，Esc 先取消确认并还焦点；失败重试有可覆盖时确认、没有时直接执行', async () => {
    const writes = recordWrites()
    const user = userEvent.setup()
    const v1 = await openDetail()
    const d1 = within(v1.dialog)
    await d1.findByText('第一版拆解')

    await user.click(btn('重新打标', v1.dialog))
    const retagAsk = confirmGroup(v1.dialog)
    expect(retagAsk).toHaveAccessibleName('重写品类、场景、内容结构的标签，含手动修改')
    expect(btn('重新打标', v1.dialog)).toHaveFocus()
    await user.keyboard('{Escape}')
    expect(confirmGroup(v1.dialog)).toBeNull()
    expect(screen.getByRole('dialog')).toBe(v1.dialog)
    await waitFor(() => expect(btn('重新打标', v1.dialog)).toHaveFocus())

    await user.click(btn('重新拆解', v1.dialog))
    expect(confirmGroup(v1.dialog)).toHaveAccessibleName(
      '重写拆解和品类、场景、内容结构的标签，含手动修改',
    )
    expect(qBtn('重新打标', v1.dialog)).toBeInTheDocument()
    await user.click(btn('重新拆解', v1.dialog))
    expect(await d1.findByText('重新拆解中')).toBeVisible()
    expect(writes.at(-1)).toMatchObject({
      method: 'POST',
      path: `/references/videos/${v1.row.id}/breakdowns`,
    })
    expect(qBtn('编辑', v1.dialog)).toBeNull()
    expect(qBtn('添加品类', v1.dialog)).toBeNull()
    expect(btn('添加平台&渠道', v1.dialog)).toBeVisible()
    v1.unmount()

    const withAi = await openDetail({
      tagError: 'model_call_failed',
      tagIds: tags('AMZ', '短靴'),
      tagStatus: 'failed',
    })
    const failure = await within(withAi.dialog).findByRole('alert')
    expect(failure).toHaveTextContent(/打标失败.*服务连接失败/)
    expect(failure).not.toHaveTextContent('model_call_failed')
    const before = writes.length
    await user.click(btn('重试', withAi.dialog))
    expect(confirmGroup(withAi.dialog)).toBeInTheDocument()
    expect(writes).toHaveLength(before)
    await user.click(btn('重新打标', withAi.dialog))
    expect(await within(withAi.dialog).findByText('打标中')).toBeVisible()
    expect(writes.at(-1)).toMatchObject({
      method: 'POST',
      path: `/references/videos/${withAi.row.id}/tagging`,
    })
    expect(qBtn('移除AMZ', withAi.dialog)).toBeNull()
    withAi.unmount()

    const noAi = await openDetail({
      tagError: 'timeout',
      tagIds: tags('AMZ'),
      tagStatus: 'failed',
    })
    await user.click(await within(noAi.dialog).findByRole('button', { name: '重试' }))
    expect(confirmGroup(noAi.dialog)).toBeNull()
    expect(await within(noAi.dialog).findByText('打标中')).toBeVisible()
    noAi.unmount()

    const noDocument = await openDetail({
      breakdownStatus: 'failed',
      document: null,
      errorCode: 'model_failed',
      tagIds: tags('AMZ'),
      tagStatus: null,
    })
    await user.click(await within(noDocument.dialog).findByRole('button', { name: '重试' }))
    expect(confirmGroup(noDocument.dialog)).toBeNull()
    expect(await within(noDocument.dialog).findByText('排队中')).toBeVisible()
    expect(writes.at(-1)).toMatchObject({
      method: 'POST',
      path: `/references/videos/${noDocument.row.id}/breakdowns`,
    })
  })

  it('拆解编辑 409 冲突后刷新、移除确认里 Esc 只取消确认；读不出的视频没有重试并禁用试生成', async () => {
    const user = userEvent.setup()
    server.use(
      http.patch('*/api/references/videos/:id', () =>
        HttpResponse.json({ detail: 'version mismatch' }, { status: 409 }),
      ),
    )
    const { dialog, unmount } = await openDetail()
    const d = within(dialog)
    await d.findByText('第一版拆解')

    await user.click(btn('编辑', dialog))
    const ed = d.getByRole('textbox', { name: '拆解' })
    expect(ed).toHaveFocus()
    expect(qBtn('移除AMZ', dialog)).toBeNull()
    fireEvent.change(ed, { target: { value: '改写草稿' } })
    await user.click(btn('保存', dialog))
    const alert = await d.findByRole('alert')
    expect(alert).toHaveTextContent('该拆解已被修改')
    expect(alert).not.toHaveTextContent('version mismatch')
    await user.click(btn('刷新', dialog))
    expect(d.getByText('第一版拆解')).toBeVisible()
    expect(btn('编辑', dialog)).toHaveFocus()

    await user.click(btn('从资料库移除', dialog))
    expect(btn('移除', dialog)).toHaveFocus()
    await user.keyboard('{Escape}')
    expect(screen.getByRole('dialog')).toBe(dialog)
    await waitFor(() => expect(btn('从资料库移除', dialog)).toHaveFocus())
    unmount()

    const failed = await openDetail({
      breakdownStatus: 'failed',
      document: null,
      errorCode: 'video_unreadable',
    })
    const a = await within(failed.dialog).findByRole('alert')
    expect(a).toHaveTextContent(/拆解失败.*视频读取失败/)
    expect(a).not.toHaveTextContent('video_unreadable')
    expect(within(failed.dialog).getByText('这条视频读不出来')).toBeVisible()
    expect(qBtn('重试', failed.dialog)).toBeNull()
    loadOriginal(failed.dialog)
    expect(btn('生成', failed.dialog)).toHaveAttribute('aria-disabled', 'true')
  })

  it('试生成按选的模型与原片画幅提交、409 重试；失败后用原模型重试；非属主只读，canEdit 开放编辑', async () => {
    const sent: unknown[] = []
    let conflict = true
    server.use(
      http.post('*/api/references/videos/:id/test-generations', async ({ request }) => {
        if (conflict) {
          conflict = false
          return HttpResponse.json({ detail: '尚未结束' }, { status: 409 })
        }
        sent.push(await request.clone().json())
        return undefined
      }),
    )
    const user = userEvent.setup()
    const v1 = await openDetail()
    await within(v1.dialog).findByText('第一版拆解')
    expect(btn('生成', v1.dialog)).toHaveAttribute('aria-disabled', 'true')
    loadOriginal(v1.dialog)
    await user.click(await within(v1.dialog).findByRole('button', { name: '视频模型：SD2.5' }))
    await user.click(await screen.findByRole('menuitemradio', { name: /^Wan3/ }))
    await user.click(btn('生成', v1.dialog))
    expect(await screen.findByText('试生成失败：尚未结束')).toBeVisible()
    await user.click(btn('生成', v1.dialog))
    expect(await within(v1.dialog).findByRole('status')).toHaveTextContent(/试生成中 · \d+:\d{2}/)
    expect(sent).toEqual([{ aspectRatio: '9:16', model: 'wan3.0-video-prime', resolution: '480p' }])
    expect(btn('生成', v1.dialog)).toHaveAttribute('aria-disabled', 'true')
    v1.unmount()

    const tried = await openDetail({ testVideo: FAILED_TEST_VIDEO })
    expect(await within(tried.dialog).findByRole('alert')).toHaveTextContent(
      /试生成失败.*上游生成超时/,
    )
    loadOriginal(tried.dialog)
    await user.click(btn('重新试生成', tried.dialog))
    expect(await within(tried.dialog).findByRole('status')).toHaveTextContent(/试生成中/)
    expect(sent.at(-1)).toEqual({ aspectRatio: '9:16', model: 'happywan', resolution: '480p' })
    tried.unmount()

    const other = await openDetail({
      tagError: 'timeout',
      tagStatus: 'failed',
      testVideo: TEST_VIDEO,
      userName: 'Maya.Cheng',
    })
    expect(
      await within(other.dialog).findByText('拆解已更新，该结果按更新前的拆解生成'),
    ).toBeVisible()
    expect(btn('复制', other.dialog)).toBeEnabled()
    for (const label of [
      '编辑',
      '重新打标',
      '重新拆解',
      '重试',
      '从资料库移除',
      '添加平台&渠道',
      '生成',
      /^视频模型/,
      '重新试生成',
    ])
      expect(qBtn(label, other.dialog)).toBeNull()
    other.unmount()

    const gov = addMockReference({ ...BASE, id: crypto.randomUUID(), userName: 'Maya.Cheng' })
    server.use(
      http.get('*/api/references/videos/:id', () => HttpResponse.json({ ...gov, canEdit: true })),
    )
    await renderWithProviders(<Harness initialReference={gov.id} />)
    const govDialog = await screen.findByRole('dialog')
    await within(govDialog).findByText('第一版拆解')
    loadOriginal(govDialog)
    await waitFor(() => expect(btn('生成', govDialog)).not.toHaveAttribute('aria-disabled'))
  })
})
