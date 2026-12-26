# 45: Safer statement uploads

**Priority:** P1

**Status:** done (encryption starts once the key is set in Vercel)

Owner (2026-12-26): “how can we make it such that uploading the statement is safe”. The PDF was already never kept. Three gaps closed:

- [x] Long account, card, phone and reference numbers are hidden in bank text sent to the AI (categorising, the bot's search, names in proposals and reviews, the insight card). Stored text is unchanged, so searching by a number still works
- [x] File names no longer go into the server log
- [x] The Outlook refresh token is encrypted in the database (AES-256-GCM) once `TOKEN_ENCRYPTION_KEY` (32+ characters) is set; the existing one is encrypted at the next 10pm run
- [x] `npm run outlook:login` saves the sign-in, encrypted, instead of printing it (it said to use OUTLOOK_REFRESH_TOKEN, which nothing read)

After the key is set: check the stored value starts with `enc:`, then sign in again and revoke the old sign-in, since older database backups may hold the plain token.

Ideas, not done: a login code by Telegram; downloading only bank emails (`fetchAlertEmails` asks Outlook for every message since the start of the month and keeps the bank ones; nothing else is stored).
