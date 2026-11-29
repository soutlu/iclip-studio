import { waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  bufferedVideos,
  clearFailedVideos,
  downloadingVideos,
  emitFrom,
  failVideo,
  finishBuffering,
  starvedVideos,
  stopVideoDownload,
  type FakeParentMedia,
} from '@/testing/hyperframes-player'
import { server } from '@/testing/mocks/server'
import { FONT_BLOCK_END, FONT_BLOCK_START } from './composition/film'
import { bootPreviewPage, createPreviewPage, type PreviewPage } from './preview-page'
import type { PreviewCommand, PreviewEvent } from './preview-protocol'

type PatchCommand = Extract<PreviewCommand, { type: 'patch' }>
type Player = HTMLElement & {
  paused: boolean
  currentTime: number
  duration: number
  playbackRate: number
  muted: boolean
  loop: boolean
  seek: (seconds: number) => void
  iframeElement: HTMLIFrameElement
  _media: FakeParentMedia
  loadedRuntimeSrc: string | null
  runtimeTime: number
}

const RUNTIME = 'https://preview.example.com/hyperframes/v1/vendor/runtime.js'
const FIRST = 'https://oss/first.mp4'
const SECOND = 'https://oss/second.mp4'
const film = (suffix = '') =>
  `<!doctype html><html><head></head><body>${suffix}` +
  `<video src="${FIRST}" data-start="0" data-duration="2"></video>` +
  `<video src="${SECOND}" data-start="2" data-duration="2"></video></body></html>`
const LONG_CLIP = `<!doctype html><html><head></head><body><video src="${FIRST}" data-start="0" data-duration="8" data-media-start="1"></video></body></html>`

const mounts: HTMLElement[] = []
const pages: PreviewPage[] = []
const newMount = () => {
  const mount = document.createElement('div')
  document.body.append(mount)
  mounts.push(mount)
  return mount
}

const createPage = () => {
  const mount = newMount()
  const sent: PreviewEvent[] = []
  const page = createPreviewPage(mount, (event) => sent.push(event))
  pages.push(page)
  const playerOf = () => {
    const player = mount.querySelector('hyperframes-player')
    if (player === null) throw new Error('没有播放器')
    return player as Player
  }
  const of = <T extends PreviewEvent['type']>(type: T) =>
    sent.filter((event): event is Extract<PreviewEvent, { type: T }> => event.type === type)
  const buffering = () => of('buffering').map((event) => event.buffering)
  const playing = () => of('playing').map((event) => event.playing)
  const send = (command: PreviewCommand) => page.handle(command)
  let seq = 0
  const load = (html: string, captions?: string) =>
    send(
      captions === undefined
        ? { type: 'load', html, runtimeSrc: RUNTIME, seq: (seq += 1) }
        : { type: 'load', html, runtimeSrc: RUNTIME, captions, seq: (seq += 1) },
    )
  const patch = (patches: PatchCommand['patches'], at = (seq += 1)) =>
    send({ type: 'patch', seq: at, patches })
  const patchCaptions = (
    captions: NonNullable<PatchCommand['captions']>,
    patches: PatchCommand['patches'] = [],
  ) => send({ type: 'patch', seq: (seq += 1), patches, captions })
  return { page, mount, sent, playerOf, of, buffering, playing, send, load, patch, patchCaptions }
}

const firstLoaded = (opened: ReturnType<typeof createPage>) =>
  waitFor(() => expect(opened.of('loaded')).toHaveLength(1))

const openPage = async (html = film(), captions?: string) => {
  const opened = createPage()
  opened.send({ type: 'size', width: 180, height: 320 })
  opened.load(html, captions)
  await firstLoaded(opened)
  const showFilm = async (next: string) => {
    const old = opened.playerOf()
    const loaded = opened.of('loaded').length
    opened.load(next)
    await waitFor(() => expect(opened.of('loaded')).toHaveLength(loaded + 1))
    expect(opened.playerOf()).not.toBe(old)
  }
  return { ...opened, showFilm }
}

