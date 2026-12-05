import { ref } from 'vue'

/** Tiny in-memory router; five screens don't need vue-router. */
export type Route =
  | { name: 'sessions' }
  | { name: 'new-count' }
  | { name: 'scan'; sessionId: string }
  | { name: 'review'; sessionId: string }
  | { name: 'settings'; back: Route }

export const route = ref<Route>({ name: 'sessions' })

export function go(next: Route): void {
  route.value = next
}
