/** Error text for the UI, without Electron's "Error invoking remote method 'x': Error:" prefix. */
export function errorMessage(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e)
  return raw.replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, '')
}
