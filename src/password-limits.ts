export const NEW_PASSWORD_MIN = 15
export const PASSWORD_MAX = 128
export const PASSWORD_INPUT_MAX = PASSWORD_MAX * 2

export const passwordLength = (value: string) => Array.from(value).length
