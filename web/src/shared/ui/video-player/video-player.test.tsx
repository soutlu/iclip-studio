import { act, fireEvent, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWithTooltip } from '@/testing/render'
import { VideoPlayer } from './video-player'

const SRC = 'https://videos.example.test/take.mp4'
const stubPlayback = () => {
  const paused = new WeakMap<HTMLMediaElement, boolean>()
  const p = HTMLMediaElement.prototype
  vi.spyOn(p, 'paused', 'get').mockImplementation(function (this: HTMLMediaElement) {
    return paused.get(this) ?? true
  })
  const play = vi.spyOn(p, 'play').mockImplementation(function (this: HTMLMediaElement) {
    paused.set(this, false)
    this.dispatchEvent(new Event('play'))
    return Promise.resolve()
  })
  vi.spyOn(p, 'pause').mockImplementation(function (this: HTMLMediaElement) {
    if (paused.get(this) === false) {
      paused.set(this, true)
      this.dispatchEvent(new Event('pause'))
    }
  })
  return { play }
}
const prop = (v: HTMLVideoElement, k: string, value: unknown) =>
  Object.defineProperty(v, k, { configurable: true, value })
const loadMeta = (v: HTMLVideoElement) => {
  prop(v, 'duration', 10)
  fireEvent.loadedMetadata(v)
}
const videoOf = () => screen.getByLabelText<HTMLVideoElement>('成片', { selector: 'video' })
const rootOf = () => screen.getByRole('group', { name: '播放器：成片' })
const btn = (name: string) => screen.getByRole('button', { name })
const buffering = () => screen.queryByRole('status', { name: '正在缓冲' })

describe('VideoPlayer', () => {
  let playback: ReturnType<typeof stubPlayback>
  beforeEach(() => {
    playback = stubPlayback()
  })

  it('无原生控件、单击播放、双击/放大传秒数，快捷键仅在聚焦内部生效', async () => {
    const user = userEvent.setup()
    const onExpand = vi.fn()
    renderWithTooltip(
      <>
        <button type="button">别处</button>
        <VideoPlayer label="成片" onExpand={onExpand} src={SRC} />
      </>,
    )
    const video = videoOf()
    expect([video.controls, video.hasAttribute('disablepictureinpicture')]).toEqual([false, true])
    loadMeta(video)

    await user.click(video)
    expect(btn('暂停')).toBeVisible()
    await user.click(video)
    expect(btn('播放')).toBeVisible()

    video.currentTime = 3
    await user.dblClick(video)
    expect([onExpand.mock.lastCall?.[0], video.paused]).toEqual([3, true])
    video.currentTime = 4
    await user.click(btn('放大'))
    expect(onExpand).toHaveBeenLastCalledWith(4)

    const plays = playback.play.mock.calls.length
    act(() => btn('别处').focus())
    expect([fireEvent.keyDown(btn('别处'), { key: ' ' }), playback.play.mock.calls.length]).toEqual(
      [true, plays],
    )

    const root = rootOf()
    video.currentTime = 2
    act(() => root.focus())
    for (const [key, time] of [
      ['ArrowRight', 7],
      ['ArrowLeft', 2],
      ['End', 10],
      ['Home', 0],
    ] as const) {
      expect([fireEvent.keyDown(root, { key }), video.currentTime]).toEqual([false, time])
    }
    expect([fireEvent.keyDown(root, { key: 'm' }), video.muted]).toEqual([false, true])
    expect([
      fireEvent.keyDown(root, { key: ' ' }),
      fireEvent.keyDown(root, { key: 'k' }),
      video.paused,
    ]).toEqual([false, false, true])
    expect(fireEvent.keyDown(root, { key: 'ArrowLeft', metaKey: true })).toBe(true)
    act(() => btn('播放').focus())
    await user.keyboard('{ArrowRight} ')
    expect([video.currentTime, video.paused]).toEqual([5, false])
  })

  it('缓冲态、缓冲分段与加载失败重试恢复进度', async () => {
    const user = userEvent.setup()
    const load = vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(function (
      this: HTMLMediaElement,
    ) {
      prop(this as HTMLVideoElement, 'error', null)
      this.currentTime = 0
      this.dispatchEvent(new Event('emptied'))
    })
    const { unmount } = renderWithTooltip(<VideoPlayer label="成片" src={SRC} />)
    const video = videoOf()
    loadMeta(video)
    await user.click(btn('播放'))
    expect(buffering()).toBeVisible()
    prop(video, 'readyState', HTMLMediaElement.HAVE_ENOUGH_DATA)
    fireEvent.playing(video)
    expect(buffering()).not.toBeInTheDocument()
    prop(video, 'readyState', HTMLMediaElement.HAVE_CURRENT_DATA)
    fireEvent.waiting(video)
    expect(buffering()).toBeVisible()
    await user.click(btn('暂停'))
    expect(buffering()).not.toBeInTheDocument()

    const spans = [
      [0, 2.5],
      [6, 8],
    ] as const
    prop(video, 'buffered', {
      end: (i: number) => spans[i]?.[1],
      length: 2,
      start: (i: number) => spans[i]?.[0],
    })
    fireEvent.progress(video)
    expect(
      screen.getAllByTestId('video-buffered').map((el) => [el.style.left, el.style.width]),
    ).toEqual([
      ['0%', '25%'],
      ['60%', '20%'],
    ])

    video.currentTime = 6
    prop(video, 'error', { code: 2 })
    fireEvent.error(video)
    expect(screen.getByRole('alert')).toHaveTextContent('视频加载失败')
    await user.click(btn('重试'))
    expect(load).toHaveBeenCalledOnce()
    loadMeta(video)
    expect(video.currentTime).toBe(6)
    unmount()

    renderWithTooltip(<VideoPlayer autoPlay label="成片" src={SRC} />)
    fireEvent.loadStart(videoOf())
    expect(buffering()).toBeVisible()
    prop(videoOf(), 'readyState', HTMLMediaElement.HAVE_ENOUGH_DATA)
    fireEvent.canPlayThrough(videoOf())
    expect(buffering()).not.toBeInTheDocument()
  })
})
