/**
 * Reading the mailbox: only sender and time are listed, and only bank
 * emails not read before are opened. Outlook is faked; values are made up.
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
  const tmpDir = mkdtempSync(path.join(tmpdir(), "finance-outlook-test-"))
  const dbPath = path.join(tmpDir, "test.db")
  const seed = new DatabaseSync(dbPath)
  seed.exec(`
    ${migratedSchemaSql()};
    INSERT INTO integration_tokens VALUES ('outlook_refresh_token', 'token', 'x');
    INSERT INTO alert_emails (message_id, bank, received_at, status, processed_at)
      VALUES ('old=', 'uob', '2026-10-01T00:00:00Z', 'ignored', 'x');
  `)
  seed.close()
  process.env.FINANCE_DB_PATH = dbPath
  for (const key of [
    "DATABASE_URL",
    "TURSO_DATABASE_URL",
    "TURSO_AUTH_TOKEN",
    "TOKEN_ENCRYPTION_KEY",
  ])
    delete process.env[key]

  const mail = (id: string, address: string) => ({
    id,
    receivedDateTime: "2026-10-14T01:00:00Z",
    from: { emailAddress: { address } },
  })
  const listed: URL[] = []
  const opened: string[] = []
  let status = 200
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (input: string) => {
    const url = new URL(input)
    if (url.pathname.endsWith("/token"))
      return Response.json({ access_token: "a" })
    if (url.pathname.endsWith("/messages")) {
      listed.push(url)
      return url.searchParams.has("page2")
        ? Response.json({
            value: [
              mail("gone", "alerts@uobgroup.com"),
              mail("new=", "notifications@ocbc.com"),
            ],
          })
        : Response.json({
            value: [
              mail("friend", "friend@example.com"),
              mail("fake", "alerts@ocbc.com.example.com"),
              mail("old=", "alerts@uobgroup.com"),
            ],
            "@odata.nextLink":
              "https://graph.microsoft.com/v1.0/me/messages?page2=1",
          })
    }
    const id = decodeURIComponent(url.pathname.split("/").at(-1)!)
    opened.push(id)
    if (id === "gone") return new Response(null, { status: 404 })
    return Response.json(
      {
        subject: "OCBC Alert Withdrawal Made",
        body: {
          content:
            "A sum of SGD 100.00 was withdrawn from your account (-000111) at 7:42 AM on 14 Oct 2026.",
        },
      },
      { status }
    )
  }) as typeof fetch

  try {
    const { ingestPaymentAlerts } = await import("../lib/payment-alerts/ingest")
    const run = () =>
      ingestPaymentAlerts({ since: new Date("2026-10-01"), dryRun: false })

    status = 503
    await assert.rejects(
      run(),
      /Outlook returned 503/,
      "a failure is reported, not skipped"
    )
    opened.length = 0
    status = 200

    const result = await run()
    assert.equal(
      listed[0].searchParams.get("$select"),
      "id,receivedDateTime,from"
    )
    assert.deepEqual(
      opened,
      ["gone", "new="],
      "only new bank emails are opened"
    )
    assert.deepEqual([result.fetched, result.alreadyProcessed], [2, 1])
    assert.deepEqual(
      result.outcomes.map((o) => o.status),
      ["self-transfer"]
    )

    // Next night: nothing new, so only the one that vanished is tried again
    opened.length = 0
    assert.equal((await run()).alreadyProcessed, 2)
    assert.deepEqual(opened, ["gone"])
    console.log("outlook fetch test passed")
  } finally {
    globalThis.fetch = realFetch
    rmSync(tmpDir, { recursive: true, force: true })
  }
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
