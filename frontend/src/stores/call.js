import { defineStore } from 'pinia'
import { ref, shallowRef } from 'vue'
import { getSocket } from '@/services/socket'

// STUN helps two browsers find each other.
// A TURN server is added here when the app goes online (needed for calls across different networks).
const ICE_SERVERS = [{ urls: 'stun:stun.l.google.com:19302' }]

// open connections to the other people in the call (kept out of reactive state on purpose)
const peers = new Map() // userId -> { pc, queued }

export const useCallStore = defineStore('call', () => {
  // ----- state -----
  const status = ref('idle') // idle | calling | joining | active
  const callId = ref(null)
  const conversationId = ref(null)
  const type = ref('audio') // audio | video
  const isGroup = ref(false)
  const title = ref('')
  const peer = ref(null) // the person shown while ringing (one-to-one)
  const people = ref({}) // userId -> { id, name, avatarUrl }
  const incoming = ref(null) // an incoming call waiting for an answer
  const remotes = ref({}) // userId -> { stream, audio, video, state }
  const localStream = shallowRef(null)
  const muted = ref(false)
  const cameraOff = ref(false)
  const sharing = ref(false)
  const screenStream = shallowRef(null)
  const startedAt = ref(null)
  const notice = ref('')

  let boundSocket = null
  let noticeTimer = null

  // ----- small helpers -----
  function notify(text) {
    notice.value = text
    clearTimeout(noticeTimer)
    noticeTimer = setTimeout(() => (notice.value = ''), 4000)
  }

  function remember(list) {
    const next = { ...people.value }
    for (const u of list || []) {
      if (u?.id) next[u.id] = { id: u.id, name: u.name, avatarUrl: u.avatarUrl ?? null }
    }
    people.value = next
  }

  const nameOf = (id) => people.value[id]?.name || 'Someone'
  const avatarOf = (id) => people.value[id]?.avatarUrl || null

  function setRemote(userId, patch) {
    remotes.value = {
      ...remotes.value,
      [userId]: {
        audio: true,
        video: type.value === 'video',
        screen: false,
        state: 'connecting',
        ...remotes.value[userId],
        ...patch,
      },
    }
  }

  function removeRemote(userId) {
    const next = { ...remotes.value }
    delete next[userId]
    remotes.value = next
  }

  function closePeer(userId) {
    const entry = peers.get(userId)
    if (entry) {
      entry.pc.close()
      peers.delete(userId)
    }
    removeRemote(userId)
  }

  // back to "no call": closes connections and releases the microphone and camera
  function resetCall() {
    for (const { pc } of peers.values()) pc.close()
    peers.clear()
    localStream.value?.getTracks().forEach((t) => t.stop())
    localStream.value = null
    screenStream.value?.getTracks().forEach((t) => t.stop())
    screenStream.value = null
    sharing.value = false
    remotes.value = {}
    status.value = 'idle'
    callId.value = null
    conversationId.value = null
    type.value = 'audio'
    isGroup.value = false
    title.value = ''
    peer.value = null
    muted.value = false
    cameraOff.value = false
    startedAt.value = null
  }

  function sendSignal(to, data) {
    boundSocket?.emit('call:signal', { callId: callId.value, to, data })
  }

  // ----- microphone and camera -----
  async function getLocalMedia(kind) {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('Calls need a secure page (localhost or https)')
    }
    try {
      return await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: kind === 'video' ? { width: { ideal: 640 }, height: { ideal: 480 } } : false,
      })
    } catch (e) {
      const what = kind === 'video' ? 'microphone and camera' : 'microphone'
      if (e.name === 'NotAllowedError') {
        throw new Error(`Allow ${what} access in your browser to make calls`)
      }
      if (e.name === 'NotFoundError') throw new Error(`No ${what} found`)
      if (e.name === 'NotReadableError') {
        throw new Error('Your microphone or camera is being used by another app or window')
      }
      throw new Error('Could not access your microphone or camera')
    }
  }

  // ----- connecting to one other person -----
  function createPeer(userId) {
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS })
    const entry = { pc, queued: [] }
    peers.set(userId, entry)

    localStream.value.getTracks().forEach((track) => {
      const sender = pc.addTrack(track, localStream.value)
      // someone who joins while I am sharing should see my screen, not my camera
      const screenTrack = screenStream.value?.getVideoTracks()[0]
      if (sharing.value && screenTrack && track.kind === 'video') {
        sender.replaceTrack(screenTrack).catch(() => {})
      }
    })

    pc.onicecandidate = (e) => {
      if (e.candidate) sendSignal(userId, { type: 'candidate', candidate: e.candidate.toJSON() })
    }

    pc.ontrack = (e) => {
      const stream = e.streams[0] || remotes.value[userId]?.stream || new MediaStream()
      if (!e.streams[0]) stream.addTrack(e.track)
      setRemote(userId, { stream })
    }

    pc.onconnectionstatechange = () => {
      if (peers.get(userId)?.pc !== pc) return
      setRemote(userId, { state: pc.connectionState })
    }

    return entry
  }

  async function flushQueued(entry) {
    for (const candidate of entry.queued.splice(0)) {
      try {
        await entry.pc.addIceCandidate(candidate)
      } catch {
        // a stale candidate is harmless
      }
    }
  }

  // the person who joins starts the connection to everyone already in the call
  async function callPeer(userId) {
    const { pc } = createPeer(userId)
    const offer = await pc.createOffer()
    await pc.setLocalDescription(offer)
    sendSignal(userId, { type: 'offer', sdp: offer.sdp })
  }

  async function onSignal({ callId: id, from, data }) {
    if (id !== callId.value || !data) return
    try {
      if (data.type === 'offer') {
        closePeer(from)
        setRemote(from, { state: 'connecting' })
        const entry = createPeer(from)
        await entry.pc.setRemoteDescription({ type: 'offer', sdp: data.sdp })
        await flushQueued(entry)
        const answer = await entry.pc.createAnswer()
        await entry.pc.setLocalDescription(answer)
        sendSignal(from, { type: 'answer', sdp: answer.sdp })
      } else if (data.type === 'answer') {
        const entry = peers.get(from)
        if (!entry) return
        await entry.pc.setRemoteDescription({ type: 'answer', sdp: data.sdp })
        await flushQueued(entry)
      } else if (data.type === 'candidate') {
        const entry = peers.get(from)
        if (!entry) return
        if (entry.pc.remoteDescription) await entry.pc.addIceCandidate(data.candidate)
        else entry.queued.push(data.candidate)
      }
    } catch (error) {
      console.error('Call signal error:', error)
    }
  }

  // ----- actions: start, answer, decline, hang up -----
  function emitWithAck(event, payload) {
    return new Promise((resolve) => {
      if (!boundSocket) return resolve({ ok: false, error: 'You are offline' })
      boundSocket.timeout(8000).emit(event, payload, (err, res) =>
        resolve(err ? { ok: false, error: 'The server did not respond' } : res),
      )
    })
  }

  async function startCall({ conversationId: cid, type: kind, isGroup: group = false, title: t = '', peer: p = null, people: list = [] }) {
    if (status.value !== 'idle') return
    if (!boundSocket?.connected) return notify('You are offline')

    notice.value = ''
    status.value = 'calling'
    conversationId.value = cid
    type.value = kind
    isGroup.value = group
    title.value = t
    peer.value = p
    remember([...list, p])

    try {
      const stream = await getLocalMedia(kind)
      if (status.value !== 'calling') {
        stream.getTracks().forEach((tr) => tr.stop()) // cancelled while the browser was asking
        return
      }
      localStream.value = stream
    } catch (e) {
      resetCall()
      return notify(e.message)
    }

    const ack = await emitWithAck('call:start', { conversationId: cid, type: kind })

    if (!ack.ok) {
      resetCall()
      return notify(ack.error || 'Could not start the call')
    }
    if (status.value !== 'calling') {
      boundSocket?.emit('call:leave', { callId: ack.callId }) // cancelled meanwhile
      return
    }
    callId.value = ack.callId
  }

  // joins a call that is already running: from the incoming popup or a "Join" banner
  async function joinCall(inc) {
    if (!inc || status.value !== 'idle') return

    notice.value = ''
    status.value = 'joining'
    conversationId.value = inc.conversationId
    type.value = inc.type
    isGroup.value = inc.isGroup
    title.value = inc.isGroup ? inc.groupName : inc.from?.name
    peer.value = inc.isGroup ? null : inc.from
    remember([...(inc.people || []), inc.from])

    try {
      const stream = await getLocalMedia(inc.type)
      if (status.value !== 'joining') {
        stream.getTracks().forEach((tr) => tr.stop())
        return
      }
      localStream.value = stream
    } catch (e) {
      resetCall()
      boundSocket?.emit('call:decline', { callId: inc.callId })
      return notify(e.message)
    }

    const ack = await emitWithAck('call:accept', { callId: inc.callId })

    if (!ack.ok) {
      resetCall()
      return notify(ack.error || 'Could not join the call')
    }
    if (status.value !== 'joining') {
      boundSocket?.emit('call:leave', { callId: ack.callId })
      return
    }

    callId.value = ack.callId
    status.value = 'active'
    startedAt.value = Date.now()

    // the person who joins connects to everyone already in the call
    for (const id of ack.participantIds) {
      setRemote(id, { state: 'connecting' })
      await callPeer(id)
    }
  }

  async function acceptIncoming() {
    const inc = incoming.value
    if (!inc) return
    incoming.value = null
    await joinCall(inc)
  }

  function declineIncoming() {
    const inc = incoming.value
    if (!inc) return
    incoming.value = null
    boundSocket?.emit('call:decline', { callId: inc.callId })
  }

  function leave() {
    const id = callId.value
    if (id) boundSocket?.emit('call:leave', { callId: id })
    resetCall()
  }

  // ----- mute and camera -----
  function announceMedia() {
    boundSocket?.emit('call:media', {
      callId: callId.value,
      audio: !muted.value,
      video: type.value === 'video' && (sharing.value || !cameraOff.value),
      screen: sharing.value,
    })
  }

  function toggleMute() {
    muted.value = !muted.value
    localStream.value?.getAudioTracks().forEach((t) => (t.enabled = !muted.value))
    announceMedia()
  }

  function toggleCamera() {
    if (type.value !== 'video' || sharing.value) return
    cameraOff.value = !cameraOff.value
    localStream.value?.getVideoTracks().forEach((t) => (t.enabled = !cameraOff.value))
    announceMedia()
  }

  // ----- screen sharing (video calls only) -----
  const canShare =
    typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getDisplayMedia

  // the outgoing video "pipe" to each person in the call
  function videoSenders() {
    const senders = []
    for (const { pc } of peers.values()) {
      const s = pc.getSenders().find((x) => x.track && x.track.kind === 'video')
      if (s) senders.push(s)
    }
    return senders
  }

  async function startShare() {
    if (type.value !== 'video' || status.value !== 'active' || sharing.value || !canShare) return

    let stream
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false })
    } catch (e) {
      if (e.name !== 'NotAllowedError') notify('Could not share your screen')
      return
    }

    // the call may have ended while the picker was open
    if (status.value !== 'active') {
      stream.getTracks().forEach((t) => t.stop())
      return
    }

    const track = stream.getVideoTracks()[0]
    screenStream.value = stream
    sharing.value = true
    track.onended = () => stopShare() // the browser's own "Stop sharing" button

    await Promise.all(videoSenders().map((s) => s.replaceTrack(track).catch(() => {})))
    announceMedia()
  }

  async function stopShare() {
    if (!sharing.value) return

    const stream = screenStream.value
    sharing.value = false
    screenStream.value = null
    stream?.getTracks().forEach((t) => t.stop())

    // put the camera back, in the on or off state it was in
    const camera = localStream.value?.getVideoTracks()[0]
    if (camera) {
      camera.enabled = !cameraOff.value
      await Promise.all(videoSenders().map((s) => s.replaceTrack(camera).catch(() => {})))
    }
    announceMedia()
  }

  function toggleShare() {
    if (sharing.value) stopShare()
    else startShare()
  }

  // ----- events from the server -----
  function onIncoming(data) {
    // already busy or already ringing: turn this one away
    if (status.value !== 'idle' || incoming.value) {
      boundSocket?.emit('call:decline', { callId: data.callId })
      return
    }
    remember([data.from])
    incoming.value = data
  }

  function onHandled({ callId: id }) {
    if (incoming.value?.callId === id) incoming.value = null
  }

  function onParticipantJoined({ callId: id, userId }) {
    if (id !== callId.value) return
    if (status.value === 'calling') {
      status.value = 'active'
      startedAt.value = Date.now()
    }
    setRemote(userId, { state: 'connecting' })
  }

  function onParticipantLeft({ callId: id, userId }) {
    if (id !== callId.value) return
    closePeer(userId)
  }

  function onMedia({ callId: id, userId, audio, video, screen }) {
    if (id !== callId.value) return
    setRemote(userId, { audio, video, screen: !!screen })
  }

  function onDeclined({ callId: id, userId }) {
    if (id !== callId.value) return
    notify(`${nameOf(userId)} declined`)
  }

  function onEnded({ callId: id, reason }) {
    if (incoming.value?.callId === id) {
      incoming.value = null
      if (reason === 'missed') notify('Missed call')
    }
    if (id === callId.value) {
      resetCall()
      if (reason === 'declined') notify('Call declined')
      else if (reason === 'missed') notify('No answer')
      else notify('Call ended')
    }
  }

  function onDisconnect() {
    incoming.value = null
    if (status.value !== 'idle') {
      resetCall()
      notify('Call ended: you were disconnected')
    }
  }

  // ----- connect to the socket -----
  const handlers = {
    'call:incoming': onIncoming,
    'call:handled': onHandled,
    'call:participant-joined': onParticipantJoined,
    'call:participant-left': onParticipantLeft,
    'call:media': onMedia,
    'call:ended': onEnded,
    'call:declined': onDeclined,
    'call:signal': onSignal,
    disconnect: onDisconnect,
  }

  function init(socket) {
    teardown(false)
    boundSocket = socket
    for (const [event, handler] of Object.entries(handlers)) socket.on(event, handler)
  }

  function teardown(reset = true) {
    if (boundSocket) {
      for (const [event, handler] of Object.entries(handlers)) boundSocket.off(event, handler)
      boundSocket = null
    }
    if (reset) {
      resetCall()
      incoming.value = null
    }
  }

  return {
    status, callId, conversationId, type, isGroup, title, peer, people, incoming,
    remotes, localStream, muted, cameraOff, startedAt, notice,
    nameOf, avatarOf, init, teardown, startCall, acceptIncoming, declineIncoming,
    joinCall, leave, toggleMute, toggleCamera, sharing, canShare, toggleShare,
  }
})