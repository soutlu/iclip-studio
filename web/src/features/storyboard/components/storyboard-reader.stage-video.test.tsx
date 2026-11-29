import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from '@/shared/ui/toast'
import { makeGenerationJob } from '@/testing/generation-job'
import { loginAs, mockAuthUser } from '@/testing/mocks/handlers'
import { server } from '@/testing/mocks/server'
import {
  countSigns,
  delayedUpload,
  STORYBOARD_DOC as document,
  STORYBOARD_EDITABLE_JOB as editableJob,
  editorOf,
  fileTransfer,
  findChip,
  findTakes,
  STORYBOARD_HISTORY_SHOT as historyShot,
  imageFile,
  STORYBOARD_JOBS as jobs,
  openShot,
  pasteImage,
  provideStoryboard as provide,
  renderStoryboardReader as renderReader,
  retryChip,
  STORYBOARD_RUNNING_JOB as runningJob,
  segmentOf,
  takeCard,
  takeTimes,
} from '@/testing/storyboard-reader'
import type { ShotsDocument } from '../shot-document'
import type { GenerationJob } from '../storyboard.api'

const files = vi.hoisted(
  () =>
    new Map([
      ['https://example.com/take.mp4', { keyframes: [0], duration: 8 }],
      ['https://example.com/history.mp4', { keyframes: [0, 2.5], duration: 6 }],
      ['https://example.com/v2.mp4', { keyframes: [0], duration: 7 }],
    ]),
)

vi.mock('mediabunny', async () => {
  const { createMediaReaderMock } = await import('@/testing/media-reader')
  class AudioSampleSink {}
  return { ...createMediaReaderMock(files), AudioSampleSink }
})

