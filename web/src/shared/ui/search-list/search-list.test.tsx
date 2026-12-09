import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it } from 'vitest'
import {
  SearchListInput,
  SearchListOptions,
  SearchListRoot,
  SearchListStatus,
  type SearchListOption,
} from './search-list'

const FRUITS = [
  { id: 'apple', label: '苹果' },
  { id: 'pear', label: '梨' },
  { id: 'tiktok', label: 'TikTok 产品展示' },
]
function Harness(p: {
  disabled?: boolean
  error?: string
  initialValue?: string | null
  options?: readonly SearchListOption[]
  pending?: boolean
}) {
  const [value, setValue] = useState(p.initialValue ?? null)
  const [error, setError] = useState(p.error)
  return (
    <SearchListRoot
      disabled={p.disabled}
      error={error}
      onSelect={setValue}
      options={p.options ?? FRUITS}
      pending={p.pending}
      value={value}
    >
      <SearchListInput label="搜索水果" />
      <SearchListOptions label="水果" />
      <SearchListStatus label="水果" onRetry={() => setError(undefined)} />
    </SearchListRoot>
  )
}
const box = () => screen.getByRole('combobox', { name: '搜索水果' })
const opt = (name: string) => screen.getByRole('option', { name })

describe('SearchList', () => {
  it('键盘循环/首尾跳转、IME/修饰键拦截、鼠标选择、搜索过滤及加载/空态/重试/禁用', async () => {
    const user = userEvent.setup()
    const v1 = render(<Harness initialValue="pear" />)
    const search = box()
    const [first, pear, last] = [opt('苹果'), opt('梨'), opt('TikTok 产品展示')]
    expect(pear).toHaveAttribute('aria-selected', 'true')

    await user.click(search)
    await user.keyboard('{ArrowUp}')
    expect(search).toHaveAttribute('aria-activedescendant', last.id)
    await user.keyboard('{ArrowDown}{End}{Home}')
    expect(search).toHaveAttribute('aria-activedescendant', first.id)
    fireEvent.keyDown(search, { isComposing: true, key: 'Enter' })
    fireEvent.keyDown(search, { ctrlKey: true, key: 'End' })
    expect(first).toHaveAttribute('aria-selected', 'false')

    await user.keyboard('{Enter}')
    expect(first).toHaveAttribute('aria-selected', 'true')
    await user.click(pear)
    expect(pear).toHaveAttribute('aria-selected', 'true')
    expect(search).toHaveFocus()

    await user.type(search, ' tIkToK ')
    expect(screen.getAllByRole('option')).toHaveLength(1)
    await user.type(search, '无')
    expect(search).not.toHaveAttribute('aria-activedescendant')
    expect(screen.getByRole('status')).toHaveTextContent('暂无匹配的水果')
    v1.unmount()

    const v2 = render(<Harness options={[]} pending />)
    expect(screen.getByRole('listbox', { name: '水果' })).toHaveAttribute('aria-busy', 'true')
    v2.rerender(<Harness options={[]} />)
    expect(screen.getByRole('status')).toHaveTextContent('暂无可选水果')
    v2.unmount()

    const v3 = render(<Harness error="无法加载水果" />)
    expect(screen.getByRole('alert')).toHaveTextContent('无法加载水果')
    await user.click(screen.getByRole('button', { name: '重新加载' }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(box()).toHaveFocus()
    v3.unmount()

    render(<Harness disabled />)
    expect(box()).toBeDisabled()
    await user.click(opt('苹果'))
    expect(screen.queryByRole('option', { selected: true })).not.toBeInTheDocument()
  })

  it('分组：相邻同组归在带数量的组标题下，键盘跨组移动与选中照常，搜索后数量随之变化', async () => {
    const user = userEvent.setup()
    render(
      <Harness
        options={[
          { groupName: '水果', id: 'apple', label: '苹果' },
          { groupName: '水果', id: 'pear', label: '梨' },
          { groupName: '蔬菜', id: 'kale', label: '羽衣甘蓝' },
        ]}
      />,
    )
    const fruit = screen.getByRole('group', { name: '水果' })
    const veg = screen.getByRole('group', { name: '蔬菜' })
    expect(within(fruit).getAllByRole('option')).toHaveLength(2)
    expect(fruit).toHaveTextContent(/^水果2/)
    expect(within(veg).getByRole('option', { name: '羽衣甘蓝' })).toBeVisible()

    await user.click(box())
    await user.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}')
    expect(box()).toHaveAttribute('aria-activedescendant', opt('羽衣甘蓝').id)
    await user.keyboard('{ArrowDown}{Enter}')
    expect(opt('苹果')).toHaveAttribute('aria-selected', 'true')

    await user.type(box(), '梨')
    expect(screen.getByRole('group', { name: '水果' })).toHaveTextContent(/^水果1/)
    expect(screen.queryByRole('group', { name: '蔬菜' })).toBeNull()
  })
})
