<script setup lang="ts">
import { route } from './router'
import SessionsScreen from './screens/SessionsScreen.vue'
import NewCountScreen from './screens/NewCountScreen.vue'
import ScanScreen from './screens/ScanScreen.vue'
import ReviewScreen from './screens/ReviewScreen.vue'
import SettingsScreen from './screens/SettingsScreen.vue'
</script>

<template>
  <SessionsScreen v-if="route.name === 'sessions'" />
  <NewCountScreen v-else-if="route.name === 'new-count'" />
  <ScanScreen v-else-if="route.name === 'scan'" :key="route.sessionId" :session-id="route.sessionId" />
  <ReviewScreen v-else-if="route.name === 'review'" :key="`r-${route.sessionId}`" :session-id="route.sessionId" />
  <SettingsScreen v-else-if="route.name === 'settings'" :back="route.back" />
</template>
