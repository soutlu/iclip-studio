import { useState } from 'react'
import {
  ANY_COLOR,
  MAX_PRODUCTS,
  newStyle,
  normalizeStyleNo,
  productCountOf,
  type StyleForm,
  type TaskForm,
} from '../task-form'
import type { StyleCatalog, StyleInfo } from './style-catalog'

const splitStyleNos = (raw: string): string[] => [
  ...new Set(
    raw
      .split(/[\s,，;；、]+/)
      .map(normalizeStyleNo)
      .filter((styleNo) => styleNo !== ''),
  ),
]

// 只有一种选法时直接选上
const onlyColorOf = ({ colors }: StyleInfo): readonly string[] =>
  colors === null || colors.length > 1 ? [] : [colors[0]?.color ?? ANY_COLOR]

type StyleSelectionOptions = {
  styles: readonly StyleForm[]
  catalog: StyleCatalog
  onChange: (update: (form: TaskForm) => Partial<TaskForm>) => void
  /** 选好款之后调。 */
  onPicked: () => void
}

/**
 * 正在看哪一款、是不是在选款，以及款号输入框里的字。输入的款号先查过才加入：一次多个时查到的都加入，
 * 查不到的留在输入框里并说明原因。换一款时先查到的那一个顶替当前款的位置。
 */
export function useStyleSelection({ catalog, onChange, onPicked, styles }: StyleSelectionOptions) {
  const [at, setAt] = useState(() => ({
    picking: false,
    styleNo: styles[0]?.styleNo ?? null,
  }))
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const current = styles.find((style) => style.styleNo === at.styleNo) ?? null
  const picking = at.picking || current === null
  const canGoBack = picking && styles.length > 0 && !busy

  const show = (styleNo: string | null, picks = false) => {
    setAt({ picking: picks, styleNo })
    setText('')
    setError(null)
  }

  const take = async (raw: string) => {
    const wanted = splitStyleNos(raw)
    if (wanted.length === 0 || busy) return
    const fresh = wanted.filter((styleNo) => styles.every((style) => style.styleNo !== styleNo))
    if (fresh.length === 0) {
      if (current !== null && wanted.includes(current.styleNo)) show(current.styleNo)
      else setError('这个款号已添加')
      return
    }
    const kept = styles.filter((style) => style !== current)
    if (productCountOf(kept) + fresh.length > MAX_PRODUCTS) {
      setError(`商品按颜色计，最多 ${MAX_PRODUCTS} 个`)
      return
    }
    setBusy(true)
    setError(null)
    const found = await Promise.all(
      fresh.map(async (styleNo) => ({ info: await catalog.lookup(styleNo), styleNo })),
    )
    setBusy(false)
    const added = found
      .filter(({ info }) => info.error === null)
      .map(({ info, styleNo }) => newStyle(styleNo, onlyColorOf(info)))
    const failed = found.filter(({ info }) => info.error !== null)
    const [first, ...others] = added
    if (first !== undefined) {
      onChange(({ products }) => ({
        products:
          current === null
            ? [...products, ...added]
            : [
                ...products.map((style) => (style.styleNo === current.styleNo ? first : style)),
                ...others,
              ],
      }))
    }
    if (failed.length > 0) {
      if (first !== undefined) show(null)
      setText(failed.map(({ styleNo }) => styleNo).join(' '))
      setError([...new Set(failed.map(({ info }) => info.error))].join('；'))
      return
    }
    show(first?.styleNo ?? null)
    onPicked()
  }

  return {
    busy,
    canGoBack,
    current,
    error,
    picking,
    text,
    /** 收起选款，回到当前款（正在加新的一款时回到第一款）。 */
    back: () => show(current?.styleNo ?? styles[0]?.styleNo ?? null),
    pickNew: () => show(null, true),
    pickOther: () => show(current?.styleNo ?? null, true),
    remove: (styleNo: string) => {
      const index = styles.findIndex((style) => style.styleNo === styleNo)
      const rest = styles.filter((style) => style.styleNo !== styleNo)
      onChange(({ products }) => ({
        products: products.filter((style) => style.styleNo !== styleNo),
      }))
      show(rest[Math.max(0, index - 1)]?.styleNo ?? null)
    },
    show: (styleNo: string) => show(styleNo),
    take,
    type: (next: string) => {
      setText(next)
      setError(null)
    },
  }
}

export type StyleSelection = ReturnType<typeof useStyleSelection>