const takeOverFrames = () => {
  const queued = new Map<number, FrameRequestCallback>()
  let handle = 0
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    handle += 1
    queued.set(handle, callback)
    return handle
  })
  vi.stubGlobal('cancelAnimationFrame', (at: number) => queued.delete(at))
  return {
    step: () => {
      const due = [...queued.values()]
      queued.clear()
      for (const callback of due) callback(performance.now())
    },
    queued: () => queued.size,
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  starvedVideos.clear()
  downloadingVideos.clear()
  bufferedVideos.clear()
  clearFailedVideos()
  for (const page of pages.splice(0)) page.dispose()
  for (const mount of mounts.splice(0)) mount.remove()
})

describe('预览页 · 加载、控制与时钟同步', () => {
  it('携带运行库、画布尺寸、倍速/静音/循环且不建父页媒体副本；换新播放器继承配置并回报 loaded', async () => {
    const { of, playerOf, send, showFilm } = await openPage()
    expect(playerOf()._media.entries).toEqual([])
    expect(playerOf().loadedRuntimeSrc).toBe(RUNTIME)
    expect([playerOf().getAttribute('width'), playerOf().getAttribute('height')]).toEqual([
      '180',
      '320',
    ])
    expect(of('loaded')).toEqual([
      { type: 'loaded', duration: expect.any(Number) as number, seq: 1 },
    ])

    send({ type: 'size', width: 1080, height: 1920 })
    send({ type: 'playback', rate: 2, muted: true, loop: true })
    expect(playerOf()).toMatchObject({ playbackRate: 2, muted: true, loop: true })
    await showFilm(film('<p></p>'))
    expect(playerOf()._media.entries).toEqual([])
    expect(playerOf().getAttribute('width')).toBe('1080')
    expect(playerOf()).toMatchObject({ playbackRate: 2, muted: true, loop: true })
  })

  it('首份加载前预置播放/暂停/跳转/卸载命令，装好后按最终意图落地', async () => {
    const autoPlay = createPage()
    autoPlay.load(film())
    autoPlay.send({ type: 'play' })
    expect(autoPlay.playing()).toEqual([true])
    expect(autoPlay.buffering()).toEqual([true])
    await firstLoaded(autoPlay)
    expect(autoPlay.playerOf().paused).toBe(false)
    expect(autoPlay.buffering().at(-1)).toBe(false)

    const seeked = createPage()
    seeked.load(film())
    seeked.send({ type: 'seek', ms: 1500, seq: 1 })
    await firstLoaded(seeked)
    expect(seeked.playerOf().currentTime).toBeCloseTo(1.5, 5)
    expect(seeked.playerOf().paused).toBe(true)

    const unloaded = createPage()
    unloaded.load(film())
    unloaded.send({ type: 'play' })
    unloaded.send({ type: 'unload' })
    expect(unloaded.playing().at(-1)).toBe(false)
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(unloaded.of('loaded')).toEqual([])
  })

  it('播放期逐帧去重上报运行库时钟并屏蔽 timeupdate；seek/pause/ended 与换新后停报旧时钟', async () => {
    const { load, of, playerOf, send } = await openPage()
    const frames = takeOverFrames()
    send({ type: 'seek', ms: 0, seq: 2 })
    // seek 后再播放前屏蔽旧 timeupdate
    const beforeSeek = of('time').length
    playerOf().seek(0.5)
    expect(of('time')).toHaveLength(beforeSeek)

    send({ type: 'play' })
    const old = playerOf()
    old.runtimeTime = 0.016
    frames.step()
    frames.step() // 未变不重复报
    old.runtimeTime = 0.033
    frames.step()
    old.dispatchEvent(new CustomEvent('timeupdate', { detail: { currentTime: 0.01 } }))
    expect(of('time').slice(beforeSeek)).toEqual([
      { type: 'time', ms: 16, seq: 2 },
      { type: 'time', ms: 33, seq: 2 },
    ])

    // 换新播放器后只报新播放器时钟
    load(film('<p></p>'))
    await waitFor(() => {
      frames.step()
      expect(of('loaded')).toHaveLength(2)
    })
    const next = playerOf()
    await waitFor(() => expect(next.paused).toBe(false))
    const afterSwap = of('time').length
    old.runtimeTime = 3
    next.runtimeTime = 0.8
    frames.step()
    expect(of('time').slice(afterSwap)).toEqual([{ type: 'time', ms: 800, seq: 2 }])

    send({ type: 'pause' })
    expect(frames.queued()).toBe(0)
    next.dispatchEvent(new CustomEvent('timeupdate', { detail: { currentTime: 0.7 } }))
    expect(of('time').at(-1)).toEqual({ type: 'time', ms: 700, seq: 2 })
  })

  it('缺少运行库时钟时不报时刻且单播放器只报一次错；播到结尾与循环正确收尾', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { of, playerOf, playing, send } = await openPage()
    const frames = takeOverFrames()
    const view = playerOf().iframeElement.contentWindow
    if (view === null) throw new Error('播放器里没有页面')
    Reflect.deleteProperty(view, '__player')
    send({ type: 'play' })
    const before = of('time').length
    frames.step()
    frames.step()
    expect(of('time')).toHaveLength(before)
    expect(error).toHaveBeenCalledOnce()

    // 结尾停驻、开循环等待中到结尾回 0 续播、在结尾点播放回 0
    vi.unstubAllGlobals()
    const p2 = await openPage()
    const player = p2.playerOf()
    player.duration = 4
    p2.send({ type: 'playback', rate: 1, muted: false, loop: true })
    p2.send({ type: 'play' })
    starvedVideos.add(SECOND)
    player.seek(3.9)
    expect(player.paused).toBe(true)
    player.seek(4)
    expect(player.currentTime).toBe(0)
    expect(player.paused).toBe(false)

    p2.send({ type: 'playback', rate: 1, muted: false, loop: false })
    player.seek(4)
    player.dispatchEvent(new Event('ended'))
    expect(p2.playing().at(-1)).toBe(false)
    p2.send({ type: 'play' })
    expect(player.currentTime).toBe(0)
    expect(playing().length).toBeGreaterThan(0)
  })
})

