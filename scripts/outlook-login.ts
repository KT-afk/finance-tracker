/**
 * One-time Outlook sign-in for reading Payment Alert emails.
 * Saves the refresh token, encrypted, in the app's database; it is never
 * printed. Run it on your own computer.
 *
 * Usage:
 *   TURSO_DATABASE_URL=... TURSO_AUTH_TOKEN=... TOKEN_ENCRYPTION_KEY=... \
 *     npm run outlook:login
 *
 * TOKEN_ENCRYPTION_KEY must be the same as the hosted app's.
 */
import {
  DEFAULT_CLIENT_ID,
  saveRefreshToken,
} from "../lib/payment-alerts/outlook"
import { canSeal } from "../lib/secret-box"

const AUTHORITY = "https://login.microsoftonline.com/consumers/oauth2/v2.0"
const SCOPE = "https://graph.microsoft.com/Mail.Read offline_access"

type DeviceCode = {
  device_code: string
  user_code: string
  verification_uri: string
  interval: number
  expires_in: number
  message: string
}

type TokenResponse = {
  refresh_token?: string
  error?: string
  error_description?: string
}

async function post<T>(url: string, form: Record<string, string>): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form),
  })
  return (await res.json()) as T
}

async function main() {
  const clientId = process.env.OUTLOOK_CLIENT_ID?.trim() || DEFAULT_CLIENT_ID
  // Checked before signing in, so a sign-in is never wasted
  if (!process.env.TURSO_DATABASE_URL)
    throw new Error("TURSO_DATABASE_URL is required, to save the sign-in")
  if (!canSeal()) throw new Error("TOKEN_ENCRYPTION_KEY is required")

  const code = await post<DeviceCode>(`${AUTHORITY}/devicecode`, {
    client_id: clientId,
    scope: SCOPE,
  })
  if (!code.device_code) throw new Error(JSON.stringify(code))
  console.log(code.message)

  const deadline = Date.now() + code.expires_in * 1000
  let interval = code.interval * 1000
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, interval))
    const token = await post<TokenResponse>(`${AUTHORITY}/token`, {
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      client_id: clientId,
      device_code: code.device_code,
    })
    if (token.refresh_token) {
      await saveRefreshToken(token.refresh_token)
      console.log("\nSigned in. The app will use this sign-in from now on.")
      return
    }
    if (token.error === "slow_down") interval += 5000
    else if (token.error !== "authorization_pending") {
      throw new Error(token.error_description ?? token.error)
    }
  }
  throw new Error("Sign-in timed out. Run it again.")
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
