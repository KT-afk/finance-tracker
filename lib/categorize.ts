import Anthropic from "@anthropic-ai/sdk"
import { CATEGORIES, Category, OWED_CATEGORIES } from "./schema"
import { findRuleCategory, saveRule } from "./rules"
import {
  parsePayNowDescription,
  parseStatementDescription,
} from "./parsers/paynow"
import { getDeterministicCategory } from "./cash-flow"
import { maskNumbers } from "./mask-numbers"

// Repayment and Paid by Others are only ever set by the owner, together with
// who paid. Unlabelled is the absence of a decision, never a pick.
const ASSIGNABLE_CATEGORIES = CATEGORIES.filter(
  (c) => !OWED_CATEGORIES.includes(c) && c !== "Unlabelled"
)
const CATEGORY_LIST = ASSIGNABLE_CATEGORIES.join(", ")

let anthropicClient: Anthropic | null = null

type CategorizeOptions = {
  requireAi?: boolean
  amount?: number
  // False for a dry run: use rules and AI but never save a new rule
  learn?: boolean
}

export class CategorizationUnavailableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "CategorizationUnavailableError"
  }
}

function getClient(): Anthropic | null {
  if (!process.env.ANTHROPIC_API_KEY) return null
  if (!anthropicClient) {
    anthropicClient = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY })
  }
  return anthropicClient
}

/**
 * Determine whether a recipient string looks like a business name.
 * Heuristics:
 *   - Contains common business suffixes (PTE, LTD, SDN, STUDIO, etc.)
 *   - Or is all-caps and has at least 2 words
 */
function isBusinessName(name: string): boolean {
  if (!name) return false
  const upper = name.toUpperCase()
  const businessSuffixes = [
    "PTE",
    "LTD",
    "SDN",
    "BHD",
    "STUDIO",
    "INC",
    "CORP",
    "CO.",
    "PLC",
  ]
  if (businessSuffixes.some((s) => upper.includes(s))) return true
  // All-caps with at least 2 words → likely a merchant
  const words = name.trim().split(/\s+/)
  if (words.length >= 2 && name === name.toUpperCase()) return true
  return false
}

/**
 * Extract a short keyword from a memo for rule storage.
 * Takes the first 1–3 meaningful words (≥3 chars each).
 */
function extractMemoKeyword(memo: string): string {
  const stopwords = new Set([
    "for",
    "the",
    "and",
    "to",
    "a",
    "an",
    "of",
    "in",
    "on",
    "at",
  ])
  const words = memo
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !stopwords.has(w))
    .slice(0, 3)
  return words.join(" ").trim()
}

/**
 * Build a Claude prompt using structured PayNow fields when available,
 * falling back to raw description for non-PayNow transactions.
 */
function buildPrompt(
  description: string,
  memo: string,
  recipient: string,
  method: string,
  amount?: number
): string {
  const hasMemo = memo.length >= 3
  const hasRecipient = recipient.length > 0
  const hasMethod = method.length > 0

  // Non-PayNow: fall back to raw description
  if (!hasMemo && !hasRecipient && !hasMethod) {
    return `Categorize this Singapore bank transaction description into exactly one of these categories: ${CATEGORY_LIST}

Transaction: "${description}"

Reply with only the category name, nothing else.`
  }

  const lines: string[] = [
    `Categorize this Singapore bank transaction into exactly one of these categories: ${CATEGORY_LIST}`,
    "",
  ]

  if (amount !== undefined) {
    lines.push(`Direction: ${amount > 0 ? "money received" : "money sent"}`)
  }

  if (hasMemo) {
    lines.push(`Memo (written by the sender): "${memo}"`)
  }

  if (hasRecipient) {
    const label = hasMemo ? "Recipient" : "Merchant / Recipient"
    lines.push(`${label}: "${recipient}"`)
  }

  if (hasMethod) {
    lines.push(`Payment method: ${method}`)
    if (!hasMemo && method === "PayNow-Mobile") {
      lines.push(
        'Note: PayNow-Mobile payments are typically sent to individual people. If the recipient looks like a personal name with no specific memo, "Personal" is a likely category.'
      )
    }
  }

  if (hasMemo) {
    lines.push(
      "\nThe memo is the primary signal — use it as the main basis for categorisation."
    )
  }

  lines.push("\nReply with only the category name, nothing else.")
  return lines.join("\n")
}