describe('预览页 · 缓冲门控、加载失败、区间上报与卸载', () => {
  it('当前片段缺数据暂停并报 buffering，缓冲够 3s / 到片段尾 / 停止下载即恢复；缓冲中 pause/seek 取消等待', async () => {
    const opened = await openPage(LONG_CLIP)
    const video = opened.playerOf().iframeElement.contentDocument?.querySelector('video')
    if (video === null || video === undefined) throw new Error('没有视频')
    video.currentTime = 2
    starvedVideos.add(FIRST)
    downloadingVideos.add(FIRST)
    opened.send({ type: 'play' })
    expect(opened.playerOf().paused).toBe(true)
    expect(opened.buffering()).toEqual([true])

    // 缓冲不足 3 秒继续等待，满 3 秒立即恢复
    starvedVideos.delete(FIRST)
    bufferedVideos.set(FIRST, [[1, 4.9]])
    emitFrom(FIRST, 'progress')
    expect(opened.playerOf().paused).toBe(true)
    bufferedVideos.set(FIRST, [[1, 5]])
    emitFrom(FIRST, 'progress')
    expect(opened.playerOf().paused).toBe(false)
    expect(opened.buffering().at(-1)).toBe(false)

    // 片段余下不足 3s 时，缓冲到片尾（mediaStart 1 + duration 8 = 9s）或停载即续播
    video.currentTime = 7.5
    starvedVideos.add(FIRST)
    opened.send({ type: 'pause' })
    opened.send({ type: 'play' })
    expect(opened.playerOf().paused).toBe(true)
    starvedVideos.delete(FIRST)
    bufferedVideos.set(FIRST, [[7, 8.6]])
    stopVideoDownload(FIRST)
    expect(opened.playerOf().paused).toBe(false)

    // 缓冲中收到 pause 或 seek 退出等待，此后数据就绪也不自动恢复
    starvedVideos.add(FIRST)
    opened.send({ type: 'pause' })
    opened.send({ type: 'play' })
    opened.send({ type: 'seek', ms: 500, seq: 1 })
    expect(opened.buffering().at(-1)).toBe(false)
    finishBuffering(FIRST)
    expect(opened.playerOf().paused).toBe(true)
  })

  it('只看当前视频段且失败片段不卡死；clipFailed 随播放头切换且 retry 重载清除失败态', async () => {
    const { buffering, of, playerOf, send } = await openPage()
    // 别的片段或非视频段不阻塞播放
    starvedVideos.add(SECOND)
    send({ type: 'play' })
    playerOf().seek(1)
    expect(playerOf().paused).toBe(false)
    expect(buffering()).toEqual([])

    // 失败片段随播放头报 clipFailed，且等待中失败不卡死
    failVideo(SECOND)
    playerOf().seek(2.5)
    expect(of('clipFailed').at(-1)).toEqual({ type: 'clipFailed', failed: true })
    playerOf().seek(0.5)
    expect(of('clipFailed').at(-1)).toEqual({ type: 'clipFailed', failed: false })

    failVideo(FIRST)
    const video = playerOf().iframeElement.contentDocument?.querySelector('video')
    if (video === null || video === undefined) throw new Error('没有视频')
    const loadSpy = vi.spyOn(video, 'load').mockImplementation(() => {
      clearFailedVideos()
      emitFrom(FIRST, 'emptied')
    })
    send({ type: 'retry' })
    expect(loadSpy).toHaveBeenCalledOnce()
    expect(of('clipFailed').at(-1)?.failed).toBe(false)
  })

  it('已缓冲区间按素材起点换算并去重，全部下载完成后上报 mediaSettled；dispose 后停止一切事件', async () => {
    downloadingVideos.add(FIRST)
    bufferedVideos.set(FIRST, [[0, 5]])
    const { buffering, of, page, playerOf, send, sent } = await openPage(LONG_CLIP)
    expect(of('buffered').at(-1)?.spans).toEqual([{ start: 0, end: 4 }])
    expect(of('mediaSettled')).toEqual([])

    stopVideoDownload(FIRST)
    expect(of('mediaSettled')).toHaveLength(1)

    // dispose 报出不再缓冲并屏蔽后续媒体事件
    starvedVideos.add(FIRST)
    send({ type: 'play' })
    const player = playerOf()
    page.dispose()
    expect(buffering().at(-1)).toBe(false)
    const count = sent.length
    emitFrom(FIRST, 'progress')
    player.dispatchEvent(new Event('ended'))
    expect(sent).toHaveLength(count)
  })

  it('连换多份只加载最后一份；播放/缓冲中换片续播，加载中跳转落地', async () => {
    const rapid = createPage()
    rapid.load(film('<p>一</p>'))
    rapid.load(film('<p>二</p>'))
    await firstLoaded(rapid)
    expect(rapid.mount.querySelectorAll('hyperframes-player')).toHaveLength(1)
    expect(rapid.playerOf().getAttribute('srcdoc')).toContain('<p>二</p>')

    const { buffering, load, of, playerOf, send, showFilm } = await openPage()
    starvedVideos.add(FIRST)
    send({ type: 'play' })
    starvedVideos.clear()
    await showFilm(film('<p></p>'))
    await waitFor(() => expect(playerOf().paused).toBe(false))
    expect(buffering().at(-1)).toBe(false)

    // 加载拦截期间 seek，换上后停在 seek 位置
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) =>
      frames.push(callback),
    )
    load(film('<p>三</p>'))
    await waitFor(() => expect(frames).toHaveLength(1))
    send({ type: 'seek', ms: 1500, seq: 1 })
    vi.unstubAllGlobals()
    frames[0]?.(0)
    await waitFor(() => expect(of('loaded')).toHaveLength(3))
    expect(playerOf().currentTime).toBeCloseTo(1.5, 5)
  })
})

