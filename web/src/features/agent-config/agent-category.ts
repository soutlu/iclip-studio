export const CATEGORY_PATTERN = /^[a-z][a-z0-9_-]{0,63}$/

export const CATEGORY_ERROR =
  '分类以小写字母开头，只能用小写字母、数字、下划线和连字符，最多 64 个字符'

/** 不填分类（`null`）时的显示名。 */
export const DEFAULT_CATEGORY_LABEL = '默认（iClip）'

/** 可选的分类：列表里各 Agent 已用到的分类加上当前选中的值，去重后按字母序。 */
export const categoryChoices = (
  agents: readonly { category: string | null }[],
  selected: string | null,
): string[] =>
  [
    ...new Set([
      ...agents.flatMap((agent) => (agent.category === null ? [] : [agent.category])),
      ...(selected === null ? [] : [selected]),
    ]),
  ].sort()
