/**
 * Why a question couldn't be answered, in words the owner can act on.
 * The server logs aren't something the owner can open, so the reply
 * itself names the cause (never the key or other secrets).
 */
import Anthropic from "@anthropic-ai/sdk"

export function describeAgentError(error: unknown): string {
  const fix =
    " Update ANTHROPIC_API_KEY where the app is hosted (Vercel), then ask again."
  if (error instanceof Anthropic.AuthenticationError)
    return (
      "Sorry, the AI service rejected the app's API key (it may have been revoked or expired)." +
      fix
    )
  if (error instanceof Anthropic.PermissionDeniedError)
    return "Sorry, the app's API key isn't allowed to use this model." + fix
  if (error instanceof Anthropic.NotFoundError)
    return "Sorry, the AI model the app asks for isn't available. The app needs updating to a current model."
  if (error instanceof Anthropic.RateLimitError)
    return "Sorry, the app has hit the AI service's usage limit for now. Please try again in a few minutes."
  if (error instanceof Anthropic.BadRequestError) {
    if (/credit balance/i.test(error.message))
      return "Sorry, the app's Anthropic account is out of credit. Add credit at console.anthropic.com (Billing), then ask again."
    return `Sorry, the AI service turned down the request: ${error.message.slice(0, 160)}`
  }
  if (error instanceof Anthropic.InternalServerError)
    return "Sorry, the AI service is busy or having problems. Please try again in a few minutes."
  if (error instanceof Anthropic.APIConnectionError)
    return "Sorry, the app couldn't reach the AI service. Please try again in a few minutes."
  if (error instanceof Anthropic.APIError)
    return `Sorry, the AI service returned an error (${error.status ?? "no status"}). Please try again.`
  return "Sorry, I couldn’t answer that just now. Please try again."
}
