import { NextResponse } from "next/server"
import Anthropic from "@anthropic-ai/sdk"
import { db } from "@/lib/db"
import { transactions, aiMemory } from "@/lib/schema"
import { sql, and, gte, lt } from "drizzle-orm"
import { maskNumbers } from "@/lib/mask-numbers"
import { loadOwedShares } from "@/lib/owed"
import {
  getCachedInsight,
  hashInsightInput,
  saveInsight,
} from "@/lib/insight-cache"

const MODEL = "claude-sonnet-4-6"

function getClient(): Anthropic {
  const key = process.env.ANTHROPIC_API_KEY
  if (!key) throw new Error("ANTHROPIC_API_KEY not set")
  return new Anthropic({ apiKey: key })
}

function getMonthRange(date: Date) {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, "0")
  const start = `${y}-${m}-01`
  const nextMonth = new Date(y, date.getMonth() + 1, 1)
  const ny = nextMonth.getFullYear()
  const nm = String(nextMonth.getMonth() + 1).padStart(2, "0")
  const end = `${ny}-${nm}-01`
  return { start, end }
}

function getPastMonthRanges(
  monthsBack: number
): Array<{ label: string; start: string; end: string }> {
  const ranges = []
  for (let i = 1; i <= monthsBack; i++) {
    // Day 1, so the 29th-31st don't roll into the wrong month
    const today = new Date()
    const d = new Date(today.getFullYear(), today.getMonth() - i, 1)
    const y = d.getFullYear()
    const m = d.getMonth()
    const start = `${y}-${String(m + 1).padStart(2, "0")}-01`
    const nextD = new Date(y, m + 1, 1)
    const end = `${nextD.getFullYear()}-${String(nextD.getMonth() + 1).padStart(2, "0")}-01`
    const label = d.toLocaleString("en-SG", { month: "long", year: "numeric" })
    ranges.push({ label, start, end })
  }
  return ranges
}

// One model call per input, even if the card asks twice at once
const pending = new Map<string, Promise<string>>()

async function generateInsight(
  inputHash: string,
  systemPrompt: string,
  userPrompt: string
): Promise<string> {
  const client = getClient()
  const message = await client.messages.create({
    model: MODEL,
    max_tokens: 400,
    system: systemPrompt,
    messages: [{ role: "user", content: userPrompt }],
  })

  const text =
    (message.content[0] as { type: string; text: string }).text?.trim() ?? ""
  // A failed save only costs a call next time; still show this insight
  if (text) await saveInsight(inputHash, text).catch(console.error)
  return text
}

export async function POST() {
  try {
    const now = new Date()
    const { start: monthStart, end: monthEnd } = getMonthRange(now)

    // Current month transactions (expenses only, amount < 0)
    const currentTxs = await db
      .select({
        category: transactions.category,
        description: transactions.description,
        amount: transactions.amount,
      })
      .from(transactions)
      .where(
        and(
          gte(transactions.date, monthStart),
          lt(transactions.date, monthEnd),
          sql`${transactions.amount} < 0`
        )
      )

    if (currentTxs.length === 0) {
      return NextResponse.json({ text: "No transactions yet this month." })
    }

    // Build full monthly summaries for current + 5 prior months
    async function buildMonthSummary(
      start: string,
      end: string
    ): Promise<string> {
      const rows = await db
        .select({
          id: transactions.id,
          category: transactions.category,
          description: transactions.description,
          amount: transactions.amount,
        })
        .from(transactions)
        .where(
          and(
            gte(transactions.date, start),
            lt(transactions.date, end),
            sql`${transactions.amount} < 0`
          )
        )
        // Fixed order so ties rank the same way and the cache keeps hitting
        .orderBy(transactions.id)

      if (rows.length === 0) return "  (no data)"

      const catMap: Record<
        string,
        { total: number; merchants: Record<string, number> }
      > = {}
      const owedShares = await loadOwedShares()
      for (const tx of rows) {
        // Only the owner's part of a split payment is their spend
        const spend = Math.abs(tx.amount) - (owedShares.get(tx.id) ?? 0)
        if (spend <= 0) continue
        if (!catMap[tx.category])
          catMap[tx.category] = { total: 0, merchants: {} }
        catMap[tx.category].total += spend
        catMap[tx.category].merchants[tx.description] =
          (catMap[tx.category].merchants[tx.description] ?? 0) + spend
      }

      return Object.entries(catMap)
        .sort(([, a], [, b]) => b.total - a.total)
        .map(([cat, { total, merchants }]) => {
          const topMerchants = Object.entries(merchants)
            .sort(([, a], [, b]) => b - a)
            .slice(0, 3)
            .map(
              ([desc, amt]) => `    - ${maskNumbers(desc)}: $${amt.toFixed(2)}`
            )
            .join("\n")
          return `  ${cat}: $${total.toFixed(2)}\n${topMerchants}`
        })
        .join("\n")
    }

    // All 6 months: current + 5 prior
    const allMonthRanges = [
      {
        label: now.toLocaleString("en-SG", { month: "long", year: "numeric" }),
        start: monthStart,
        end: monthEnd,
      },
      ...getPastMonthRanges(5),
    ]
    const monthSections = (
      await Promise.all(
        allMonthRanges.map(
          async ({ label, start, end }) =>
            `### ${label}\n${await buildMonthSummary(start, end)}`
        )
      )
    ).join("\n\n")

    // Memory
    const memories = await db.select().from(aiMemory).orderBy(aiMemory.id)
    const memoryBlock =
      memories.length > 0
        ? memories.map((m) => `- [${m.source}] ${m.key}: ${m.value}`).join("\n")
        : "(none)"

    const currentMonthLabel = now.toLocaleString("en-SG", {
      month: "long",
      year: "numeric",
    })

    const systemPrompt = `You are a personal finance analyst for a Singapore resident. You have 6 months of spending data. Generate a concise, plain-English insight.

Rules:
- Lead with cross-time patterns if they exist: consistent overspending in a category, a category trending up over months, recurring large one-off expenses
- Only comment on the current month specifically if it's meaningfully different from the established pattern
- For "Others" category transactions, name what they actually are (e.g. "flights", "vet visits") based on merchant names
- Be specific with amounts and merchant names
- Do NOT flag items the memory says are normal or expected
- Keep to 3–5 sentences maximum
- Write in second person ("you spent...", "your...")
- Do not mention the memory system to the user`

    const userPrompt = `## Spending by month (6 months, newest first):
${monthSections}

## Memory (known facts about this user's finances):
${memoryBlock}

Generate a spending insight for ${currentMonthLabel}.`

    // Same input within a week gets the saved insight instead of a new call
    const inputHash = hashInsightInput(MODEL, systemPrompt, userPrompt)
    const cached = await getCachedInsight(inputHash).catch((error) => {
      console.error(error)
      return null
    })
    if (cached) return NextResponse.json({ text: cached })

    let job = pending.get(inputHash)
    if (!job) {
      job = generateInsight(inputHash, systemPrompt, userPrompt).finally(() =>
        pending.delete(inputHash)
      )
      pending.set(inputHash, job)
    }
    const text = await job
    return NextResponse.json({ text })
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : "Unknown error"
    return NextResponse.json({ error: msg }, { status: 500 })
  }
}
