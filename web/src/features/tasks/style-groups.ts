/** 同一款的各个颜色归到一起，款按第一次出现的先后排；`position` 是这一项在单里的第几个。 */
export const groupByStyle = <T>(products: readonly T[], styleNoOf: (product: T) => string) => {
  const styles = new Map<string, { product: T; position: number }[]>()
  for (const [position, product] of products.entries()) {
    const styleNo = styleNoOf(product)
    const colors = styles.get(styleNo)
    if (colors === undefined) styles.set(styleNo, [{ position, product }])
    else colors.push({ position, product })
  }
  return [...styles].map(([styleNo, colors]) => ({ colors, styleNo }))
}