describe('StoryboardReader · 素材片与舞台播放', () => {
  beforeEach(() => {
    loginAs(mockAuthUser)
    vi.stubGlobal('createImageBitmap', async () => ({ close: () => {}, height: 800, width: 600 }))
  })
  afterEach(() => {
    toast.dismiss()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })
  it('接口提交的出片（只有镜号、正文不是结构化 shot）照样列在本组素材片区，点卡片在舞台上播、不开灯箱，焦点留在卡上', async () => {
    provide()
    server.use(
      http.get('*/api/generations', () =>
        HttpResponse.json({
          items: [
            makeGenerationJob({
              id: 'f1f3a6b0-6b1a-4a3e-9f1d-2c5b7a9e0d31',
              createdAt: '2026-09-01T10:02:00Z',
              outputUrl: 'https://example.com/task.mp4',
              request: { prompt: '需求单那边出的片。' },
              shotIndex: 1,
            }),
          ],
        }),
      ),
    )
    await renderReader()
    const page = await screen.findByRole('region', { name: '镜头组 1' })
    const [take] = await findTakes()
    if (take === undefined) throw new Error('素材片区缺这条出片')
    const card = takeCard(take)

    await userEvent.click(card)

    expect(within(page).getByRole('group', { name: '播放器：生成的视频' })).toBeVisible()
    expect(within(page).getByLabelText('生成的视频', { selector: 'video' })).toHaveAttribute(
      'src',
      'https://example.com/task.mp4',
    )
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(card).toHaveFocus()
    expect(within(page).getByRole('button', { name: '回填提示词' })).toHaveAttribute(
      'aria-disabled',
      'true',
    )
    expect(within(page).getByRole('button', { name: '编辑视频' })).not.toHaveAttribute(
      'aria-disabled',
    )
    expect(within(page).getByRole('button', { name: '下载视频' })).not.toHaveAttribute(
      'aria-disabled',
    )
  })

  describe('视频记录超过一页', () => {
    const newer = Array.from({ length: 100 }, () =>
      makeGenerationJob({ createdAt: '2026-09-02T10:00:00Z', shotIndex: 2 }),
    )
    const serveTwoPages = () =>
      server.use(
        http.get('*/api/generations', ({ request }) => {
          const params = new URL(request.url).searchParams
          if (params.get('kind') !== 'video') return HttpResponse.json({ items: [] })
          const before = params.get('before')
          return HttpResponse.json({ items: before === null ? newer : [editableJob] })
        }),
      )

    it('素材片区列出更早那页的本组出片', async () => {
      provide()
      serveTwoPages()
      await renderReader()
      await screen.findByRole('region', { name: '镜头组 1' })

      expect(takeTimes(await findTakes())).toEqual([editableJob.createdAt])
    })

    it('带着更早那页的 ?video= 进来，编辑器照样打开', async () => {
      provide()
      serveTwoPages()
      await renderReader(`/?shot=1&content=scene:1&video=${editableJob.id}`)

      const editor = await screen.findByRole('dialog', { name: /^编辑视频/ })
      expect(await within(editor).findByRole('group', { name: '播放控件' })).toBeVisible()
      expect(screen.queryByText(/未找到该视频记录/)).not.toBeInTheDocument()
    })
  })

  describe('视频编辑器的版本历史', () => {
    const composite = makeGenerationJob({
      id: '9a8b7c6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d',
      operation: 'compose',
      rootJobId: editableJob.id,
      sourceJobId: editableJob.id,
      shotIndex: 1,
      createdAt: '2026-09-01T10:05:00Z',
      finishedAt: '2026-09-01T10:06:00Z',
      outputUrl: 'https://example.com/v2.mp4',
      durationMs: 7000,
      request: { segments: [] },
    })
    const serveRecords = () =>
      server.use(
        http.get('*/api/generations', ({ request }) => {
          const params = new URL(request.url).searchParams
          const kind = params.get('kind')
          const rootJobId = params.get('rootJobId')
          const items = [...jobs, editableJob, composite]
            .filter(
              (job) =>
                (kind === null || job.kind === kind) &&
                (rootJobId === null || job.rootJobId === rootJobId),
            )
            .toSorted((left, right) => right.createdAt.localeCompare(left.createdAt))
            .slice(0, Number(params.get('limit') ?? '50'))
          return HttpResponse.json({ items })
        }),
      )
    const versionLabels = async () => {
      const view = await screen.findByRole('group', { name: '查看方式' })
      await userEvent.click(within(view).getByRole('button', { name: '版本' }))
      return within(await screen.findByRole('group', { name: '视频版本' }))
        .getAllByRole('button')
        .map((entry) => entry.getAttribute('aria-label'))
    }
    const editFromStage = async (job: GenerationJob) => {
      const page = await screen.findByRole('region', { name: '镜头组 1' })
      const takes = await findTakes()
      const take = takes[takeTimes(takes).indexOf(job.createdAt)]
      if (take === undefined) throw new Error('素材片区缺这条出片')
      await userEvent.click(takeCard(take))
      await userEvent.click(within(page).getByRole('button', { name: '编辑视频' }))
    }

    it('刷新后、导航去掉 ?video= 后，从舞台重选素材片点编辑视频，打开的还是原来那条根，版本条有 V3、V2 原片', async () => {
      provide()
      serveRecords()
      const first = await renderReader(`/?shot=1&content=scene:1&video=${editableJob.id}`)
      await screen.findByRole('dialog', { name: /^编辑视频/ })
      await waitFor(async () => expect(await versionLabels()).toEqual(['V3', 'V2 原片']))

      first.unmount()
      const { router } = await renderReader('/?shot=1&content=scene:1')
      expect(screen.queryByRole('dialog', { name: /^编辑视频/ })).toBeNull()
      expect(takeTimes(await findTakes())).toEqual([editableJob.createdAt, jobs[0]?.createdAt])
      await editFromStage(editableJob)
      await waitFor(() =>
        expect(router.state.location.search).toMatchObject({ video: editableJob.id }),
      )
      await waitFor(async () => expect(await versionLabels()).toEqual(['V3', 'V2 原片']))

      await act(() => router.navigate({ href: '/?shot=1&content=scene:1' }))
      await waitFor(() => expect(screen.queryByRole('dialog', { name: /^编辑视频/ })).toBeNull())
      await editFromStage(editableJob)
      await waitFor(async () => expect(await versionLabels()).toEqual(['V3', 'V2 原片']))
    })
  })

  it('只读时生成、正文编辑与历史回填的入口全部收起，不写工作区', async () => {
    const files = provide()
    let posts = 0
    server.use(
      http.get('*/api/generations', () => HttpResponse.json({ items: [editableJob] })),
      http.post('*/api/generations/video', () => {
        posts += 1
        return HttpResponse.json({ task_id: runningJob.id }, { status: 202 })
      }),
    )
    await renderReader('/?shot=1&content=scene:1', true)
    const page = await screen.findByRole('region', { name: '镜头组 1' })

    const generate = screen.getByRole('button', { name: '生成第 1 组' })
    expect(generate).toHaveAttribute('aria-disabled', 'true')
    await waitFor(() => expect(screen.getByRole('radio', { name: 'sd2.5' })).toBeChecked())
    await userEvent.click(generate)
    expect(posts).toBe(0)
    for (const name of ['全局设定', '镜头 1 的描述', '镜头 2 的描述', '镜头 3 的描述'])
      expect(within(page).getByRole('textbox', { name })).toHaveAttribute(
        'contenteditable',
        'false',
      )
    act(() => within(page).getByRole('textbox', { name: '镜头 2 的描述' }).focus())
    await waitFor(() => expect(segmentOf(page, '镜头 2')).toHaveAttribute('aria-current', 'true'))
    const [take] = await findTakes()
    if (take === undefined) throw new Error('素材片区缺这条出片')
    await userEvent.click(takeCard(take))
    expect(within(page).getByRole('group', { name: '播放器：生成的视频' })).toBeVisible()
    expect(within(page).getByRole('button', { name: '下载视频' })).not.toHaveAttribute(
      'aria-disabled',
    )
    expect(within(page).queryByRole('button', { name: '回填提示词' })).toBeNull()
    expect(within(page).queryByRole('button', { name: '编辑视频' })).toBeNull()
    expect(files.writes).toEqual([])
  })

  it('选中素材片后点回填，把那次出片的镜头组写回当前组并保存', async () => {
    const files = provide()
    server.use(http.get('*/api/generations', () => HttpResponse.json({ items: [editableJob] })))
    await renderReader()
    const page = await screen.findByRole('region', { name: '镜头组 1' })
    const [take] = await findTakes()
    if (take === undefined) throw new Error('素材片区缺这条出片')
    await userEvent.click(takeCard(take))
    await userEvent.click(within(page).getByRole('button', { name: '回填提示词' }))
    expect(await screen.findByText('已将历史提示词回填到当前镜头组')).toBeVisible()

    await waitFor(() => expect(files.writes).toHaveLength(1))
    const saved = JSON.parse(files.writes[0]?.content ?? '{}') as ShotsDocument
    expect(saved.shots[0]?.prompt).toEqual({
      global_settings: '  历史版参考锁定：人物和产品保持一致。\n剪辑形式：硬切。\n',
      timeline: [
        {
          timestamps: [0, 2.5],
          prompt: '  历史版：模特走出门厅 @Image2。\n',
          image_indexes: [2],
        },
        {
          timestamps: [2.5, 6],
          prompt: '历史版：转身看向鞋面 @Image1。',
          image_indexes: [1],
        },
      ],
    })
    expect(saved.shots[0]?.image_urls).toEqual(document.shots[0]?.image_urls)
  })

  describe('选中素材片：舞台播放，舞台工具条换成素材片的操作', () => {
    const failedJob = makeGenerationJob({
      id: '9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a',
      createdAt: '2026-09-01T10:04:00Z',
      errorMessage: '上游返回了空结果，换个描述再试一次。',
      request: { prompt: '失败的这一版。', shot: historyShot },
      shotIndex: 1,
      status: 'failed',
    })
    const serveTakes = (items: GenerationJob[]) =>
      server.use(http.get('*/api/generations', () => HttpResponse.json({ items })))
    const cardOf = async (job: GenerationJob) => {
      const takes = await findTakes()
      const take = takes.find((item) => takeTimes([item])[0] === job.createdAt)
      if (take === undefined) throw new Error('素材片区缺这条出片')
      return { card: takeCard(take), take }
    }
    const player = (page: HTMLElement) =>
      within(page).queryByRole('group', { name: '播放器：生成的视频' })

    it('下载：取这条素材片的字节交给浏览器保存，并以它的记录 id 上报 video.downloaded', async () => {
      provide()
      serveTakes([editableJob])
      const events: unknown[] = []
      const fetched: string[] = []
      server.use(
        http.post('*/api/tracking/events', async ({ request }) => {
          events.push(await request.json())
          return new HttpResponse(null, { status: 204 })
        }),
        http.get(editableJob.outputUrl ?? '', ({ request }) => {
          fetched.push(request.url)
          return new HttpResponse(new Uint8Array([1, 2, 3]), {
            headers: { 'Content-Type': 'video/mp4' },
          })
        }),
      )
      vi.stubGlobal(
        'URL',
        class extends URL {
          static override createObjectURL = () => 'blob:http://localhost/video'
          static override revokeObjectURL() {}
        },
      )
      const saved = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
      await renderReader()
      const page = await screen.findByRole('region', { name: '镜头组 1' })
      await userEvent.click((await cardOf(editableJob)).card)

      await userEvent.click(within(page).getByRole('button', { name: '下载视频' }))

      await waitFor(() =>
        expect(events).toEqual([{ jobId: editableJob.id, name: 'video.downloaded' }]),
      )
      await waitFor(() => expect(saved).toHaveBeenCalledTimes(1))
      expect(fetched).toEqual([editableJob.outputUrl])
    })

    it('编辑页合成过的出片：舞台播最新合成的那一版，下载取它的字节并以它的记录 id 上报', async () => {
      provide()
      const take = { ...editableJob, watermarkOutputUrl: 'https://example.com/history-wm.mp4' }
      const composite = makeGenerationJob({
        createdAt: '2026-09-01T10:20:00Z',
        durationMs: 7000,
        finishedAt: '2026-09-01T10:21:00Z',
        id: '3c2b1a09-8f7e-4d6c-9b5a-4e3d2c1b0a98',
        operation: 'compose',
        outputUrl: 'https://example.com/composite.mp4',
        rootJobId: editableJob.id,
        shotIndex: 1,
        sourceJobId: editableJob.id,
      })
      serveTakes([take, composite])
      const events: unknown[] = []
      const fetched: string[] = []
      server.use(
        http.post('*/api/tracking/events', async ({ request }) => {
          events.push(await request.json())
          return new HttpResponse(null, { status: 204 })
        }),
        http.get(composite.outputUrl ?? '', ({ request }) => {
          fetched.push(request.url)
          return new HttpResponse(new Uint8Array([1, 2, 3]), {
            headers: { 'Content-Type': 'video/mp4' },
          })
        }),
      )
      vi.stubGlobal(
        'URL',
        class extends URL {
          static override createObjectURL = () => 'blob:http://localhost/video'
          static override revokeObjectURL() {}
        },
      )
      const saved = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
      await renderReader()
      const page = await screen.findByRole('region', { name: '镜头组 1' })
      expect(takeTimes(await findTakes())).toEqual([take.createdAt])
      await userEvent.click((await cardOf(take)).card)

      expect(within(page).getByLabelText('生成的视频', { selector: 'video' })).toHaveAttribute(
        'src',
        composite.outputUrl,
      )
      await userEvent.click(within(page).getByRole('button', { name: '下载视频' }))

      await waitFor(() =>
        expect(events).toEqual([{ jobId: composite.id, name: 'video.downloaded' }]),
      )
      await waitFor(() => expect(saved).toHaveBeenCalledTimes(1))
      expect(fetched).toEqual([composite.outputUrl])
    })

    it('在途的素材片：舞台是骨架加走表，工具条只有 ⓘ 与回填；失败的素材片：舞台写出完整原因，下载与编辑置灰说原因', async () => {
      provide()
      serveTakes([runningJob, failedJob])
      await renderReader()
      const page = await screen.findByRole('region', { name: '镜头组 1' })

      await userEvent.click((await cardOf(runningJob)).card)
      expect(within(page).getByRole('status', { name: /^生成中，已用 [\d:]+$/ })).toBeVisible()
      expect(player(page)).not.toBeInTheDocument()
      expect(within(page).queryByRole('button', { name: '下载视频' })).not.toBeInTheDocument()
      expect(within(page).queryByRole('button', { name: '编辑视频' })).not.toBeInTheDocument()
      expect(within(page).getByRole('button', { name: '回填提示词' })).toHaveAttribute(
        'aria-disabled',
        'true',
      )

      await userEvent.click((await cardOf(failedJob)).card)
      expect(within(page).getByRole('alert')).toHaveTextContent(
        '上游返回了空结果，换个描述再试一次。',
      )
      const download = within(page).getByRole('button', { name: '下载视频' })
      expect(download).toHaveAttribute('aria-disabled', 'true')
      act(() => download.focus())
      expect(await screen.findByRole('tooltip')).toHaveTextContent('生成失败，无法下载视频')
      expect(within(page).getByRole('button', { name: '编辑视频' })).toHaveAttribute(
        'aria-disabled',
        'true',
      )
      expect(within(page).getByRole('button', { name: '回填提示词' })).not.toHaveAttribute(
        'aria-disabled',
      )
    })

    it('点文案段（包括原来选中的那段）、点 @N、切组都回到帧；选中的素材片从列表里消失也回到帧', async () => {
      provide()
      serveTakes([editableJob])
      const { queryClient } = await renderReader()
      const page = await screen.findByRole('region', { name: '镜头组 1' })
      const select = async () => {
        await userEvent.click((await cardOf(editableJob)).card)
        expect(player(page)).toBeVisible()
      }
      const frameShown = (frame: number) =>
        expect(within(page).getByRole('img', { name: `镜头组 1 第 ${frame} 帧` })).toBeVisible()

      await select()
      act(() => editorOf(page, '镜头 1 的描述').focus())
      await waitFor(() => expect(player(page)).not.toBeInTheDocument())
      frameShown(2)
      expect(segmentOf(page, '镜头 1')).toHaveAttribute('aria-current', 'true')

      await select()
      await userEvent.click(within(page).getByRole('button', { name: '镜头 2' }))
      expect(player(page)).not.toBeInTheDocument()
      expect(segmentOf(page, '镜头 2')).toHaveAttribute('aria-current', 'true')

      await select()
      await userEvent.click(
        within(segmentOf(page, '镜头 1')).getByRole('button', { name: '查看第 1 帧' }),
      )
      expect(player(page)).not.toBeInTheDocument()
      frameShown(1)

      await select()
      await openShot(2)
      const second = await screen.findByRole('region', { name: '镜头组 2' })
      expect(within(second).queryByRole('group', { name: '播放器：生成的视频' })).toBeNull()
      await openShot(1)
      const back = await screen.findByRole('region', { name: '镜头组 1' })
      expect(within(back).queryByRole('group', { name: '播放器：生成的视频' })).toBeNull()

      await userEvent.click((await cardOf(editableJob)).card)
      expect(within(back).getByRole('group', { name: '播放器：生成的视频' })).toBeVisible()
      serveTakes([])
      await act(async () => {
        await queryClient.invalidateQueries()
      })
      await waitFor(() =>
        expect(within(back).queryByRole('group', { name: '播放器：生成的视频' })).toBeNull(),
      )
      expect(within(back).getByRole('button', { name: /查看本组全部图片/ })).toBeVisible()
    })

    it('显示视频时拖到舞台上不替换、不亮提示；回到帧后照常替换', async () => {
      const files = provide()
      serveTakes([editableJob])
      const counter = countSigns()
      await renderReader()
      const page = await screen.findByRole('region', { name: '镜头组 1' })
      await userEvent.click((await cardOf(editableJob)).card)
      const video = within(page).getByRole('group', { name: '播放器：生成的视频' })
      fireEvent.dragEnter(video, { dataTransfer: fileTransfer([imageFile()]) })
      expect(within(page).queryByText('松开可替换当前图片')).not.toBeInTheDocument()
      fireEvent.drop(video, { dataTransfer: fileTransfer([imageFile()]) })
      await act(() => new Promise<void>((resolve) => setTimeout(resolve, 900)))
      expect(counter.signs).toBe(0)
      expect(files.writes).toEqual([])

      await userEvent.click(within(page).getByRole('button', { name: '镜头 1' }))
      const frame = within(page).getByRole('group', { name: '当前帧图片' })
      fireEvent.dragEnter(frame, { dataTransfer: fileTransfer([imageFile()]) })
      expect(within(page).getByText('松开可替换当前图片')).toBeVisible()
    })

    it.each(['新增', '替换'])(
      '%s上传期间选中素材片：上传完成照常写进草稿，舞台接着放视频',
      async (mode) => {
        const files = provide()
        serveTakes([editableJob])
        const release = delayedUpload()
        await renderReader('/?shot=1&content=scene:1&frame=1')
        const page = await screen.findByRole('region', { name: '镜头组 1' })
        if (mode === '新增') {
          pasteImage(page, '镜头 1 的描述')
          await findChip(page, '镜头 1 的描述')
        } else {
          await userEvent.upload(within(page).getByLabelText('选择替换图片'), imageFile())
          await within(page).findByRole('status')
        }
        await userEvent.click((await cardOf(editableJob)).card)
        expect(player(page)).toBeVisible()

        await act(async () => {
          release()
        })

        await waitFor(() => expect(files.writes).toHaveLength(1), { timeout: 3000 })
        const saved = files.snapshot().shots[0]
        if (mode === '新增') {
          expect(saved?.image_urls).toHaveLength(4)
          expect(saved?.image_urls[3]).toContain('/mock-oss/')
          expect(saved?.prompt.timeline[0]?.image_indexes).toEqual([4, 2, 1])
        } else {
          expect(saved?.image_urls).toHaveLength(3)
          expect(saved?.image_urls[0]).toContain('/mock-oss/')
          expect(saved?.prompt).toEqual(document.shots[0]?.prompt)
          expect(await screen.findByText('已替换第 1 帧')).toBeVisible()
        }
        expect(player(page)).toBeVisible()
        expect(within(page).queryByRole('group', { name: '当前帧图片' })).not.toBeInTheDocument()
      },
    )

    it('新增上传期间选中素材片后上传失败：失败留在原段的 chip 上，舞台接着放视频，点开 chip 能重试', async () => {
      const files = provide()
      serveTakes([editableJob])
      const release = delayedUpload(503)
      await renderReader('/?shot=1&content=scene:1&frame=1')
      const page = await screen.findByRole('region', { name: '镜头组 1' })
      pasteImage(page, '镜头 1 的描述')
      await findChip(page, '镜头 1 的描述')
      await userEvent.click((await cardOf(editableJob)).card)

      await act(async () => {
        release()
      })

      await within(editorOf(page, '镜头 1 的描述')).findByRole('img', { name: '上传失败' })
      expect(player(page)).toBeVisible()
      expect(files.writes).toEqual([])

      server.use(http.put('*/mock-oss/:uploadId', () => new HttpResponse(null, { status: 200 })))
      await retryChip(page, '镜头 1 的描述')
      await waitFor(() => expect(files.snapshot().shots[0]?.image_urls).toHaveLength(4), {
        timeout: 3000,
      })
      expect(files.snapshot().shots[0]?.prompt.timeline[0]?.image_indexes).toEqual([4, 2, 1])
    })
  })
})
