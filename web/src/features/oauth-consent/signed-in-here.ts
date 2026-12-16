const STORAGE_KEY = 'oauth_consent_signed_in_here'

export const rememberSignInHere = (requestId: string): void => {
  try {
    sessionStorage.setItem(STORAGE_KEY, requestId)
  } catch {
    // 忽略浏览器禁用或写满 Web Storage 时抛出的异常。
  }
}

export const signedInHere = (requestId: string): boolean => {
  try {
    return sessionStorage.getItem(STORAGE_KEY) === requestId
  } catch {
    return false
  }
}

export const forgetSignInHere = (): void => {
  try {
    sessionStorage.removeItem(STORAGE_KEY)
  } catch {
    // 同上。
  }
}