export function getKnownCategory(
  description: string,
  amount: number
): Category | null {
  return getDeterministicCategory(description, amount)
}

/**
 * Categorize a transaction description using:
 * 1. Deterministic CC payment pattern match (no DB/AI needed)
 * 2. Keyword rules (fast, DB lookup) — checked against memo, then recipient, then raw description
 * 3. Claude Haiku fallback (AI, only if no rule match) with structured PayNow fields
 * 4. "Unlabelled" fallback (if Claude fails or key is missing)
 */
export async function categorize(
  description: string,
  options: CategorizeOptions = {}
): Promise<Category> {
  if (options.amount !== undefined) {
    const knownCategory = getKnownCategory(description, options.amount)
    if (knownCategory) return knownCategory
  }

  // Parse PayNow/FAST/NETS/IBG description into structured fields.
  // CSV-era format first, then the PDF statement format.
  const legacyFields = parsePayNowDescription(description)
  const hasLegacyFields = Boolean(
    legacyFields.memo || legacyFields.recipient || legacyFields.method
  )
  const { memo, recipient, method } = hasLegacyFields
    ? legacyFields
    : parseStatementDescription(description)

  // Step 1: Check saved rules — memo first, then recipient, then raw description
  const lookupTargets = [memo, recipient, description].filter(
    (s) => s.length > 0
  )
  for (const target of lookupTargets) {
    const ruleCategory = await findRuleCategory(target)
    if (
      ruleCategory &&
      (ASSIGNABLE_CATEGORIES as readonly string[]).includes(ruleCategory)
    ) {
      return ruleCategory as Category
    }
  }

  // Step 2: Claude Haiku fallback with structured prompt
  const client = getClient()
  if (!client) {
    if (options.requireAi) {
      throw new CategorizationUnavailableError(
        "ANTHROPIC_API_KEY is not configured."
      )
    }
    return "Unlabelled"
  }

  try {
    const prompt = buildPrompt(
      maskNumbers(description),
      maskNumbers(memo),
      maskNumbers(recipient),
      method,
      options.amount
    )

    const message = await client.messages.create({
      model: "claude-haiku-4-5",
      max_tokens: 20,
      messages: [{ role: "user", content: prompt }],
    })

    const raw = (
      message.content[0] as { type: string; text: string }
    ).text?.trim()

    const matched = ASSIGNABLE_CATEGORIES.find(
      (c) => c.toLowerCase() === raw?.toLowerCase()
    )

    if (matched) {
      // Step 3: Save keyword rule — memo or merchant, never reference codes or human names.
      // Only from CSV-era fields: statement-format fields would learn rules from
      // short memo words ("ring", "food") and all-caps personal names.
      const keyword = deriveKeyword(legacyFields.memo, legacyFields.recipient)
      if (keyword.length >= 3 && options.learn !== false) {
        await saveRule(keyword, matched)
      }
      return matched
    }

    return "Unlabelled"
  } catch (error) {
    if (options.requireAi) {
      const message =
        error instanceof Error ? error.message : "Unknown AI provider error"
      throw new CategorizationUnavailableError(
        `AI categorization failed: ${message}`
      )
    }
    // Claude API error — fall back silently
    return "Unlabelled"
  }
}

/**
 * Derive the best keyword to save as a rule after Claude categorises.
 *
 * Priority:
 * 1. Memo (if ≥3 chars) → extract first 1–3 meaningful words
 * 2. Recipient that is a business name → use full recipient string
 * 3. Otherwise (human name or no info) → don't save anything (return "")
 */
function deriveKeyword(memo: string, recipient: string): string {
  if (memo.length >= 3) {
    return extractMemoKeyword(memo)
  }
  if (recipient && isBusinessName(recipient)) {
    return recipient.toLowerCase().trim()
  }
  return ""
}
