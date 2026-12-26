import { eq } from "drizzle-orm"
import { db } from "../db"
import { integrationTokens } from "../schema"
import { canSeal, isSealed, seal, unseal } from "../secret-box"
import type { AlertEmail } from "./parse"

const TOKEN_URL =
  "https://login.microsoftonline.com/consumers/oauth2/v2.0/token"
const SCOPE = "https://graph.microsoft.com/Mail.Read offline_access"
const TOKEN_NAME = "outlook_refresh_token"
// Not a secret: the public client registered for this app
export const DEFAULT_CLIENT_ID = "2312b33c-bbaf-471b-b336-1a1d4da91e9f"
// Payment Alert senders; anything else in the inbox is never fetched
const ALERT_SENDER_DOMAINS = ["ocbc.com", "uobgroup.com", "trustbank.sg"]

export class OutlookAuthError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "OutlookAuthError"
  }
}

export type InboxEmail = AlertEmail & {
  id: string
  receivedAt: string
}

/**
 * Store the refresh token, encrypted once TOKEN_ENCRYPTION_KEY is set: it
 * can read the whole mailbox, so the database alone must not give it away.
 */
export async function saveRefreshToken(token: string): Promise<void> {
  const value = canSeal() ? seal(TOKEN_NAME, token) : token
  const updated_at = new Date().toISOString()
  await db
    .insert(integrationTokens)
    .values({ name: TOKEN_NAME, value, updated_at })
    .onConflictDoUpdate({
      target: integrationTokens.name,
      set: { value, updated_at },
    })
}

/**
 * A Graph access token from the stored refresh token. Microsoft may hand
 * back a new refresh token; it replaces the stored one.
 */
async function accessToken(): Promise<string> {
  const [row] = await db
    .select()
    .from(integrationTokens)
    .where(eq(integrationTokens.name, TOKEN_NAME))
  if (!row) throw new OutlookAuthError("Outlook is not signed in")

  // A key that is set wrongly fails here, before Microsoft hands out a new
  // token that couldn't be saved
  let encrypts: boolean
  let refreshToken: string
  try {
    encrypts = canSeal()
    refreshToken = unseal(TOKEN_NAME, row.value)
  } catch {
    throw new OutlookAuthError(
      "The Outlook sign-in can't be unlocked: TOKEN_ENCRYPTION_KEY is missing, too short or has changed"
    )
  }

  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      client_id: process.env.OUTLOOK_CLIENT_ID?.trim() || DEFAULT_CLIENT_ID,
      refresh_token: refreshToken,
      scope: SCOPE,
    }),
  })
  const token = (await res.json()) as {
    access_token?: string
    refresh_token?: string
    error?: string
  }
  if (!token.access_token) {
    throw new OutlookAuthError(
      `Outlook sign-in failed: ${token.error ?? res.status}`
    )
  }
  // Also saves the first time a key is set, which encrypts the old value
  const latest = token.refresh_token ?? refreshToken
  if (latest !== refreshToken || (encrypts && !isSealed(row.value)))
    await saveRefreshToken(latest)
  return token.access_token
}

type GraphMessage = {
  id: string
  receivedDateTime: string
  from?: { emailAddress?: { address?: string } }
}

const MESSAGES_URL = "https://graph.microsoft.com/v1.0/me/messages"

function graphGet(url: string, token: string): Promise<Response> {
  return fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
      Prefer: 'outlook.body-content-type="text"',
    },
  })
}

function isAlertSender(address: string): boolean {
  const domain = address.toLowerCase().split("@")[1] ?? ""
  return ALERT_SENDER_DOMAINS.some(
    (d) => domain === d || domain.endsWith(`.${d}`)
  )
}

/**
 * Bank emails received at or after `since`, oldest first. Only the sender
 * and time of each email are listed; the subject and text are fetched for
 * bank emails alone, so nobody else's mail is ever opened. Ones that
 * `alreadyRead` names aren't opened again: they come back empty.
 */
export async function fetchAlertEmails(
  since: Date,
  alreadyRead: (ids: string[]) => Promise<Set<string>> = async () => new Set()
): Promise<InboxEmail[]> {
  const token = await accessToken()
  const params = new URLSearchParams({
    $filter: `receivedDateTime ge ${since.toISOString()}`,
    $orderby: "receivedDateTime asc",
    $select: "id,receivedDateTime,from",
    $top: "100",
  })
  let url: string | undefined = `${MESSAGES_URL}?${params}`
  const emails: InboxEmail[] = []

  while (url) {
    const res = await graphGet(url, token)
    if (!res.ok) throw new Error(`Outlook returned ${res.status}`)
    const page = (await res.json()) as {
      value: GraphMessage[]
      "@odata.nextLink"?: string
    }
    for (const message of page.value) {
      const from = message.from?.emailAddress?.address ?? ""
      if (!isAlertSender(from)) continue
      emails.push({
        id: message.id,
        receivedAt: message.receivedDateTime,
        from,
        subject: "",
        body: "",
      })
    }
    url = page["@odata.nextLink"]
  }

  const read = await alreadyRead(emails.map((email) => email.id))
  const gone = new Set<string>()
  // One at a time: only a few are new each night, and Outlook limits how
  // many requests a mailbox takes at once
  for (const email of emails) {
    if (read.has(email.id)) continue
    const res = await graphGet(
      `${MESSAGES_URL}/${encodeURIComponent(email.id)}?$select=subject,body`,
      token
    )
    if (res.status === 404) {
      gone.add(email.id) // deleted or moved since it was listed
      continue
    }
    if (!res.ok) throw new Error(`Outlook returned ${res.status}`)
    const message = (await res.json()) as {
      subject: string | null
      body?: { content?: string }
    }
    email.subject = message.subject ?? ""
    email.body = message.body?.content ?? ""
  }
  return emails.filter((email) => !gone.has(email.id))
}
