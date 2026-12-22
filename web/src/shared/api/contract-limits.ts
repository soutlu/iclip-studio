import { z } from 'zod'

const boundOf = (field: z.core.$ZodType, bound: 'maximum' | 'minimum'): number => {
  let inner = field
  while (
    inner instanceof z.ZodOptional ||
    inner instanceof z.ZodNullable ||
    inner instanceof z.ZodDefault
  ) {
    inner = inner.unwrap()
  }
  const value = inner._zod.bag[bound]
  // 没写范围的整数字段，zod 会自带安全整数的边界
  if (typeof value !== 'number' || Math.abs(value) === Number.MAX_SAFE_INTEGER)
    throw new Error(`接口合同里这个字段没有 ${bound} 约束`)
  return value
}

/**
 * 接口合同里一个字段的上限：文字是字数，数组是条数，数字是最大值。`field` 取自生成的 zod 模型，可以带着
 * nullish 与默认值；合同没写上限时抛错。
 */
export const maxOf = (field: z.core.$ZodType): number => boundOf(field, 'maximum')

/** 接口合同里一个数字字段的最小值；合同没写时抛错。 */
export const minOf = (field: z.core.$ZodType): number => boundOf(field, 'minimum')
