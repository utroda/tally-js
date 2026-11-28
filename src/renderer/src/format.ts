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
