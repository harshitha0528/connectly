<script setup>
import { ref, computed, onMounted, onUnmounted } from 'vue'
import api from '@/services/api'

const props = defineProps({
  conversationId: { type: Number, required: true },
  attachment: { type: Object, required: true },
  mine: { type: Boolean, default: false },
})

const isImage = computed(() => props.attachment.mimeType.startsWith('image/'))
const isPdf = computed(() => props.attachment.mimeType === 'application/pdf')
const isText = computed(() => props.attachment.mimeType === 'text/plain')

const imageUrl = ref('') // thumbnail and full-size source for images
const previewUrl = ref('') // source for the PDF / text viewer
const loading = ref(false)
const failed = ref(false)
const downloading = ref(false)
const viewerOpen = ref(false)
const viewerLoading = ref(false)
const viewerFailed = ref(false)

let cachedBlob = null

// asks the server for the file (once), sending the login token
async function getBlob() {
  if (cachedBlob) return cachedBlob
  const { data } = await api.get(
    `/conversations/${props.conversationId}/attachments/${props.attachment.id}`,
    { responseType: 'blob' },
  )
  // use the type we stored, so the browser never guesses it
  cachedBlob = new Blob([data], { type: props.attachment.mimeType })
  return cachedBlob
}

onMounted(async () => {
  if (!isImage.value) return
  loading.value = true
  try {
    imageUrl.value = URL.createObjectURL(await getBlob())
  } catch {
    failed.value = true
  } finally {
    loading.value = false
  }
})

onUnmounted(() => {
  if (imageUrl.value) URL.revokeObjectURL(imageUrl.value)
  if (previewUrl.value) URL.revokeObjectURL(previewUrl.value)
  window.removeEventListener('keydown', onKey)
})

function onKey(e) {
  if (e.key === 'Escape') closeViewer()
}

async function openViewer() {
  if (isImage.value && !imageUrl.value) return // still loading or failed
  viewerOpen.value = true
  viewerFailed.value = false
  window.addEventListener('keydown', onKey)

  // PDFs and text files are fetched when opened
  if ((isPdf.value || isText.value) && !previewUrl.value) {
    viewerLoading.value = true
    try {
      previewUrl.value = URL.createObjectURL(await getBlob())
    } catch {
      viewerFailed.value = true
    } finally {
      viewerLoading.value = false
    }
  }
}

function closeViewer() {
  viewerOpen.value = false
  window.removeEventListener('keydown', onKey)
}

// saves the file to the computer: only runs when Download is pressed
async function download() {
  if (downloading.value) return
  downloading.value = true
  failed.value = false
  try {
    const href = URL.createObjectURL(await getBlob())
    const link = document.createElement('a')
    link.href = href
    link.download = props.attachment.originalName
    document.body.appendChild(link)
    link.click()
    link.remove()
    setTimeout(() => URL.revokeObjectURL(href), 1000)
  } catch {
    failed.value = true
  } finally {
    downloading.value = false
  }
}

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}
</script>

<template>
  <!-- Image thumbnail -->
  <div v-if="isImage">
    <div v-if="loading" class="w-48 h-32 rounded bg-black/10 animate-pulse"></div>
    <img v-else-if="imageUrl" :src="imageUrl" :alt="attachment.originalName"
      @click="openViewer"
      class="max-w-full max-h-64 rounded cursor-pointer" />
    <p v-else-if="failed" class="text-xs opacity-80">Could not load image</p>
  </div>

  <!-- Other files: card with Open and Download -->
  <div v-else class="flex items-center gap-2 rounded px-3 py-2"
    :class="mine ? 'bg-white/15' : 'bg-gray-100'">
    <button type="button" @click="openViewer" class="flex items-center gap-3 min-w-0 flex-1 text-left">
      <span class="text-2xl">📄</span>
      <span class="min-w-0 flex-1">
        <span class="block text-sm font-medium truncate">{{ attachment.originalName }}</span>
        <span class="block text-xs opacity-70">
          {{ formatSize(attachment.size) }}
          <template v-if="failed"> · download failed, try again</template>
        </span>
      </span>
    </button>
    <button type="button" @click.stop="download" :disabled="downloading"
      class="shrink-0 text-xs underline disabled:opacity-50">
      {{ downloading ? '...' : 'Download' }}
    </button>
  </div>

  <!-- Viewer: opens on top of this page, in the same tab -->
  <Teleport to="body">
    <div v-if="viewerOpen" class="fixed inset-0 z-50 bg-black/80 flex flex-col">
      <div class="flex items-center gap-3 px-4 py-3 bg-gray-900 text-white">
        <p class="flex-1 min-w-0 truncate font-medium">
          {{ attachment.originalName }}
          <span class="text-sm text-gray-400 ml-2">{{ formatSize(attachment.size) }}</span>
        </p>
        <button type="button" @click="download" :disabled="downloading"
          class="px-3 py-1.5 rounded bg-indigo-600 hover:bg-indigo-700 text-sm disabled:opacity-50">
          {{ downloading ? 'Downloading...' : 'Download' }}
        </button>
        <button type="button" @click="closeViewer" title="Close (Esc)"
          class="text-2xl leading-none px-2 text-gray-300 hover:text-white">×</button>
      </div>

      <div class="flex-1 min-h-0 flex items-center justify-center p-4" @click.self="closeViewer">
        <img v-if="isImage" :src="imageUrl" :alt="attachment.originalName"
          class="max-w-full max-h-full object-contain" />

        <template v-else-if="isPdf || isText">
          <p v-if="viewerLoading" class="text-white">Loading...</p>
          <p v-else-if="viewerFailed" class="text-red-300">Could not load this file</p>
          <iframe v-else-if="previewUrl" :src="previewUrl" :title="attachment.originalName"
            class="w-full h-full bg-white rounded"></iframe>
        </template>

        <div v-else class="bg-white rounded-lg p-6 text-center max-w-sm">
          <p class="text-4xl mb-2">📄</p>
          <p class="font-medium break-words">{{ attachment.originalName }}</p>
          <p class="text-sm text-gray-600 mt-2">
            Your browser can't preview this type of file. Use Download to open it on your computer.
          </p>
        </div>
      </div>
    </div>
  </Teleport>
</template>