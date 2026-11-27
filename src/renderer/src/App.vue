<script setup lang="ts">
import { route } from './router'
import SessionsScreen from './screens/SessionsScreen.vue'
import NewCountScreen from './screens/NewCountScreen.vue'
import ScanScreen from './screens/ScanScreen.vue'
</script>

<template>
  <SessionsScreen v-if="route.name === 'sessions'" />
  <NewCountScreen v-else-if="route.name === 'new-count'" />
  <ScanScreen v-else-if="route.name === 'scan'" :key="route.sessionId" :session-id="route.sessionId" />
</template>
