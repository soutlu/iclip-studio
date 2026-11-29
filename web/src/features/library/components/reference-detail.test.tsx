import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toast, Toaster } from '@/shared/ui/toast'
import { mockTagId } from '@/testing/mocks/library-tags'
import { addMockReference, resetMockReferences } from '@/testing/mocks/references'
import { server } from '@/testing/mocks/server'
import { renderWithProviders } from '@/testing/render'
import { stubScrollViewport } from '@/testing/scroll-viewport'
import { DEFAULT_REFERENCE_SCOPE } from '../references.api'
import { ReferencesRoute } from './references-route'

function Harness({
  onReference,
  initialReference = null,
}: {
  onReference?: ((id: string | null) => void) | undefined
  initialReference?: string | null
}) {
  const [scope, setScope] = useState(DEFAULT_REFERENCE_SCOPE)
  const [id, setId] = useState(initialReference)
  return (
    <>
      <ReferencesRoute
        myUserName="tester"
        onReferenceChange={(n) => {
          onReference?.(n)
          setId(n)
        }}
        onScopeChange={(n) => {
          setScope(n)
          setId(null)
        }}
        referenceId={id}
        scope={scope}
        tabs={null}
      />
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
  stale: true,
  status: 'completed',
  url: 'https://assets.example.com/test.mp4',
} as const
const btn = (name: string | RegExp, s: HTMLElement) => within(s).getByRole('button', { name })
const qBtn = (name: string | RegExp, s: HTMLElement) => within(s).queryByRole('button', { name })
const menu = (name: string) => screen.findByRole('menuitem', { name })
const openDetail = async (
  overrides: Parameters<typeof addMockReference>[0] = {},
  onReference?: (id: string | null) => void,
) => {
  const row = addMockReference({ ...BASE, id: crypto.randomUUID(), ...overrides })
  const view = await renderWithProviders(
    <Harness initialReference={row.id} onReference={onReference} />,
  )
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

beforeEach(() => {
  stubScrollViewport({ role: 'main', name: '资料库' }, { width: 1200, height: 900 })
  resetMockReferences([])
})
afterEach(() => {
  toast.dismiss()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('参考视频详情', () => {
  it('AI 维度提示、整份 PUT 改标签、409 冲突与失败重打标后锁定操作', async () => {
    let lastWrite: { method: string; path: string; body: unknown } | undefined
    server.events.on('request:start', ({ request: req }) => {
      const p = new URL(req.url).pathname
      if (req.method !== 'GET' && p.includes('/api/references')) {
        void req
          .clone()
          .text()
          .then((t) => {
            lastWrite = {
              body: t ? (JSON.parse(t) as unknown) : undefined,
              method: req.method,
              path: p.replace('/api', ''),
            }
          })
      }
    })
    const user = userEvent.setup()
    const v1 = await openDetail()
    const d1 = within(v1.dialog)
    await d1.findByText('第一版拆解')
    expect(
      within(d1.getByRole('group', { name: '品类' })).getByRole('img', { name: /重写/ }),
    ).toBeInTheDocument()
    expect(within(d1.getByRole('group', { name: '品牌' })).queryByRole('img')).toBeNull()

    await user.click(btn('移除卫衣', v1.dialog))
    await waitFor(() => expect(d1.queryByText('卫衣')).toBeNull())
    await user.click(btn('添加内容结构', v1.dialog))
    const picker = within(await screen.findByRole('dialog', { name: '添加内容结构' }))
    fireEvent.change(picker.getByRole('combobox', { name: '搜索内容结构' }), {
      target: { value: '开箱' },
    })
    await user.click(picker.getByRole('option', { name: '标准开箱流程' }))
    await waitFor(() =>
      expect(lastWrite).toEqual({
        body: { tagIds: tags('AMZ', '短靴', '动态上身展示', '标准开箱流程') },
        method: 'PUT',
        path: `/references/videos/${v1.row.id}/tags`,
      }),
    )
    server.use(
      http.put('*/api/references/videos/:id/tags', () =>
        HttpResponse.json({ detail: '正在打标' }, { status: 409 }),
      ),
    )
    await user.click(btn('移除短靴', v1.dialog))
    expect(await screen.findByText('正在打标，标签无法保存；请在打标完成后重试')).toBeVisible()
    v1.unmount()

    const fail = await openDetail({
      tagError: 'model_call_failed',
      tagIds: tags('AMZ'),
      tagStatus: 'failed',
    })
    const alert = await within(fail.dialog).findByRole('alert')
    expect(alert).not.toHaveTextContent('model_call_failed')
    await user.click(btn('重新打标', alert))
    await user.click(btn('重新打标', fail.dialog))
    expect(await within(fail.dialog).findByText(/正在打标/)).toBeVisible()
    expect(lastWrite).toMatchObject({
      method: 'POST',
      path: `/references/videos/${fail.row.id}/tagging`,
    })
    expect(btn('移除AMZ', fail.dialog)).toBeDisabled()
    await user.click(btn('更多操作', fail.dialog))
    expect(await menu('重新打标')).toHaveAttribute('aria-disabled', 'true')
  })

  it('拆解编辑 409 冲突取消/刷新、重拆与移除；拆解中禁用试生成与失败脱敏', async () => {
    const onRef = vi.fn()
    const user = userEvent.setup()
    let deleted = false
    server.use(
      http.patch('*/api/references/videos/:id', () =>
        HttpResponse.json({ detail: 'version mismatch' }, { status: 409 }),
      ),
      http.delete('*/api/references/videos/:id', () => {
        deleted = true
        return new HttpResponse(null, { status: 204 })
      }),
    )
    const { dialog, unmount } = await openDetail({}, onRef)
    const d = within(dialog)
    await d.findByText('第一版拆解')

    await user.click(btn('编辑拆解', dialog))
    const ed = d.getByRole('textbox', { name: '拆解' })
    fireEvent.change(ed, { target: { value: '改写草稿' } })
    await user.click(btn('保存', dialog))
    const alert = await d.findByRole('alert')
    expect(alert).toHaveTextContent('该拆解已被修改')
    expect(alert).not.toHaveTextContent('version mismatch')
    await user.click(btn('刷新', dialog))
    expect(d.getByText('第一版拆解')).toBeVisible()

    await user.click(btn('更多操作', dialog))
    await user.click(await menu('重新拆解'))
    await user.click(btn('重新拆解', dialog))
    expect(await d.findByText(/排队中/)).toBeVisible()
    expect(btn('编辑拆解', dialog)).toBeDisabled()
    await user.click(btn('更多操作', dialog))
    await user.click(await menu('从资料库移除'))
    await user.click(btn('移除', dialog))
    await waitFor(() => expect(onRef).toHaveBeenLastCalledWith(null))
    expect(deleted).toBe(true)
    unmount()

    const failed = await openDetail({
      breakdownStatus: 'failed',
      document: null,
      errorCode: 'video_unreadable',
    })
    const a = await within(failed.dialog).findByRole('alert')
    expect(a).toHaveTextContent(/请上传其他视频/)
    expect(a).not.toHaveTextContent('video_unreadable')
    loadOriginal(failed.dialog)
    expect(btn('试生成', failed.dialog)).toHaveAttribute('aria-disabled', 'true')
  })

  it('试生成按原片画幅提交与 409 重试；非属主只读与 stale 提示，canEdit 开放编辑', async () => {
    let sent: unknown = null
    let conflict = true
    server.use(
      http.post('*/api/references/videos/:id/test-generations', async ({ request }) => {
        if (conflict) {
          conflict = false
          return HttpResponse.json({ detail: '尚未结束' }, { status: 409 })
        }
        sent = await request.clone().json()
        return undefined
      }),
    )
    const user = userEvent.setup()
    const v1 = await openDetail()
    await within(v1.dialog).findByText('第一版拆解')
    expect(btn('试生成', v1.dialog)).toBeDisabled()
    loadOriginal(v1.dialog)
    await user.click(btn('试生成', v1.dialog))
    expect(await screen.findByText('试生成失败：尚未结束')).toBeVisible()
    await user.click(btn('试生成', v1.dialog))
    expect(await within(v1.dialog).findByRole('status')).toHaveTextContent(/试生成中 · \d+:\d{2}/)
    expect(sent).toEqual({ aspectRatio: '9:16' })
    v1.unmount()

    const other = await openDetail({
      tagError: 'timeout',
      tagStatus: 'failed',
      testVideo: TEST_VIDEO,
      userName: 'Maya.Cheng',
    })
    expect(
      await within(other.dialog).findByText('拆解已更新，该结果按更新前的拆解生成'),
    ).toBeVisible()
    expect(btn('复制拆解', other.dialog)).toBeEnabled()
    for (const label of ['编辑拆解', '重新打标', '重新试生成'])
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
    expect(btn('试生成', govDialog)).toBeEnabled()
  })
})
