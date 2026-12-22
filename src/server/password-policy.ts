import { createHash } from 'node:crypto'
import { NEW_PASSWORD_MIN, PASSWORD_MAX, passwordLength } from '../password-limits'
import commonPasswordHashes from './common-password-hashes.json'

// SHA-256 fingerprints of the entries of 15+ characters from SecLists' NCSC list.
const common = new Set(commonPasswordHashes)
const normalize = (value: string) => value.normalize('NFKC').trim().toLowerCase()

export function newPasswordError(password: string, account: { email: string; name: string }): string | null {
  if (!password.isWellFormed()) return 'Пароль содержит некорректный символ'
  const length = passwordLength(password)
  if (length < NEW_PASSWORD_MIN) return `Используйте минимум ${NEW_PASSWORD_MIN} символов`
  if (length > PASSWORD_MAX) return `Используйте не более ${PASSWORD_MAX} символов`

  const normalized = normalize(password)
  const fingerprint = createHash('sha256').update(normalized).digest('hex')
  const accountValues = [account.email, account.email.split('@')[0], account.name].map(normalize).filter(Boolean)
  const pattern = /^(.{1,5})\1{2,}$/u
  if (!normalized || common.has(fingerprint) || accountValues.includes(normalized) || pattern.test(normalized)) {
    return 'Этот пароль легко угадать. Выберите другой пароль или длинную парольную фразу'
  }
  return null
}
