import { useState } from 'react'
import {
  addColors,
  MAX_COLOR_CHARS,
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

// 颜色名里可以有空格
const splitColors = (raw: string): string[] =>
  raw
    .split(/[,，;；、]/)
    .map((color) => color.trim())
    .filter((color) => color !== '')

// 只有一个颜色时直接选上
const onlyColorOf = ({ colors }: StyleInfo): readonly string[] =>
  colors?.length === 1 ? colors.map(({ color }) => color) : []

const FULL = `商品按颜色计，最多 ${MAX_PRODUCTS} 个`

type StyleSelectionOptions = {
  styles: readonly StyleForm[]
  catalog: StyleCatalog
  onChange: (update: (form: TaskForm) => Partial<TaskForm>) => void
  /** 选好款之后调。 */
  onPicked: () => void
}

/**
 * 正在看哪一款、是不是在选款，以及款号、颜色输入框里的字。输入的款号先查过才加入：一次多个时查到的都加入，
 * 查不到的留在输入框里并说明原因。换一款时先查到的那一个顶替当前款的位置。填写的颜色不用查，直接加到当前款。
 */
export function useStyleSelection({ catalog, onChange, onPicked, styles }: StyleSelectionOptions) {
  const [at, setAt] = useState(() => ({
    picking: false,
    styleNo: styles[0]?.styleNo ?? null,
  }))
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [colorText, setColorText] = useState('')
  const [colorError, setColorError] = useState<string | null>(null)
  const current = styles.find((style) => style.styleNo === at.styleNo) ?? null
  const picking = at.picking || current === null
  const canGoBack = picking && styles.length > 0 && !busy

  const typeColor = (next: string) => {
    setColorText(next)
    setColorError(null)
  }

  /** 把填写的颜色加到当前款，返回加入后的各款；加不进去时说明原因，返回 null。 */
  const takeColors = (): readonly StyleForm[] | null => {
    const names = splitColors(colorText)
    if (current === null || names.length === 0) return styles
    if (names.some((name) => name.length > MAX_COLOR_CHARS)) {
      setColorError(`一个颜色最多 ${MAX_COLOR_CHARS} 个字`)
      return null
    }
    const order = (catalog.infoOf(current.styleNo).colors ?? []).map(({ color }) => color)
    const added = addColors(current, names, order)
    const withAdded = (products: readonly StyleForm[]) =>
      products.map((style) => (style.styleNo === added.styleNo ? added : style))
    if (productCountOf(withAdded(styles)) > MAX_PRODUCTS) {
      setColorError(FULL)
      return null
    }
    onChange(({ products }) => ({ products: withAdded(products) }))
    typeColor('')
    return withAdded(styles)
  }

  const show = (styleNo: string | null, picks = false) => {
    setAt({ picking: picks, styleNo })
    setText('')
    setError(null)
    typeColor('')
  }

  /** 离开当前款：没按回车的颜色先加上，加不进去时留在原处。 */
  const leaveFor = (styleNo: string | null, picks = false) => {
    if (takeColors() !== null) show(styleNo, picks)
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
      setError(FULL)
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
    colorError,
    colorText,
    current,
    error,
    picking,
    text,
    /** 收起选款，回到当前款（正在加新的一款时回到第一款）。 */
    back: () => show(current?.styleNo ?? styles[0]?.styleNo ?? null),
    pickNew: () => leaveFor(null, true),
    pickOther: () => leaveFor(current?.styleNo ?? null, true),
    remove: (styleNo: string) => {
      const index = styles.findIndex((style) => style.styleNo === styleNo)
      const rest = styles.filter((style) => style.styleNo !== styleNo)
      onChange(({ products }) => ({
        products: products.filter((style) => style.styleNo !== styleNo),
      }))
      show(rest[Math.max(0, index - 1)]?.styleNo ?? null)
    },
    show: (styleNo: string) => leaveFor(styleNo),
    take,
    takeColors,
    type: (next: string) => {
      setText(next)
      setError(null)
    },
    typeColor,
  }
}

export type StyleSelection = ReturnType<typeof useStyleSelection>
