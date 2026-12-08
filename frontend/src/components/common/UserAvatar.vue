<script>
// shared by every avatar on the page, so a picture is downloaded only once
const urlCache = new Map()
</script>

<script setup>
import { ref, computed, watch } from 'vue'
import api from '@/services/api'
import { hueFor } from '@/utils/hue'

const props = defineProps({
  userId: { type: Number, default: null },
  groupId: { type: Number, default: null },
  name: { type: String, default: '' },
  avatarUrl: { type: String, default: null },
  size: { type: Number, default: 40 },
  bgClass: { type: String, default: '' }, // no longer used: color now comes from the person
})

const src = ref('')
const isGroup = computed(() => !!props.groupId)
const initial = computed(() => props.name?.charAt(0).toUpperCase() || '?')
const hue = computed(() =>
  props.groupId ? hueFor(props.groupId + 17) : hueFor(props.userId ?? props.name),
)

let requestId = 0

async function load() {
  const id = ++requestId
  const ownerId = isGroup.value ? props.groupId : props.userId

  if (!ownerId || !props.avatarUrl) {
    src.value = ''
    return
  }

  // avatarUrl changes whenever the picture changes, so it makes a safe cache key
  const key = `${isGroup.value ? 'g' : 'u'}${ownerId}:${props.avatarUrl}`
  if (urlCache.has(key)) {
    src.value = urlCache.get(key)
    return
  }

  try {
    const endpoint = isGroup.value
      ? `/conversations/${ownerId}/avatar`
      : `/users/${ownerId}/avatar`
    const { data } = await api.get(endpoint, { responseType: 'blob' })
    const url = URL.createObjectURL(data)
    urlCache.set(key, url)
    if (id === requestId) src.value = url
  } catch {
    if (id === requestId) src.value = '' // falls back to the initial letter
  }
}

watch(() => [props.userId, props.groupId, props.avatarUrl], load, { immediate: true })
</script>

<template>
  <!-- people are circles, groups are rounded squares -->
  <div class="shrink-0 overflow-hidden flex items-center justify-center text-white font-display font-semibold select-none"
    :class="isGroup ? 'rounded-[32%]' : 'rounded-full'"
    :style="{
      width: size + 'px',
      height: size + 'px',
      fontSize: size * 0.42 + 'px',
      backgroundColor: `hsl(${hue} 52% 32%)`,
    }">
    <img v-if="src" :src="src" :alt="name" class="w-full h-full object-cover" />
    <span v-else>{{ initial }}</span>
  </div>
</template>