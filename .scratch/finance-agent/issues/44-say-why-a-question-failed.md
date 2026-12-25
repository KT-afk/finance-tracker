# 44: Say why a question failed

**Priority:** P1

**Status:** done (cause still to confirm)

Seen live in Dec 2026: every question in Ask anything got “Sorry, I couldn't answer that just now.” A read-only run of the bot's own code against the live data, with the AI call replaced, worked: every lookup succeeded. The model (`claude-sonnet-5`) is current, nothing was deployed since it last worked (26 Nov), and the request sends no settings the API now rejects. So the AI service is most likely refusing the call (a key or credit problem), but the reason was only in the server log, which the owner can't open.

- [x] `describeAgentError`: the reply names the cause (API key rejected, not allowed, model unavailable, usage limit, out of credit, request turned down, service busy, can't reach) without passing on internal details
- [x] Used by the Telegram handler and the web Ask page
- [x] Test for each kind of error

To confirm: ask the bot once more after this deploys and read its reply.
