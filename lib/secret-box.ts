/**
 * Encrypts a credential the app must keep in its database, so the database
 * alone isn't enough to use it. The key lives only in the app's settings
 * (TOKEN_ENCRYPTION_KEY), never in the database.
 */
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto"

const PREFIX = "enc:v1:"
const MIN_KEY_LENGTH = 32

/** The key, or null when none is set. A short one is refused, not used. */
function encryptionKey(): Buffer | null {
  const secret = process.env.TOKEN_ENCRYPTION_KEY?.trim()
  if (!secret) return null
  if (secret.length < MIN_KEY_LENGTH)
    throw new Error(
      `TOKEN_ENCRYPTION_KEY must be at least ${MIN_KEY_LENGTH} characters`
    )
  return createHash("sha256").update(secret).digest()
}

export function canSeal(): boolean {
  return encryptionKey() !== null
}

export function isSealed(value: string): boolean {
  return value.startsWith(PREFIX)
}

/** Encrypt `value`; `name` ties it to its row, so rows can't be swapped. */
export function seal(name: string, value: string): string {
  const key = encryptionKey()
  if (!key) throw new Error("TOKEN_ENCRYPTION_KEY is not set")
  const iv = randomBytes(12)
  const cipher = createCipheriv("aes-256-gcm", key, iv)
  cipher.setAAD(Buffer.from(name))
  const body = Buffer.concat([cipher.update(value, "utf8"), cipher.final()])
  return (
    PREFIX +
    [iv, cipher.getAuthTag(), body]
      .map((b) => b.toString("base64url"))
      .join(".")
  )
}

/** The value back. One saved before encryption was set up is returned as is. */
export function unseal(name: string, stored: string): string {
  if (!isSealed(stored)) return stored
  const key = encryptionKey()
  if (!key) throw new Error("TOKEN_ENCRYPTION_KEY is not set")
  const [iv, tag, body] = stored
    .slice(PREFIX.length)
    .split(".")
    .map((part) => Buffer.from(part, "base64url"))
  const decipher = createDecipheriv("aes-256-gcm", key, iv, {
    authTagLength: 16,
  })
  decipher.setAAD(Buffer.from(name))
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(body), decipher.final()]).toString(
    "utf8"
  )
}
