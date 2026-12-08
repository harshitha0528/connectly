<script setup>
import { ref, computed, watchEffect, onMounted, onUnmounted } from 'vue'
import { useCallStore } from '@/stores/call'
import CallTile from '@/components/chat/CallTile.vue'
import UserAvatar from '@/components/common/UserAvatar.vue'
import { playIncomingRing, playRingback, stopTone } from '@/services/ringtone'

const call = useCallStore()

// ringing while an incoming call waits, a softer ring while you are calling,
// and silence the moment anyone answers, declines or hangs up
watchEffect(() => {
  if (call.incoming && call.status === 'idle') playIncomingRing()
  else if (call.status === 'calling') playRingback()
  else stopTone()
})

const now = ref(Date.now())
let timer = null
onMounted(() => {
  timer = setInterval(() => (now.value = Date.now()), 1000)
})
onUnmounted(() => {
  clearInterval(timer)
  stopTone()
})

const statusText = computed(() => {
  if (call.status === 'calling') return 'Calling...'
  if (call.status === 'joining') return 'Connecting...'
  if (!call.startedAt) return ''
  const s = Math.max(0, Math.floor((now.value - call.startedAt) / 1000))
  const m = String(Math.floor(s / 60)).padStart(2, '0')
  return `${m}:${String(s % 60).padStart(2, '0')}`
})

const remoteList = computed(() =>
  Object.entries(call.remotes).map(([id, r]) => ({ id: Number(id), ...r })),
)

const kindLabel = (t) => (t === 'video' ? 'video' : 'voice')
</script>

<template>
  <!-- incoming call -->
  <div v-if="call.incoming"
    class="fixed top-4 left-1/2 -translate-x-1/2 z-50 w-80 bg-white rounded-xl shadow-lg border border-gray-200 p-4">
    <div class="flex items-center gap-3">
      <UserAvatar :user-id="call.incoming.from.id" :name="call.incoming.from.name"
        :avatar-url="call.incoming.from.avatarUrl" :size="48" />
      <div class="min-w-0 flex-1">
        <p class="font-semibold truncate">{{ call.incoming.from.name }}</p>
        <p class="text-sm text-gray-500 truncate">
          <template v-if="call.incoming.isGroup">
            Group {{ kindLabel(call.incoming.type) }} call · {{ call.incoming.groupName }}
          </template>
          <template v-else>Incoming {{ kindLabel(call.incoming.type) }} call</template>
        </p>
      </div>
    </div>
    <div class="flex gap-3 mt-4">
      <button @click="call.declineIncoming()"
        class="flex-1 bg-red-500 text-white py-2 rounded-lg hover:bg-red-600">Decline</button>
      <button @click="call.acceptIncoming()"
        class="flex-1 bg-green-500 text-white py-2 rounded-lg hover:bg-green-600">Accept</button>
    </div>
  </div>

  <!-- short messages such as "Call declined" -->
  <div v-if="call.notice"
    class="fixed bottom-6 left-1/2 -translate-x-1/2 z-[60] bg-gray-900 text-white text-sm px-4 py-2 rounded-full shadow">
    {{ call.notice }}
  </div>

  <!-- the call itself -->
  <div v-if="call.status !== 'idle'" class="fixed inset-0 z-50 bg-gray-900 text-white flex flex-col">
    <div class="px-4 py-3 text-center">
      <p class="font-semibold">{{ call.title }}</p>
      <p class="text-sm text-gray-300">{{ statusText }}</p>
    </div>

    <div class="flex-1 min-h-0 relative p-3">
          <div v-if="call.sharing"
        class="absolute top-4 left-1/2 -translate-x-1/2 z-10 flex items-center gap-3 bg-red-600 text-sm px-4 py-1.5 rounded-full shadow">
        <span>You are sharing your screen</span>
        <button type="button" @click="call.toggleShare()" class="underline font-medium">Stop</button>
      </div>

      <!-- nobody has connected yet -->
      <div v-if="remoteList.length === 0" class="h-full flex flex-col items-center justify-center gap-4">
        <UserAvatar v-if="call.peer" :user-id="call.peer.id" :name="call.peer.name"
          :avatar-url="call.peer.avatarUrl" :size="120" />
        <p class="text-lg">{{ call.peer?.name || call.title }}</p>
      </div>

      <!-- everyone who is connected -->
      <div v-else class="h-full grid gap-3 auto-rows-fr"
        :class="remoteList.length === 1 ? 'grid-cols-1' : 'grid-cols-2'">
        <div v-for="r in remoteList" :key="r.id"
          class="relative rounded-xl overflow-hidden bg-gray-800 min-h-0">
          <CallTile :stream="r.stream" :show-video="call.type === 'video' && r.video"
            :contain="r.screen" />

          <div v-if="!(call.type === 'video' && r.video) || r.state !== 'connected'"
            class="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-gray-800">
            <UserAvatar :user-id="r.id" :name="call.nameOf(r.id)" :avatar-url="call.avatarOf(r.id)" :size="96" />
            <p v-if="r.state !== 'connected'" class="text-sm text-gray-300">Connecting...</p>
          </div>

          <div class="absolute bottom-2 left-2 text-xs bg-black/50 rounded px-2 py-0.5">
            {{ call.nameOf(r.id) }}<span v-if="!r.audio"> 🔇</span>
          </div>
        </div>
      </div>

      <!-- my own camera -->
      <div v-if="call.type === 'video' && !call.cameraOff && call.localStream && !call.sharing"
        class="absolute bottom-4 right-4 w-32 h-44 rounded-lg overflow-hidden border-2 border-white/40 bg-black">
        <CallTile :stream="call.localStream" muted mirror show-video />
      </div>
    </div>

    <div class="py-5 flex items-center justify-center gap-4">
      <button @click="call.toggleMute()" :title="call.muted ? 'Unmute' : 'Mute'"
        class="w-12 h-12 rounded-full flex items-center justify-center text-xl"
        :class="call.muted ? 'bg-white text-gray-900' : 'bg-gray-700 hover:bg-gray-600'">
        {{ call.muted ? '🔇' : '🎤' }}
      </button>
      <button v-if="call.type === 'video'" @click="call.toggleCamera()"
        :title="call.cameraOff ? 'Turn camera on' : 'Turn camera off'"
        class="w-12 h-12 rounded-full flex items-center justify-center text-xl"
        :class="call.cameraOff ? 'bg-white text-gray-900' : 'bg-gray-700 hover:bg-gray-600'">
        {{ call.cameraOff ? '🚫' : '📷' }}
      </button>
            <button v-if="call.type === 'video' && call.canShare && call.status === 'active'"
        @click="call.toggleShare()" :title="call.sharing ? 'Stop sharing' : 'Share your screen'"
        class="w-12 h-12 rounded-full flex items-center justify-center text-xl"
        :class="call.sharing ? 'bg-white text-gray-900' : 'bg-gray-700 hover:bg-gray-600'">🖥️</button>
        
      <button @click="call.leave()"
        class="px-6 h-12 rounded-full bg-red-600 hover:bg-red-700 font-medium">End call</button>
    </div>
  </div>
</template>