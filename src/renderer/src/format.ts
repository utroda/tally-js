const number = new Intl.NumberFormat('en-US')
const date = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
const time = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' })
const clock = new Intl.DateTimeFormat('en-US', {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false
})

export const fmtNumber = (n: number) => number.format(n)
export const fmtDate = (iso: string) => date.format(new Date(iso))
export const fmtTime = (iso: string) => time.format(new Date(iso))
export const fmtClock = (iso: string) => clock.format(new Date(iso))

/**
 * "just now", "20 seconds ago", "1 minute ago", "3 hours ago"; older than a day
 * falls back to the date and time. Seconds step by 10 so the text isn't a stopwatch.
 */
export function fmtAgo(iso: string, now: number): string {
  const then = new Date(iso).getTime()
  const s = Math.max(0, Math.floor((now - then) / 1000))
  if (s < 10) return 'just now'
  if (s < 60) return `${Math.floor(s / 10) * 10} seconds ago`
  const m = Math.floor(s / 60)
  if (m < 60) return m === 1 ? '1 minute ago' : `${m} minutes ago`
  const h = Math.floor(m / 60)
  if (h < 24) return h === 1 ? '1 hour ago' : `${h} hours ago`
  return `${date.format(then)}, ${time.format(then)}`
}

/** "+2", "−4", "0" with a true minus sign, as in the mockups. */
export function fmtDiff(n: number): string {
  if (n > 0) return `+${number.format(n)}`
  if (n < 0) return `−${number.format(-n)}`
  return '0'
}

const moneyFormats = new Map<string, Intl.NumberFormat>()
/** "$1,234.56"; `signed` adds + / − (true minus) like fmtDiff. */
export function fmtMoney(n: number, currency: string | null | undefined, signed = false): string {
  const code = currency || 'USD'
  let f = moneyFormats.get(code)
  if (!f) {
    try {
      f = new Intl.NumberFormat('en-US', { style: 'currency', currency: code })
    } catch {
      f = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
    }
    moneyFormats.set(code, f)
  }
  const s = f.format(Math.abs(n))
  if (!signed || n === 0) return n < 0 ? `−${s}` : s
  return n > 0 ? `+${s}` : `−${s}`
}
