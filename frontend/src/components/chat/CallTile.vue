<script setup>
import { ref, watch, onMounted } from 'vue'

const props = defineProps({
  stream: { type: Object, default: null },
  muted: { type: Boolean, default: false },
  mirror: { type: Boolean, default: false },
  showVideo: { type: Boolean, default: false },
  contain: { type: Boolean, default: false }, // show the whole picture (used for shared screens)
})

const el = ref(null)

function attach() {
  if (el.value && el.value.srcObject !== props.stream) {
    el.value.srcObject = props.stream || null
  }
}

onMounted(attach)
watch(() => props.stream, attach)
</script>

<template>
  <!-- this element also plays the other person's voice, even when the picture is hidden -->
  <video ref="el" autoplay playsinline :muted="muted"
    class="absolute inset-0 w-full h-full"
    :class="[
      mirror ? '-scale-x-100' : '',
      showVideo ? '' : 'hidden',
      contain ? 'object-contain bg-black' : 'object-cover',
    ]"></video>
</template>