import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { prefersReducedMotion } from '@/shared/lib/reduced-motion'
import { shotIndexAt, type LibraryShot } from '../library-shots'

const ENTER_DELAY_MS = 120
const REST_DELAY_MS = 420
const SEEK_TOLERANCE_SECONDS = 0.04

const savesData = (): boolean =>
  (navigator as { connection?: { saveData?: boolean } }).connection?.saveData === true

/**
 * 卡片悬停划看：鼠标在画面上的横向位置对应整条视频的时刻，移动时跟着换画面，停住片刻后从那里静音播放。
 * 省流量模式下不启用；系统要求减少动态效果时只跟着鼠标换画面，不自动播放。
 */
export function useSkim(seconds: number | null, shots: readonly LibraryShot[]) {
  const [active, setActive] = useState(false)
  const [videoShown, setVideoShown] = useState(false)
  const [index, setIndex] = useState(0)
  const videoRef = useRef<HTMLVideoElement>(null)
  const barsRef = useRef<HTMLSpanElement>(null)
  const positionRef = useRef(0)
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const frameRef = useRef(0)

  useEffect(
    () => () => {
      clearTimeout(timerRef.current)
      cancelAnimationFrame(frameRef.current)
    },
    [],
  )

  const wantedAt = () => positionRef.current * (seconds ?? videoRef.current?.duration ?? Number.NaN)

  const paint = (at: number) => {
    if (!Number.isFinite(at)) return
    shots.forEach((shot, order) => {
      const bar = barsRef.current?.children[order]
      if (!(bar instanceof HTMLElement)) return
      const passed = (at - shot.start) / (shot.end - shot.start)
      bar.style.setProperty('--shot-passed', String(Math.min(1, Math.max(0, passed))))
    })
    setIndex(shotIndexAt(shots, at))
  }

  const seek = () => {
    const video = videoRef.current
    const at = wantedAt()
    if (video === null || video.readyState < 1 || video.seeking || !Number.isFinite(at)) return
    if (Math.abs(video.currentTime - at) > SEEK_TOLERANCE_SECONDS) video.currentTime = at
  }

  const follow = () => {
    const video = videoRef.current
    if (video === null || video.paused) return
    paint(video.currentTime)
    frameRef.current = requestAnimationFrame(follow)
  }

  const playAfterRest = () => {
    clearTimeout(timerRef.current)
    if (prefersReducedMotion()) return
    timerRef.current = setTimeout(() => {
      // 视频还没读到就移开时，浏览器会拒绝这次播放
      void videoRef.current?.play().catch(() => undefined)
    }, REST_DELAY_MS)
  }

  const track = (event: PointerEvent<HTMLElement>) => {
    const box = event.currentTarget.getBoundingClientRect()
    const position = box.width > 0 ? (event.clientX - box.left) / box.width : 0
    positionRef.current = Math.min(0.995, Math.max(0, position))
  }

  return {
    active,
    barsRef,
    handlers: {
      onPointerEnter: (event: PointerEvent<HTMLElement>) => {
        if (event.pointerType !== 'mouse' || savesData()) return
        track(event)
        clearTimeout(timerRef.current)
        timerRef.current = setTimeout(() => {
          setActive(true)
          paint(wantedAt())
          playAfterRest()
        }, ENTER_DELAY_MS)
      },
      onPointerLeave: () => {
        clearTimeout(timerRef.current)
        setActive(false)
        setVideoShown(false)
        setIndex(0)
      },
      onPointerMove: (event: PointerEvent<HTMLElement>) => {
        track(event)
        if (!active) return
        videoRef.current?.pause()
        paint(wantedAt())
        seek()
        playAfterRest()
      },
    },
    /** 鼠标所在或正播到的那一镜。 */
    index,
    videoHandlers: {
      onLoadedMetadata: () => {
        paint(wantedAt())
        seek()
      },
      onPlaying: () => {
        setVideoShown(true)
        cancelAnimationFrame(frameRef.current)
        follow()
      },
      onSeeked: () => {
        setVideoShown(true)
        if (videoRef.current?.paused === true) seek()
      },
    },
    videoRef,
    /** 视频已经有画面，可以盖住封面。 */
    videoShown,
  }
}
