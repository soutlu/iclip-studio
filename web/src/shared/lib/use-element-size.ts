import { useCallback, useState } from 'react'

/** 元素排版后的宽高，随尺寸变化更新；不受 transform 影响，弹窗带缩放动画打开时量到的也是最终大小。 */
export function useElementSize<T extends HTMLElement>() {
  const [size, setSize] = useState({ height: 0, width: 0 })
  const ref = useCallback((element: T | null) => {
    if (element === null) return
    const measure = () => {
      const { offsetHeight: height, offsetWidth: width } = element
      setSize((previous) =>
        previous.width === width && previous.height === height ? previous : { height, width },
      )
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  return [ref, size] as const
}
