/**
 * What leaves the app or sits in its database: bank text sent to an AI has
 * its long numbers hidden, and the Outlook refresh token is encrypted once
 * a key is set. All values are made up.
 */
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { createRequire } from "node:module"
import { migratedSchemaSql } from "./migrated-schema"
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as {
  DatabaseSync: new (path: string) => { exec(sql: string): void; close(): void }
}

async function main() {
  const tmpDir = mkdtempSync(path.join(tmpdir(), "finance-privacy-test-"))
  const dbPath = path.join(tmpDir, "test.db")
  const seed = new DatabaseSync(dbPath)
  seed.exec(`
    ${migratedSchemaSql()};
    INSERT INTO integration_tokens VALUES ('outlook_refresh_token', 'old-token', 'x');
    INSERT INTO transactions (id, date, description, amount, bank, category, is_corrected, hash, uploaded_at) VALUES
      ('13fd2222-0422-4715-9d98-111111111111', '2026-05-28', 'FAST PAYMENT 7613349700 to MADE UP PERSON', -20, 'ocbc', 'Others', 0, 'h1', 'x');
  `)
  seed.close()
  process.env.FINANCE_DB_PATH = dbPath
  delete process.env.DATABASE_URL
  delete process.env.TURSO_DATABASE_URL
  delete process.env.TURSO_AUTH_TOKEN
  delete process.env.TOKEN_ENCRYPTION_KEY
  const realFetch = globalThis.fetch

  try {
    const { maskNumbers } = await import("../lib/mask-numbers")
    for (const [text, masked] of [
      [
        "COLLECTION/TRANSFER OTHR Interactive Br U12345678.839959",
        "COLLECTION/TRANSFER OTHR Interactive Br U•••.•••",
      ],
      ["LADY'S CARD 5521-0000-1111-2222 ONG", "LADY'S CARD ••• ONG"],
      ["KOREA POST OFFICE 6075815SEJONG KR", "KOREA POST OFFICE •••SEJONG KR"],
      ["COLL Chocfin 408fd3977ac2496bba3", "COLL Chocfin •••"],
      [
        "https://na01.safelinks.protection.outlook.com/?url=http%3A%2F%2Fwww.tada.global%2F&data=05%7C02%7Cme%40example.com SINGAPORE",
        "www.tada.global SINGAPORE",
      ],
      // Names, places, amounts, dates and short numbers stay
      ["7-ELEVEN 24HR SEOUL KR 394,200.", "7-ELEVEN 24HR SEOUL KR 394,200."],
      ["CLK ROASTED D3LI rent sep 2026", "CLK ROASTED D3LI rent sep 2026"],
      [
        "RAILWAY 5.00 USD 1 USD = 1.2820 SGD",
        "RAILWAY 5.00 USD 1 USD = 1.2820 SGD",
      ],
    ])
      assert.equal(maskNumbers(text), masked)

    // The agent's search hides them but keeps the id it needs, and can
    // still find a payment by its number
    const { searchTransactions } =
      await import("../lib/agent/search-transactions")
    const [found] = (await searchTransactions({ text: "7613349700" }))
      .transactions
    assert.equal(found.id, "13fd2222-0422-4715-9d98-111111111111")
    assert.equal(found.bank_text, "FAST PAYMENT ••• to MADE UP PERSON")
    assert.doesNotMatch(found.title + found.display, /76133/)

    // The Outlook token: plain until a key is set, then encrypted by itself
    const { fetchAlertEmails } = await import("../lib/payment-alerts/outlook")
    const { db } = await import("../lib/db")
    const { integrationTokens } = await import("../lib/schema")
    const stored = async () =>
      (await db.select().from(integrationTokens))[0].value
    const sent: string[] = []
    let next: string | undefined
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (String(url).includes("/token")) {
        sent.push((init!.body as URLSearchParams).get("refresh_token")!)
        return Response.json({ access_token: "a", refresh_token: next })
      }
      return Response.json({ value: [] })
    }) as typeof fetch
    const run = () => fetchAlertEmails(new Date("2026-10-01"))

    await run()
    assert.equal(await stored(), "old-token", "no key: unchanged")

    process.env.TOKEN_ENCRYPTION_KEY = "k".repeat(32)
    await run()
    const sealed = await stored()
    assert.match(sealed, /^enc:v1:/)
    assert.doesNotMatch(sealed, /old-token/)
    next = "new-token"
    await run()
    next = undefined
    await run()
    assert.deepEqual(sent, ["old-token", "old-token", "old-token", "new-token"])
    assert.doesNotMatch(await stored(), /new-token/)

    // Wrong, missing or short key: a clear error, and the token is kept
    const kept = await stored()
    for (const key of ["z".repeat(32), "", "short"]) {
      process.env.TOKEN_ENCRYPTION_KEY = key
      await assert.rejects(run(), /can't be unlocked/)
    }
    assert.equal(await stored(), kept)
    assert.equal(sent.length, 4, "nothing sent to Microsoft")
    console.log("statement privacy test passed")
  } finally {
    globalThis.fetch = realFetch
    rmSync(tmpDir, { recursive: true, force: true })
  }
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
