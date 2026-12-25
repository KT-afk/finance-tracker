/**
 * When a question fails, the reply says why in words the owner can act
 * on (seen live in Dec 2026: every question got the same “couldn't answer”
 * and the server logs aren't something the owner can open).
 */
import assert from "node:assert/strict"
import Anthropic from "@anthropic-ai/sdk"
import { describeAgentError } from "../lib/agent/agent-error"

const api = (status: number, message: string) =>
  Anthropic.APIError.generate(
    status,
    { type: "error", error: { type: "x", message } },
    message,
    new Headers()
  )

assert.match(
  describeAgentError(api(401, "invalid x-api-key")),
  /rejected the app's API key/
)
assert.match(describeAgentError(api(403, "not allowed")), /isn't allowed/)
assert.match(
  describeAgentError(api(404, "model: claude-x")),
  /model the app asks for isn't available/
)
assert.match(describeAgentError(api(429, "rate limited")), /usage limit/)
assert.match(
  describeAgentError(
    api(400, "Your credit balance is too low to access the Anthropic API.")
  ),
  /out of credit.*console\.anthropic\.com/
)
assert.match(
  describeAgentError(api(400, "tools.3: invalid schema")),
  /turned down the request: .*invalid schema/
)
assert.match(describeAgentError(api(529, "Overloaded")), /busy/)
assert.match(
  describeAgentError(new Error("private database details")),
  /^Sorry, I couldn’t answer that just now/
)
assert.doesNotMatch(
  describeAgentError(new Error("private database details")),
  /private/
)
console.log("agent error test passed")
