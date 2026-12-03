<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { DEFAULT_SETTINGS, type Settings, type ShopifyStatus, type ShopifyTestResult } from '@shared/types'
import { useScanner } from '../composables/useScanner'
import ConfirmDialog from '../components/ConfirmDialog.vue'
import { errorMessage } from '../errors'
import { fmtNumber } from '../format'
import { playSound, type SoundKind } from '../sounds'
import { go, type Route } from '../router'

const props = defineProps<{ back: Route }>()

const settings = ref<Settings>({ ...DEFAULT_SETTINGS })
const gapInput = ref(String(DEFAULT_SETTINGS.scannerGapMs))
const saveError = ref<string | null>(null)
const savedNote = ref<string | null>(null)

// --- Shopify ---
const status = ref<ShopifyStatus | null>(null)
const domain = ref('')
const clientId = ref('')
const clientSecret = ref('')
const testing = ref(false)
const testResult = ref<ShopifyTestResult | null>(null)
const testError = ref<string | null>(null)
const confirmRemove = ref(false)

async function runTest(): Promise<void> {
  testing.value = true
  testError.value = null
  try {
    testResult.value = await window.tally.shopify.test()
    status.value = await window.tally.shopify.status()
  } catch (e) {
    testResult.value = null
    testError.value = errorMessage(e)
  } finally {
    testing.value = false
  }
}

async function saveAndTest(): Promise<void> {
  testing.value = true
  testError.value = null
  testResult.value = null
  try {
    status.value = await window.tally.shopify.saveCredentials({
      domain: domain.value,
      clientId: clientId.value,
      clientSecret: clientSecret.value
    })
    clientSecret.value = ''
    domain.value = status.value.domain ?? domain.value
  } catch (e) {
    testError.value = errorMessage(e)
    testing.value = false
    return
  }
  await runTest()
}

async function chooseLocation(e: Event): Promise<void> {
  const id = (e.target as HTMLSelectElement).value
  const loc = testResult.value?.locations.find((l) => l.id === id)
  if (loc) status.value = await window.tally.shopify.setLocation(loc.id, loc.name)
}

async function removeKeys(): Promise<void> {
  confirmRemove.value = false
  status.value = await window.tally.shopify.clearCredentials()
  clientId.value = ''
  clientSecret.value = ''
  testResult.value = null
  testError.value = null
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
  status.value = await window.tally.shopify.status()
  domain.value = status.value.domain ?? ''
  clientId.value = status.value.clientId ?? ''
  if (status.value.domain && status.value.clientId && status.value.hasSecret) void runTest()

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
    saveError.value = errorMessage(e)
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

function toggleFoundSound(e: Event): void {
  void save({ foundSound: (e.target as HTMLInputElement).checked }, 'Saved.')
}

const PREVIEWS: { kind: SoundKind; label: string }[] = [
  { kind: 'unknown', label: 'Unknown' },
  { kind: 'duplicate', label: 'Duplicate' },
  { kind: 'error', label: 'Not saved' },
  { kind: 'found', label: 'Found' }
]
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
      <form class="card panel" @submit.prevent="saveAndTest">
        <div>
          <h2>Shopify connection</h2>
          <p class="lede">From your app in Shopify's Dev Dashboard. Read-only: products, inventory, locations.</p>
        </div>
        <div class="field">
          <label for="domain" class="field-label">Store domain</label>
          <input id="domain" v-model="domain" class="text-input" placeholder="your-store.myshopify.com" autocomplete="off" spellcheck="false" />
        </div>
        <div class="field">
          <label for="cid" class="field-label">Client ID</label>
          <input id="cid" v-model="clientId" class="text-input mono-input" placeholder="Paste client ID" autocomplete="off" spellcheck="false" />
        </div>
        <div class="field">
          <label for="secret" class="field-label">Client secret</label>
          <input
            id="secret"
            v-model="clientSecret"
            type="password"
            class="text-input"
            :placeholder="status?.hasSecret ? 'Saved in Keychain. Leave blank to keep it' : 'Paste client secret'"
            autocomplete="off"
          />
          <span class="hint">Stored in this Mac's Keychain. Never leaves this computer except to Shopify.</span>
        </div>
        <div class="field">
          <label for="loc" class="field-label">Location</label>
          <select
            id="loc"
            class="text-input"
            :disabled="!testResult || testResult.locations.length === 0"
            :value="status?.locationId ?? ''"
            @change="chooseLocation"
          >
            <option v-if="!testResult" value="">{{ status?.locationName ?? 'Available after connecting' }}</option>
            <option v-else-if="!status?.locationId" value="" disabled>Choose a location</option>
            <option v-for="l in testResult?.locations ?? []" :key="l.id" :value="l.id">{{ l.name }}</option>
          </select>
        </div>
        <div class="row">
          <button type="submit" class="btn btn-lg" :disabled="testing || !domain || !clientId">
            {{ testing ? 'Connecting…' : 'Save & test connection' }}
          </button>
          <span v-if="testResult" class="connected" role="status">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true"><path d="M5 12l5 5L20 7" /></svg>
            Connected to {{ testResult.shopName }} · {{ fmtNumber(testResult.variantCount) }} variants
          </span>
        </div>
        <p v-if="testError" class="error" role="alert">{{ testError }}</p>
        <p v-if="testResult && !status?.locationId" class="error" role="alert">Choose the location you're counting.</p>
        <button v-if="status?.clientId" type="button" class="link-btn remove" @click="confirmRemove = true">Remove saved keys</button>
      </form>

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
          Play an alert for unknown codes, duplicates and scans that weren't saved
        </label>
        <label class="check">
          <input type="checkbox" :checked="settings.foundSound" @change="toggleFoundSound" />
          Also tick quietly on every found scan
        </label>
        <span class="hint">The scanner already beeps on each read, so the tick is off by default.</span>
        <div class="previews">
          <span class="hint">Preview:</span>
          <button v-for="p in PREVIEWS" :key="p.kind" type="button" class="btn btn-sm" @click="playSound(p.kind)">
            {{ p.label }}
          </button>
        </div>
        <p v-if="saveError" class="error" role="alert">{{ saveError }}</p>
        <p v-else-if="savedNote" class="saved" role="status">{{ savedNote }}</p>
      </section>
    </main>

    <ConfirmDialog
      v-if="confirmRemove"
      title="Remove Shopify keys?"
      message="Deletes the client ID and secret from this Mac. Existing counts keep their downloaded Shopify numbers."
      confirm-label="Remove keys"
      danger
      @cancel="confirmRemove = false"
      @confirm="removeKeys"
    />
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
.connected {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 14px;
  font-weight: 600;
  color: var(--found);
}
.mono-input {
  font-family: var(--font-mono);
  font-size: 14px;
}
.remove {
  align-self: flex-start;
  font-size: 13px;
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
.previews {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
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
