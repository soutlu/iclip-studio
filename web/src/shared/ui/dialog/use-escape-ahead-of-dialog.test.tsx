import { fireEvent, render } from '@testing-library/react'
import { useLayoutEffect } from 'react'
import { expect, it, vi } from 'vitest'
import { useEscapeAheadOfDialog } from './use-escape-ahead-of-dialog'

function Claim({ onEscape }: { onEscape: () => void }) {
  useEscapeAheadOfDialog(true, onEscape)
  return null
}

it('内容一画出来就接住 Esc，不等浏览器空下来', () => {
  const onEscape = vi.fn()
  // 父组件的布局副作用在内容挂上之后、画出来之前运行，这时按下的 Esc 也要接住
  function Page() {
    useLayoutEffect(() => {
      fireEvent.keyDown(document.body, { key: 'Escape' })
    }, [])
    return <Claim onEscape={onEscape} />
  }
  render(<Page />)
  expect(onEscape).toHaveBeenCalledOnce()
})
