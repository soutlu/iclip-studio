export const cardOpenerProps = (cardId: string) => ({ 'data-open-card': cardId })

/** 这张卡在墙上的封面；卡片没有渲染出来时是 null。 */
export const cardMediaOf = (cardId: string): HTMLElement | null =>
  document
    .querySelector(`[data-open-card="${cardId}"]`)
    ?.closest<HTMLElement>('.library-card-media') ?? null

export const focusCardOpener = (root: HTMLElement | null, cardId: string): boolean => {
  const button = root?.querySelector<HTMLElement>(`[data-open-card="${cardId}"]`)
  button?.focus()
  return button != null
}