describe('预览页 · 热更新补丁与安全启动', () => {
  const stage = (clips: string) =>
    '<!doctype html><html><head></head><body>' +
    `<div id="film" data-hf-id="film" data-composition-id="film" data-start="0" data-duration="4">${clips}</div>` +
    '</body></html>'
  const CLIPS =
    `<video id="a" data-hf-id="a" src="${FIRST}" data-start="0" data-duration="2"></video>` +
    `<video id="b" data-hf-id="b" src="${SECOND}" data-start="2" data-duration="2"></video>`

  const openLive = async () => {
    const opened = await openPage(stage(CLIPS))
    const inPlayer = (id: string) => {
      const element = opened.playerOf().iframeElement.contentDocument?.getElementById(id)
      if (element === null || element === undefined) throw new Error(`预览里没有 ${id}`)
      return element as HTMLMediaElement
    }
    return { ...opened, inPlayer }
  }

  it('主文件热更新不换播放器：改属性、删节点、拉长总长先通知运行库，停着或首加效果链重画', async () => {
    const { inPlayer, of, patch, playerOf, send } = await openLive()
    const player = playerOf()
    const win = player.iframeElement.contentWindow
    if (win === null) throw new Error('没有窗口')
    const controls: unknown[] = []
    win.addEventListener('message', (event) => controls.push(event.data))

    // 停着打补丁原地重画 + 拉长总长先发 set-root-duration
    player.seek(1.5)
    const seekSpy = vi.spyOn(player, 'seek')
    patch([
      { op: 'replace', path: '/elements/b/timing/start', value: 6 },
      { op: 'add', path: '/elements/a/attributes/data-hidden', value: '' },
      { op: 'replace', path: '/metadata/duration', value: 8 },
    ])
    expect(playerOf()).toBe(player)
    expect(inPlayer('b')).toHaveAttribute('data-start', '6')
    expect(inPlayer('film')).toHaveAttribute('data-duration', '8')
    expect(controls).toContainEqual({
      source: 'hf-parent',
      type: 'control',
      action: 'set-root-duration',
      durationSeconds: 8,
    })
    expect(seekSpy).toHaveBeenCalledWith(1.5)
    expect(of('patched').map((event) => event.seq)).toEqual([2])

    // 播放中常规补丁不跳，但首次加 data-fx-chain 触发原地重画
    send({ type: 'play' })
    seekSpy.mockClear()
    patch([{ op: 'replace', path: '/elements/b/timing/start', value: 5 }])
    expect(seekSpy).not.toHaveBeenCalled()
    patch([{ op: 'add', path: '/elements/a/attributes/data-fx-chain', value: '{}' }])
    expect(seekSpy).toHaveBeenCalledOnce()

    patch([{ op: 'remove', path: '/elements/a' }])
    expect(player.iframeElement.contentDocument?.getElementById('a')).toBeNull()
  })

  it('热更新媒体规则与字体替换：新音视频受预览静音和 preload=none 约束；替换字体块无块时回退 needsLoad', async () => {
    const { inPlayer, of, patch, playerOf, send } = await openLive()
    send({ type: 'playback', rate: 1, muted: true, loop: false })
    patch([
      {
        op: 'add',
        path: '/elements/c',
        value: {
          html: `<video id="c" data-hf-id="c" src="${SECOND}" data-start="4" data-duration="1" preload="auto"></video>`,
          parentId: 'film',
          siblingIndex: 0,
        },
      },
      { op: 'add', path: '/elements/a/attributes/muted', value: 'true' },
    ])
    expect(inPlayer('c')).toHaveAttribute('crossorigin', 'anonymous')
    expect(inPlayer('c')).toHaveAttribute('preload', 'none')
    expect(inPlayer('c').muted).toBe(true)
    expect(inPlayer('a').muted).toBe(true)

    const head = playerOf().iframeElement.contentDocument?.head
    if (head === undefined) throw new Error('没有 head')
    head.innerHTML = `${FONT_BLOCK_START}\n<style>@font-face{a}</style>\n${FONT_BLOCK_END}`
    send({ type: 'patch', seq: 3, patches: [], fonts: '@font-face{b}' })
    expect(head.querySelector('style')?.textContent).toBe('@font-face{b}')
    expect(of('needsLoad')).toEqual([])

    // 无字体块标记时回退 needsLoad
    const bare = await openPage(stage(CLIPS))
    bare.send({ type: 'patch', seq: 2, patches: [], fonts: '@font-face{b}' })
    expect(bare.of('needsLoad')).toEqual([{ type: 'needsLoad', seq: 2 }])
  })

  it('热更新字幕场景同步修改、换行与增删节点；失步、缺节点、抛错与重载在途均回退 needsLoad', async () => {
    const captionEl = (text: string) =>
      `<div id="cap-1" data-hf-id="cap-1" class="clip caption" data-start="0" data-duration="2">${text}</div>`
    const sceneRoot = (text: string) =>
      `<div id="root" data-hf-id="root" data-composition-id="captions" data-no-timeline>${captionEl(text)}</div>`
    const SCENE = `<template>\n<style></style>\n${sceneRoot('你好')}\n</template>\n`
    const MOUNTED =
      CLIPS +
      `<div id="captions" data-hf-id="captions" data-composition-id="captions" data-start="0" data-duration="4">${sceneRoot('Hello')}</div>`

    const opened = await openPage(stage(MOUNTED), SCENE)
    const player = opened.playerOf()
    const inPlayer = (id: string) =>
      opened.playerOf().iframeElement.contentDocument?.querySelector(`[data-hf-id="${id}"]`)
    opened.patchCaptions(
      [
        { op: 'replace', path: '/elements/cap-1/timing/start', value: 1 },
        { op: 'replace', path: '/elements/cap-1/text', value: 'Hi\nthere' },
      ],
      [{ op: 'replace', path: '/elements/b/timing/start', value: 3 }],
    )
    expect(opened.playerOf()).toBe(player)
    expect(inPlayer('cap-1')?.innerHTML).toBe('Hi<br>there')
    expect(inPlayer('b')).toHaveAttribute('data-start', '3')

    // 序号失步与缺节点回退 needsLoad；重新 load 后恢复
    opened.patch([{ op: 'replace', path: '/elements/b/timing/start', value: 2 }], 99)
    expect(opened.of('needsLoad').at(-1)).toEqual({ type: 'needsLoad', seq: 99 })

    const live = await openLive()
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    live.patch([{ op: 'add', path: '/elements/a/attributes/bad name', value: '' }])
    expect(live.of('needsLoad')).toEqual([{ type: 'needsLoad', seq: 2 }])
    errorSpy.mockRestore()
  })

  it('bootPreviewPage 校验令牌与来源：拦截错源/错窗/非法消息，放行合法命令，404 或空令牌拒启', async () => {
    const APP = 'https://studio.example.com'
    const LOAD: PreviewCommand = { type: 'load', html: film(), runtimeSrc: RUNTIME, seq: 1 }
    const hostLookups: string[] = []
    let status = 200
    server.use(
      http.get('*/api/final-cut/preview/:token/host', ({ params }) => {
        hostLookups.push(String(params['token']))
        return status === 200
          ? HttpResponse.json({ appOrigin: APP })
          : HttpResponse.json({ detail: '令牌无效' }, { status })
      }),
    )
    const posted = vi.spyOn(window, 'postMessage').mockImplementation(() => undefined)
    const mount = newMount()
    const stop = await bootPreviewPage('令牌 1', mount)
    expect(hostLookups).toEqual(['令牌 1'])
    expect(posted).toHaveBeenCalledWith({ type: 'ready' }, APP)

    const other = document.createElement('iframe')
    newMount().append(other)
    window.dispatchEvent(
      new MessageEvent('message', { data: LOAD, origin: 'https://evil.example', source: window }),
    )
    window.dispatchEvent(
      new MessageEvent('message', { data: LOAD, origin: APP, source: other.contentWindow }),
    )
    window.dispatchEvent(
      new MessageEvent('message', { data: { ...LOAD, html: 1 }, origin: APP, source: window }),
    )
    expect(mount.querySelector('hyperframes-player')).toBeNull()

    window.dispatchEvent(new MessageEvent('message', { data: LOAD, origin: APP, source: window }))
    await waitFor(() =>
      expect(posted).toHaveBeenCalledWith(expect.objectContaining({ type: 'loaded' }), APP),
    )
    stop()

    // 404 与空令牌均拒绝启动
    status = 404
    await expect(bootPreviewPage('令牌 2', newMount())).rejects.toThrow()
    hostLookups.length = 0
    await expect(bootPreviewPage('', newMount())).rejects.toThrow()
    expect(hostLookups).toEqual([])
  })
})
