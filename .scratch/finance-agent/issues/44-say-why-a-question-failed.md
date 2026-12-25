# 44: Say why a question failed

**Priority:** P1

**Status:** done

Seen live in Dec 2026: every question in Ask anything got “Sorry, I couldn't answer that just now.” A read-only run of the bot's own code against the live data, with the AI call replaced, worked: every lookup succeeded. The model (`claude-sonnet-5`) is current, nothing was deployed since it last worked (26 Nov), and the request sends no settings the API now rejects. So the AI service is most likely refusing the call (a key or credit problem), but the reason was only in the server log, which the owner can't open.

- [x] `describeAgentError`: the reply names the cause (API key rejected, not allowed, model unavailable, usage limit, out of credit, request turned down, service busy, can't reach) without passing on internal details
- [x] Used by the Telegram handler and the web Ask page
- [x] Test for each kind of error

To confirm: ask the bot once more after this deploys and read its reply.

**The cause (from the bot's own reply):** “Too many strict tools (21). The maximum number of strict tools supported is 20.” Ticket 43 (PR #52, 23 Nov) added three tools, taking the bot from 18 to 21, so the API refused every request after that deploy. The guess above (key or credit, nothing deployed) was wrong.

- [x] Only tools that propose or undo a change are strict (12); lookups are checked by their own parse functions
- [x] Agent test keeps strict tools, and their optional and union parameters, within the API's limits
