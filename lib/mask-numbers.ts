/**
 * Bank text with account, card, phone and reference numbers hidden, for
 * anything sent to an AI service. Names, places and amounts stay readable;
 * the stored text is never changed.
 */
const HIDDEN = "•••"

// "5521-6320-2310-7989", "5521 6320 2310 7989"
const GROUPED = /\d(?:[ -]?\d){7,}/g
// "U17113938", "6075815SEJONG": five or more digits in a row
const LONG_RUN = /\d{5,}/g
const WORD = /[A-Za-z0-9]{8,}/g

// "408fd3977ac2496bba3", "QL0kSl11BT": letters and digits taking turns
function isReference(word: string): boolean {
  return (word.match(/[A-Za-z]+|\d+/g) ?? []).length >= 4
}

// Outlook rewrites links in alerts to a long tracking address; the site's
// name is the useful part ("www.tada.global")
function siteName(link: string): string {
  try {
    const url = new URL(link)
    return new URL(url.searchParams.get("url") ?? link).hostname
  } catch {
    return HIDDEN
  }
}

export function maskNumbers(text: string): string {
  return text
    .replace(/https?:\/\/\S+/g, siteName)
    .replace(WORD, (word) => (isReference(word) ? HIDDEN : word))
    .replace(GROUPED, HIDDEN)
    .replace(LONG_RUN, HIDDEN)
}
