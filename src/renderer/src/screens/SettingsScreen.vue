<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { DEFAULT_SETTINGS, type Settings } from '@shared/types'
import { useScanner } from '../composables/useScanner'
import StubNotice from '../components/StubNotice.vue'
import { go, type Route } from '../router'

const props = defineProps<{ back: Route }>()

const settings = ref<Settings>({ ...DEFAULT_SETTINGS })
const gapInput = ref(String(DEFAULT_SETTINGS.scannerGapMs))
const saveError = ref<string | null>(null)
const savedNote = ref<string | null>(null)

// --- Shopify (stub until Milestone 3). Nothing typed here is saved. ---
const domain = ref('')
const clientId = ref('')
const clientSecret = ref('')
const shopifyNotice = ref<string | null>(null)

function testConnection(): void {
  shopifyNotice.value =
    "Shopify connection isn't built yet (Milestone 3). Nothing in this section is saved."
}

// --- Scanner (real) ---
const lastTest = ref<{ code: string; ms: number | null } | null>(null)
const noScanField = ref<HTMLInputElement | null>(null)
const { windowFocused, setTiming } = useScanner({
  gapMs: DEFAULT_SETTINGS.scannerGapMs,
  minLength: DEFAULT_SETTINGS.minCodeLength,
  scanField: noScanField,
  onScan: (code, _source, ms) => (lastTest.value = { code, ms })
})

onMounted(async () => {
  settings.value = await window.tally.settings.get()
  gapInput.value = String(settings.value.scannerGapMs)
  setTiming(settings.value.scannerGapMs, settings.value.minCodeLength)
})

async function save(patch: Partial<Settings>, note: string): Promise<void> {
  saveError.value = null
  try {
    settings.value = await window.tally.settings.update(patch)
    setTiming(settings.value.scannerGapMs, settings.value.minCodeLength)
    gapInput.value = String(settings.value.scannerGapMs)
    savedNote.value = note
  } catch (e) {
    saveError.value = e instanceof Error ? e.message : String(e)
  }
}

function saveGap(): void {
  const n = Number(gapInput.value)
  if (!Number.isFinite(n) || gapInput.value.trim() === '') {
    gapInput.value = String(settings.value.scannerGapMs)
    return
  }
  if (n === settings.value.scannerGapMs) return
  void save({ scannerGapMs: n }, 'Saved. Applies to the next scan.')
}

function toggleSounds(e: Event): void {
  void save({ sounds: (e.target as HTMLInputElement).checked }, 'Saved.')
}
</script>

