const ID_PATTERN = /^[a-z][a-z0-9-]{0,39}$/

export type IdentityValues = { name: string; id: string; description: string }

export type IdentityErrors = { name?: string; id?: string }

/** 校验名称与标识；`checkId` 为 false 时（标识已定）只查名称。值应先去掉首尾空白。 */
export const identityErrorsOf = (
  values: Pick<IdentityValues, 'name' | 'id'>,
  checkId: boolean,
): IdentityErrors => {
  const errors: IdentityErrors = {}
  if (values.name === '') errors.name = '请填写名称'
  if (!checkId) return errors
  if (values.id === '') errors.id = '请填写标识'
  else if (!ID_PATTERN.test(values.id))
    errors.id = '标识以小写字母开头，只能用小写字母、数字和连字符，最多 40 个字符'
  return errors
}
