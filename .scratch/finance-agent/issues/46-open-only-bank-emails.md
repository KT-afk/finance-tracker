# 46: Open only bank emails

**Priority:** P2

**Status:** done

The nightly job asked Outlook for the full text of every email since the start of the month, then kept the bank ones. Owner asked for it to open only bank emails (2026-12-26).

- [x] The list asks for sender and time only; the subject and text are fetched for bank emails alone
- [x] Emails an earlier night already handled aren't opened again
- [x] An email deleted in between is skipped; any other failure still leads the 10pm message
- [x] Test with a faked Outlook

The sign-in's permission still covers the whole mailbox: Microsoft has no “these senders only” choice.
