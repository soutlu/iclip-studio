import type { BackgroundTask, Item, PromptContent, Turn, UserMessage } from '@soutlu/cue-sdk'

const isOpener = (item: Item): item is UserMessage =>
  item.type === 'user_message' && item.placement === 'opener'

export const openerOf = (turn: Turn): UserMessage | undefined => turn.items.find(isOpener)

/** 开场消息之后的条目。 */
export const repliesOf = (turn: Turn): Item[] => turn.items.filter((item) => !isOpener(item))

export const sameContent = (a: PromptContent, b: PromptContent): boolean =>
  JSON.stringify(a) === JSON.stringify(b)

/** 转到后台执行的工具调用，按调用编号索引。 */
export type BackgroundTasks = ReadonlyMap<string, BackgroundTask>