<template>
  <div class="screen">
    <header class="app-header">
      <button type="button" class="link-btn" @click="go(props.back)">
        {{ props.back.name === 'sessions' ? 'Sessions' : 'Back' }}
      </button>
      <span aria-hidden="true" class="sep">/</span>
      <span class="title">Settings</span>
    </header>

    <main>
      <section class="card panel">
        <div>
          <h2>Shopify connection</h2>
          <p class="lede">From your app in Shopify's Dev Dashboard. Read-only: products, inventory, locations.</p>
        </div>
        <span class="pill soon">Not connected yet: arrives in Milestone 3</span>
        <div class="field">
          <label for="domain" class="field-label">Store domain</label>
          <input id="domain" v-model="domain" class="text-input" placeholder="your-store.myshopify.com" autocomplete="off" spellcheck="false" />
        </div>
        <div class="field">
          <label for="cid" class="field-label">Client ID</label>
          <input id="cid" v-model="clientId" class="text-input" placeholder="Paste client ID" autocomplete="off" spellcheck="false" />
        </div>
        <div class="field">
          <label for="secret" class="field-label">Client secret</label>
          <input id="secret" v-model="clientSecret" type="password" class="text-input" placeholder="Paste client secret" autocomplete="off" />
          <span class="hint">Will be stored in this Mac's Keychain. Never leaves this computer except to Shopify.</span>
        </div>
        <div class="field">
          <label for="loc" class="field-label">Location</label>
          <select id="loc" class="text-input" disabled>
            <option>Available after connecting</option>
          </select>
        </div>
        <div class="row">
          <button type="button" class="btn btn-lg" @click="testConnection">Test connection</button>
        </div>
        <StubNotice v-if="shopifyNotice" :message="shopifyNotice" @dismiss="shopifyNotice = null" />
      </section>

      <section class="card panel">
        <div>
          <h2>Scanner</h2>
          <p class="lede">Any scanner in keyboard mode that ends each code with Enter.</p>
        </div>
        <div class="pad" :class="{ ok: lastTest, blurred: !windowFocused }">
          <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true">
            <path d="M3 5v14M7 5v14M11 5v14M14 5v14M18 5v14M21 5v14" />
          </svg>
          <p class="pad-title">
            {{ windowFocused ? 'Scan any barcode to test' : 'Click this window first, then scan' }}
          </p>
          <p class="pad-result" aria-live="polite">
            <template v-if="lastTest">
              <span class="mono">{{ lastTest.code }}</span>
              <template v-if="lastTest.ms !== null"> · read in {{ Math.round(lastTest.ms) }} ms</template>
            </template>
            <template v-else>Nothing scanned yet. Test scans are not counted.</template>
          </p>
        </div>
        <div class="field">
          <label for="gap" class="field-label">Max gap between keystrokes</label>
          <div class="inline">
            <input
              id="gap"
              v-model="gapInput"
              inputmode="numeric"
              class="text-input gap-input"
              @change="saveGap"
              @keydown.enter="($event.target as HTMLInputElement).blur()"
            />
            <span class="hint">ms: slower input is treated as typing, not a scan (10–500)</span>
          </div>
        </div>
        <label class="check">
          <input type="checkbox" :checked="settings.sounds" @change="toggleSounds" />
          Play sounds for found, unknown and duplicate scans
        </label>
        <span class="hint">Sounds themselves arrive in Milestone 4; the setting is saved now.</span>
        <p v-if="saveError" class="error" role="alert">{{ saveError }}</p>
        <p v-else-if="savedNote" class="saved" role="status">{{ savedNote }}</p>
      </section>
    </main>
  </div>
</template>

<style scoped>
.screen {
  height: 100%;
  display: flex;
  flex-direction: column;
}
.sep {
  color: var(--faint);
}
.title {
  font-size: 15px;
  font-weight: 600;
}
main {
  flex: 1;
  min-height: 0;
  width: min(1040px, 100% - 40px);
  margin: 0 auto;
  padding: 40px 0;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 24px;
  align-items: start;
  overflow: auto;
}
.panel {
  padding: 28px;
  display: flex;
  flex-direction: column;
  gap: 18px;
}
h2 {
  margin: 0;
  font-size: 20px;
  font-weight: 700;
}
.lede {
  margin: 6px 0 0;
  font-size: 14px;
  color: var(--muted);
}
.soon {
  align-self: flex-start;
  background: var(--neutral-bg);
  color: var(--muted);
}
.field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.hint {
  font-size: 12px;
  color: var(--muted);
}
.row {
  display: flex;
  align-items: center;
  gap: 12px;
}
select.text-input:disabled {
  background: var(--bg);
  color: var(--muted);
}
.pad {
  padding: 24px;
  border: 2px dashed var(--border-strong);
  border-radius: 12px;
  text-align: center;
  color: var(--muted);
}
.pad.ok {
  border-color: var(--found);
  background: var(--found-bg);
  color: var(--found-fg);
}
.pad.blurred {
  border-color: var(--short);
  background: var(--short-bg);
  color: var(--short);
}
.pad-title {
  margin: 8px 0 4px;
  font-size: 15px;
  font-weight: 600;
  color: var(--text);
}
.pad-result {
  margin: 0;
  font-size: 14px;
}
.inline {
  display: flex;
  align-items: center;
  gap: 10px;
}
.gap-input {
  width: 88px;
  text-align: right;
}
.check {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 15px;
}
.check input {
  width: 18px;
  height: 18px;
}
.error {
  margin: 0;
  color: var(--short);
}
.saved {
  margin: 0;
  font-size: 13px;
  color: var(--found);
}
</style>
