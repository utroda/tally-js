import type { TallyApi } from '../shared/types'

declare global {
  interface Window {
    tally: TallyApi
  }
}

export {}
