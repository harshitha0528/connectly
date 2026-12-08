<script setup>
import { ref, computed, nextTick, onMounted, onUnmounted, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useAuthStore } from '@/stores/auth'
import api from '@/services/api'
import { connectSocket, disconnectSocket, getSocket } from '@/services/socket'
import MessageAttachment from '@/components/chat/MessageAttachment.vue'
import UserAvatar from '@/components/common/UserAvatar.vue'
import CallOverlay from '@/components/chat/CallOverlay.vue'
import { useCallStore } from '@/stores/call'
import { getPermission, askPermission, pageIsAway, showNotification } from '@/services/notifications'

const router = useRouter()
const auth = useAuthStore()
const call = useCallStore()
const groupCalls = ref({}) // conversationId -> { callId, type, count } while a group call runs
const notifPermission = ref(getPermission())
const notifBannerDismissed = ref(localStorage.getItem('notifBannerDismissed') === '1')
let callNotification = null

// ----- sidebar -----
const activeTab = ref('chats')
const search = ref('')
const users = ref([])
const usersLoading = ref(false)
const usersError = ref('')
const conversations = ref([])
const conversationsLoading = ref(true)
const conversationsError = ref('')

// ----- open chat -----
const activeId = ref(null)
const pendingChat = ref(null) // a one-to-one chat that has no messages yet
const messages = ref([])
const messagesLoading = ref(false)
const messagesError = ref('')
const messagesContainer = ref(null)
const otherLastReadAt = ref(null)
const hasMore = ref(false)
const loadingOlder = ref(false)

const current = computed(
  () =>
    conversations.value.find((c) => c.id === activeId.value) ||
    pendingChat.value,
)

// ----- composer and editing -----
const newMessage = ref('')
const sending = ref(false)
const fileInput = ref(null)
const selectedFile = ref(null)
const fileError = ref('')
const MAX_FILE_SIZE = 10 * 1024 * 1024
const ACCEPT = '.jpg,.jpeg,.png,.gif,.webp,.pdf,.txt,.doc,.docx,.xls,.xlsx,.ppt,.pptx'
const editingId = ref(null)
const editText = ref('')
const replyingTo = ref(null)
const messageInput = ref(null)
const highlightedId = ref(null)
let highlightTimer = null
const pickerFor = ref(null)
const REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏']
const now = ref(Date.now())
const EDIT_WINDOW_MS = 15 * 60 * 1000

// ----- presence and typing -----
const onlineIds = ref([])
const typingMap = ref({}) // conversationId -> id of the user who is typing
const typingTimers = {}
let myTypingTimer = null
let myTypingConversationId = null
let iAmTyping = false

// ----- groups -----
const allUsers = ref([])
const showNewGroup = ref(false)
const groupName = ref('')
const groupSelected = ref([])
const groupError = ref('')
const groupCreating = ref(false)
const showInfo = ref(false)
const addSelected = ref([])
const infoError = ref('')
const groupNameEdit = ref('')
const groupBusy = ref(false)
const groupAvatarInput = ref(null)

// ----- profile -----
const showProfile = ref(false)
const profileName = ref('')
const profileError = ref('')
const profileMessage = ref('')
const profileBusy = ref(false)
const avatarInput = ref(null)
const MAX_AVATAR_SIZE = 2 * 1024 * 1024

let searchTimer = null
let clock = null

// ----- loading data -----
async function loadUsers() {
  usersLoading.value = true
  usersError.value = ''
  try {
    const { data } = await api.get('/users', {
      params: { search: search.value || undefined },
    })
    users.value = data.users
  } catch (e) {
    usersError.value = e.response?.data?.message || 'Could not load users'
  } finally {
    usersLoading.value = false
  }
}

async function loadAllUsers() {
  try {
    const { data } = await api.get('/users')
    allUsers.value = data.users
  } catch {
    allUsers.value = []
  }
}

async function loadConversations() {
  conversationsError.value = ''
  try {
    const { data } = await api.get('/conversations')
    conversations.value = data.conversations
  } catch (e) {
    conversationsError.value = e.response?.data?.message || 'Could not load chats'
  } finally {
    conversationsLoading.value = false
  }
}

function setTab(tab) {
  activeTab.value = tab
  search.value = ''
  if (tab === 'people') loadUsers()
}

// search: People tab asks the server, Chats tab filters locally
watch(search, () => {
  if (activeTab.value !== 'people') return
  clearTimeout(searchTimer)
  searchTimer = setTimeout(loadUsers, 300)
})

function chatTitle(c) {
  return c.isGroup ? c.name : c.otherUser?.name
}

const filteredConversations = computed(() => {
  const term = search.value.trim().toLowerCase()
  if (!term) return conversations.value
  return conversations.value.filter((c) =>
    (chatTitle(c) || '').toLowerCase().includes(term),
  )
})

// ----- opening a chat -----
async function openChat(chat) {
  stopTyping()
  closeInfo()
  cancelEdit()
  otherLastReadAt.value = null
  hasMore.value = false
  replyingTo.value = null
  pickerFor.value = null
  clearFile()
  messages.value = []
  messagesError.value = ''
  messagesLoading.value = true

  const id = chat.id
  activeId.value = id
  pendingChat.value = conversations.value.some((c) => c.id === id) ? null : chat
  if (chat.isGroup) checkGroupCall(id)

  try {
    const res = await api.get(`/conversations/${id}/messages`)

    // ignore the result if the user opened another chat in the meantime
    if (activeId.value !== id) return

    messages.value = res.data.messages
    otherLastReadAt.value = res.data.otherLastReadAt
    hasMore.value = res.data.hasMore
    markRead()
  } catch (e) {
    if (activeId.value === id) {
      messagesError.value = e.response?.data?.message || 'Could not load messages'
    }
  } finally {
    if (activeId.value === id) {
      messagesLoading.value = false
      scrollToBottom()
    }
  }
}

// open (or create) the one-to-one chat with a person from the People tab
async function openUser(user) {
  const existing = conversations.value.find(
    (c) => !c.isGroup && c.otherUser?.id === user.id,
  )
  if (existing) return openChat(existing)

  try {
    const { data } = await api.post('/conversations', { userId: user.id })
    openChat(data.conversation)
  } catch (e) {
    usersError.value = e.response?.data?.message || 'Could not open chat'
  }
}

function closeActive() {
  activeId.value = null
  pendingChat.value = null
  messages.value = []
  showInfo.value = false
}

async function markRead() {
  const id = activeId.value
  if (!id) return
  try {
    await api.post(`/conversations/${id}/read`)
    const c = conversations.value.find((x) => x.id === id)
    if (c) c.unreadCount = 0
  } catch {
    // not critical
  }
}

// ----- sending, editing, deleting -----
async function sendMessage() {
  const content = newMessage.value.trim()
  const id = activeId.value
  if ((!content && !selectedFile.value) || !id || sending.value) return

  sending.value = true
  messagesError.value = ''
  try {
    const replyToId = replyingTo.value?.id
    let payload = { content, ...(replyToId && { replyToId }) }
    if (selectedFile.value) {
      payload = new FormData()
      payload.append('content', content)
      if (replyToId) payload.append('replyToId', String(replyToId))
      payload.append('file', selectedFile.value)
    }

    const { data } = await api.post(`/conversations/${id}/messages`, payload)
    if (activeId.value === id && !messages.value.some((x) => x.id === data.data.id)) {
      messages.value.push(data.data)
    }
    newMessage.value = ''
    replyingTo.value = null
    clearFile()
    stopTyping()
    scrollToBottom()
    if (!conversations.value.some((c) => c.id === id)) loadConversations()
  } catch (e) {
    messagesError.value = e.response?.data?.message || 'Could not send message'
  } finally {
    sending.value = false
  }
}

function onFileChange(event) {
  const file = event.target.files[0]
  event.target.value = '' // lets you pick the same file again later
  if (!file) return

  fileError.value = ''
  if (file.size > MAX_FILE_SIZE) {
    selectedFile.value = null
    fileError.value = 'File is too large (max 10 MB)'
    return
  }
  selectedFile.value = file
}

function clearFile() {
  selectedFile.value = null
  fileError.value = ''
}

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function canEdit(m) {
  return (
    !m.deletedAt &&
    !!m.content &&
    m.senderId === auth.user?.id &&
    now.value - new Date(m.createdAt).getTime() < EDIT_WINDOW_MS
  )
}

function startEdit(m) {
  editingId.value = m.id
  editText.value = m.content
}

function cancelEdit() {
  editingId.value = null
  editText.value = ''
}

async function saveEdit(m) {
  const content = editText.value.trim()
  if (!content) return
  if (content === m.content) {
    cancelEdit()
    return
  }

  messagesError.value = ''
  try {
    const { data } = await api.patch(
      `/conversations/${activeId.value}/messages/${m.id}`,
      { content },
    )
    const index = messages.value.findIndex((x) => x.id === m.id)
    if (index !== -1) messages.value[index] = data.data
  } catch (e) {
    messagesError.value = e.response?.data?.message || 'Could not edit message'
  } finally {
    cancelEdit()
  }
}

async function deleteMsg(m) {
  if (!window.confirm('Delete this message for everyone?')) return

  messagesError.value = ''
  try {
    const { data } = await api.delete(
      `/conversations/${activeId.value}/messages/${m.id}`,
    )
    const index = messages.value.findIndex((x) => x.id === m.id)
    if (index !== -1) messages.value[index] = data.data
  } catch (e) {
    messagesError.value = e.response?.data?.message || 'Could not delete message'
  }
}

// ----- replies -----
function replyAuthor(r) {
  return r.senderId === auth.user?.id ? 'You' : r.sender?.name || 'Someone'
}

function replyPreviewText(r) {
  if (!r) return ''
  if (r.deletedAt) return 'Original message deleted'
  if (r.content) return r.content
  const a = r.attachments?.[0]
  if (a) return a.mimeType.startsWith('image/') ? '📷 Photo' : '📎 File'
  return ''
}

function startReply(m) {
  replyingTo.value = m
  nextTick(() => messageInput.value?.focus())
}

function cancelReply() {
  replyingTo.value = null
}

// scrolls to the original message, loading older messages first if needed
async function jumpToMessage(id) {
  const find = () => messagesContainer.value?.querySelector(`[data-message-id="${id}"]`)
  let el = find()
  let tries = 0

  while (!el && hasMore.value && tries < 10) {
    await loadOlder()
    await nextTick()
    el = find()
    tries++
  }
  if (!el) return

  el.scrollIntoView({ behavior: 'smooth', block: 'center' })
  highlightedId.value = id
  clearTimeout(highlightTimer)
  highlightTimer = setTimeout(() => {
    highlightedId.value = null
  }, 1500)
}

// ----- reactions -----
const stripVariation = (s) => s.replace(/\uFE0F/g, '')

// groups a message's reactions by emoji: [{ emoji, users: [...] }]
function groupedReactions(m) {
  const groups = []
  for (const r of m.reactions || []) {
    let g = groups.find((x) => stripVariation(x.emoji) === stripVariation(r.emoji))
    if (!g) {
      g = { emoji: r.emoji, users: [] }
      groups.push(g)
    }
    g.users.push(r.user)
  }
  return groups
}

function iReacted(g) {
  return g.users.some((u) => u.id === auth.user?.id)
}

function reactionTitle(g) {
  return g.users.map((u) => (u.id === auth.user?.id ? 'You' : u.name)).join(', ')
}

function myReactionEmoji(m) {
  return (m.reactions || []).find((r) => r.user.id === auth.user?.id)?.emoji ?? null
}

function setReactions(messageId, reactions) {
  const target = messages.value.find((x) => x.id === messageId)
  if (target) target.reactions = reactions
}

function togglePicker(id) {
  pickerFor.value = pickerFor.value === id ? null : id
}

// same emoji again removes your reaction; a different one replaces it
async function react(m, emoji) {
  pickerFor.value = null
  messagesError.value = ''

  const mine = myReactionEmoji(m)
  const same = mine && stripVariation(mine) === stripVariation(emoji)
  const url = `/conversations/${activeId.value}/messages/${m.id}/reaction`

  try {
    const { data } = same ? await api.delete(url) : await api.put(url, { emoji })
    setReactions(m.id, data.reactions)
  } catch (e) {
    messagesError.value = e.response?.data?.message || 'Could not save your reaction'
  }
}

function onReactions({ conversationId, messageId, reactions }) {
  if (conversationId !== activeId.value) return
  setReactions(messageId, reactions)
}

// ----- older messages -----
// loads the next 30 older messages and keeps the same message in view
async function loadOlder() {
  const id = activeId.value
  if (!id || loadingOlder.value || !hasMore.value || messages.value.length === 0) return

  loadingOlder.value = true
  const el = messagesContainer.value
  const previousHeight = el ? el.scrollHeight : 0
  const previousTop = el ? el.scrollTop : 0

  try {
    const res = await api.get(`/conversations/${id}/messages`, {
      params: { before: messages.value[0].id },
    })
    if (activeId.value !== id) return

    const known = new Set(messages.value.map((m) => m.id))
    const older = res.data.messages.filter((m) => !known.has(m.id))
    messages.value = [...older, ...messages.value]
    hasMore.value = res.data.hasMore

    // put the view back where it was, instead of jumping to the top
    await nextTick()
    if (el) el.scrollTop = el.scrollHeight - previousHeight + previousTop
  } catch (e) {
    messagesError.value = e.response?.data?.message || 'Could not load older messages'
  } finally {
    loadingOlder.value = false
  }
}

function onMessagesScroll() {
  const el = messagesContainer.value
  if (el && el.scrollTop < 80) loadOlder()
}

// ----- scrolling -----
async function scrollToBottom() {
  await nextTick()
  const el = messagesContainer.value
  if (el) el.scrollTop = el.scrollHeight
}

function isNearBottom() {
  const el = messagesContainer.value
  if (!el) return true
  return el.scrollHeight - el.scrollTop - el.clientHeight < 120
}

// ----- presence and typing -----
function isOnline(userId) {
  return onlineIds.value.includes(userId)
}

function onPresenceList({ userIds }) {
  onlineIds.value = userIds
}

function onPresenceOnline({ userId }) {
  if (!onlineIds.value.includes(userId)) onlineIds.value.push(userId)
}

function onPresenceOffline({ userId }) {
  onlineIds.value = onlineIds.value.filter((id) => id !== userId)
}

// remember who is typing in a conversation (auto-hides after 5 seconds)
function setTyping(conversationId, userId) {
  clearTimeout(typingTimers[conversationId])
  typingMap.value = { ...typingMap.value, [conversationId]: userId }
  if (userId) {
    typingTimers[conversationId] = setTimeout(
      () => setTyping(conversationId, null),
      5000,
    )
  }
}

function onTyping({ conversationId, userId, isTyping }) {
  setTyping(conversationId, isTyping ? userId : null)
}

function typingLabel(c) {
  const uid = typingMap.value[c.id]
  if (!uid) return ''
  if (!c.isGroup) return 'typing...'
  const member = c.members?.find((m) => m.id === uid)
  return `${member?.name ?? 'Someone'} is typing...`
}

// called while I type in the message box
function onInput() {
  const socket = getSocket()
  if (!socket || !activeId.value) return

  if (!iAmTyping) {
    iAmTyping = true
    myTypingConversationId = activeId.value
    socket.emit('typing', { conversationId: myTypingConversationId, isTyping: true })
  }

  clearTimeout(myTypingTimer)
  myTypingTimer = setTimeout(stopTyping, 2000)
}

function stopTyping() {
  clearTimeout(myTypingTimer)
  if (!iAmTyping) return
  iAmTyping = false
  getSocket()?.emit('typing', {
    conversationId: myTypingConversationId,
    isTyping: false,
  })
}

// ----- read receipts (one-to-one chats only) -----
function isRead(m) {
  return (
    !!otherLastReadAt.value &&
    new Date(m.createdAt) <= new Date(otherLastReadAt.value)
  )
}

function onConversationRead({ conversationId, lastReadAt }) {
  if (conversationId === activeId.value && !current.value?.isGroup) {
    otherLastReadAt.value = lastReadAt
  }
}

// ----- live message events -----
function onMessageNew(msg) {
  const mine = msg.senderId === auth.user?.id
  const isOpen = msg.conversationId === activeId.value
  if (!mine) setTyping(msg.conversationId, null)
  notifyNewMessage(msg)

  // 1) the open chat
  if (isOpen && !messages.value.some((x) => x.id === msg.id)) {
    const shouldScroll = mine || isNearBottom()
    messages.value.push(msg)
    if (shouldScroll) scrollToBottom()
    if (!mine) markRead()
  }

  // 2) the sidebar list
  const c = conversations.value.find((x) => x.id === msg.conversationId)
  if (!c) {
    // first message of a brand new conversation
    loadConversations()
    return
  }
  c.lastMessage = {
    id: msg.id,
    content: msg.content,
    senderId: msg.senderId,
    senderName: msg.sender?.name,
    type: msg.type,
    createdAt: msg.createdAt,
    deletedAt: msg.deletedAt,
  }
  if (!mine && !isOpen) c.unreadCount += 1
  conversations.value = [c, ...conversations.value.filter((x) => x.id !== c.id)]
}

function onMessageUpdated(msg) {
  if (msg.conversationId === activeId.value) {
    const index = messages.value.findIndex((x) => x.id === msg.id)
    if (index !== -1) messages.value[index] = msg

    // quoted previews follow edits and deletes of the original
    messages.value.forEach((m) => {
      if (m.replyTo?.id === msg.id) {
        m.replyTo = { ...m.replyTo, content: msg.content, deletedAt: msg.deletedAt }
      }
    })
    if (replyingTo.value?.id === msg.id && msg.deletedAt) replyingTo.value = null
  }

  const c = conversations.value.find((x) => x.id === msg.conversationId)
  if (c && c.lastMessage?.id === msg.id) {
    c.lastMessage = {
      ...c.lastMessage,
      content: msg.content,
      deletedAt: msg.deletedAt,
    }
  }

  // a deleted message may have been unread, so refresh the counts
  if (msg.deletedAt) loadConversations()
}

// ----- live group events -----
function onConversationNew() {
  loadConversations()
}

function onConversationUpdated() {
  loadConversations()
}

function onConversationRemoved({ conversationId }) {
  conversations.value = conversations.value.filter((c) => c.id !== conversationId)
  if (activeId.value === conversationId) closeActive()
}

// ----- groups: create -----
function openNewGroup() {
  groupName.value = ''
  groupSelected.value = []
  groupError.value = ''
  showNewGroup.value = true
  loadAllUsers()
}

async function createGroup() {
  const name = groupName.value.trim()
  if (!name) {
    groupError.value = 'Enter a group name'
    return
  }
  if (groupSelected.value.length === 0) {
    groupError.value = 'Select at least one member'
    return
  }

  groupCreating.value = true
  groupError.value = ''
  try {
    const { data } = await api.post('/conversations/group', {
      name,
      memberIds: groupSelected.value,
    })
    showNewGroup.value = false
    activeTab.value = 'chats'
    search.value = ''
    await loadConversations()
    openChat(data.conversation)
  } catch (e) {
    groupError.value = e.response?.data?.message || 'Could not create group'
  } finally {
    groupCreating.value = false
  }
}

// ----- groups: info panel -----
function openInfo() {
  addSelected.value = []
  infoError.value = ''
  groupNameEdit.value = current.value?.name || ''
  showInfo.value = true
  loadAllUsers()
}

async function saveGroupName() {
  const name = groupNameEdit.value.trim()
  infoError.value = ''

  if (!name) {
    infoError.value = 'Group name is required'
    return
  }
  if (name === current.value?.name) return

  groupBusy.value = true
  try {
    await api.patch(`/conversations/${activeId.value}`, { name })
    await loadConversations()
  } catch (e) {
    infoError.value = e.response?.data?.message || 'Could not rename the group'
  } finally {
    groupBusy.value = false
  }
}

async function onGroupAvatarChange(event) {
  const file = event.target.files[0]
  event.target.value = ''
  if (!file) return

  infoError.value = ''
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
    infoError.value = 'Picture must be a JPG, PNG or WebP image'
    return
  }
  if (file.size > MAX_AVATAR_SIZE) {
    infoError.value = 'Picture is too large (max 2 MB)'
    return
  }

  groupBusy.value = true
  try {
    const form = new FormData()
    form.append('avatar', file)
    await api.post(`/conversations/${activeId.value}/avatar`, form)
    await loadConversations()
  } catch (e) {
    infoError.value = e.response?.data?.message || 'Could not upload the picture'
  } finally {
    groupBusy.value = false
  }
}

async function removeGroupPicture() {
  if (!window.confirm('Remove the group picture?')) return
  infoError.value = ''
  groupBusy.value = true
  try {
    await api.delete(`/conversations/${activeId.value}/avatar`)
    await loadConversations()
  } catch (e) {
    infoError.value = e.response?.data?.message || 'Could not remove the picture'
  } finally {
    groupBusy.value = false
  }
}

function closeInfo() {
  showInfo.value = false
}

const addCandidates = computed(() => {
  const ids = (current.value?.members || []).map((m) => m.id)
  return allUsers.value.filter((u) => !ids.includes(u.id))
})

async function addSelectedMembers() {
  if (addSelected.value.length === 0 || !activeId.value) return
  infoError.value = ''
  try {
    await api.post(`/conversations/${activeId.value}/members`, {
      userIds: addSelected.value,
    })
    addSelected.value = []
    await loadConversations()
  } catch (e) {
    infoError.value = e.response?.data?.message || 'Could not add members'
  }
}

async function removeMemberAction(member) {
  if (!window.confirm(`Remove ${member.name} from the group?`)) return
  infoError.value = ''
  try {
    await api.delete(`/conversations/${activeId.value}/members/${member.id}`)
    await loadConversations()
  } catch (e) {
    infoError.value = e.response?.data?.message || 'Could not remove member'
  }
}

async function leaveGroupAction() {
  if (!window.confirm('Leave this group?')) return
  infoError.value = ''
  const id = activeId.value
  try {
    await api.post(`/conversations/${id}/leave`)
    conversations.value = conversations.value.filter((c) => c.id !== id)
    closeActive()
  } catch (e) {
    infoError.value = e.response?.data?.message || 'Could not leave the group'
  }
}

// ----- profile -----
function openProfile() {
  profileName.value = auth.user?.name || ''
  profileError.value = ''
  profileMessage.value = ''
  showProfile.value = true
}

function closeProfile() {
  showProfile.value = false
}

async function saveName() {
  const name = profileName.value.trim()
  profileError.value = ''
  profileMessage.value = ''

  if (name.length < 2 || name.length > 50) {
    profileError.value = 'Name must be between 2 and 50 characters'
    return
  }
  if (name === auth.user?.name) return

  profileBusy.value = true
  try {
    await auth.updateName(name)
    profileMessage.value = 'Name updated'
    loadConversations() // refresh names in group member lists
  } catch (e) {
    profileError.value = e.response?.data?.message || 'Could not update your name'
  } finally {
    profileBusy.value = false
  }
}

async function onAvatarChange(event) {
  const file = event.target.files[0]
  event.target.value = ''
  if (!file) return

  profileError.value = ''
  profileMessage.value = ''

  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
    profileError.value = 'Picture must be a JPG, PNG or WebP image'
    return
  }
  if (file.size > MAX_AVATAR_SIZE) {
    profileError.value = 'Picture is too large (max 2 MB)'
    return
  }

  profileBusy.value = true
  try {
    await auth.uploadAvatar(file)
    profileMessage.value = 'Picture updated'
    loadConversations()
  } catch (e) {
    profileError.value = e.response?.data?.message || 'Could not upload your picture'
  } finally {
    profileBusy.value = false
  }
}

async function removeMyAvatar() {
  if (!window.confirm('Remove your profile picture?')) return
  profileError.value = ''
  profileMessage.value = ''
  profileBusy.value = true
  try {
    await auth.removeAvatar()
    profileMessage.value = 'Picture removed'
    loadConversations()
  } catch (e) {
    profileError.value = e.response?.data?.message || 'Could not remove your picture'
  } finally {
    profileBusy.value = false
  }
}

// ----- live profile changes -----
function onUserUpdated({ id, name, avatarUrl }) {
  // my own change, made in another tab
  if (id === auth.user?.id) {
    auth.user = { ...auth.user, name, avatarUrl }
  }

  const patch = (u) => {
    if (u && u.id === id) {
      u.name = name
      u.avatarUrl = avatarUrl
    }
  }

  users.value.forEach(patch)
  allUsers.value.forEach(patch)
  conversations.value.forEach((c) => {
    patch(c.otherUser)
    c.members?.forEach(patch)
    if (c.lastMessage?.senderId === id) c.lastMessage.senderName = name
  })
  if (pendingChat.value) {
    patch(pendingChat.value.otherUser)
    pendingChat.value.members?.forEach(patch)
  }
  messages.value.forEach((m) => {
    if (m.sender?.id === id) m.sender = { ...m.sender, name, avatarUrl }
  })
}

// which kind of call a missed-call line can start again (one-to-one chats only)
function callBackKind(m) {
  if (current.value?.isGroup) return null
  const [code, kind] = (m.content || '').split('|')
  if (code !== 'CALL_MISSED') return null
  return kind === 'video' ? 'video' : 'audio'
}

// ----- calls -----
function startCallFromHeader(kind) {
  const c = current.value
  if (!c) return

  if (c.isGroup) {
    call.startCall({
      conversationId: c.id,
      type: kind,
      isGroup: true,
      title: c.name,
      peer: null,
      people: c.members || [],
    })
    return
  }

  const other = c.otherUser
  call.startCall({
    conversationId: c.id,
    type: kind,
    isGroup: false,
    title: chatTitle(c),
    peer: other,
    people: [other, auth.user].filter(Boolean),
  })
}

function joinGroupCall() {
  const c = current.value
  const info = c && groupCalls.value[c.id]
  if (!info) return

  call.joinCall({
    callId: info.callId,
    conversationId: c.id,
    type: info.type,
    isGroup: true,
    groupName: c.name,
    people: c.members || [],
  })
}

function setGroupCall(conversationId, state) {
  const next = { ...groupCalls.value }
  if (state?.active) {
    next[conversationId] = { callId: state.callId, type: state.type, count: state.count }
  } else {
    delete next[conversationId]
  }
  groupCalls.value = next
}

// a group call started, changed or ended
function onCallState(state) {
  setGroupCall(state.conversationId, state)
}

// when opening a group chat, ask whether a call is already running there
function checkGroupCall(id) {
  const socket = getSocket()
  if (!socket) return
  socket.timeout(5000).emit('call:active', { conversationId: id }, (err, res) => {
    if (err || !res?.ok) return
    setGroupCall(id, res)
  })
}

// ----- notifications -----
const showNotifBanner = computed(
  () => notifPermission.value === 'default' && !notifBannerDismissed.value,
)

async function enableNotifications() {
  notifPermission.value = await askPermission()
}

function dismissNotifBanner() {
  notifBannerDismissed.value = true
  localStorage.setItem('notifBannerDismissed', '1')
}

function notificationBody(msg) {
  if (msg.type === 'SYSTEM') return describeSystem(msg.content, msg.senderId, msg.sender?.name)
  if (msg.content) return msg.content
  const a = msg.attachments?.[0]
  if (a) return a.mimeType.startsWith('image/') ? '📷 Photo' : '📎 File'
  return ''
}

function notifyNewMessage(msg) {
  if (msg.senderId === auth.user?.id || !pageIsAway()) return
  // chat notices stay silent, except missed calls
  if (msg.type === 'SYSTEM' && !msg.content?.startsWith('CALL_MISSED')) return

  const c = conversations.value.find((x) => x.id === msg.conversationId)
  const sender = msg.sender?.name || 'Someone'
  const body = notificationBody(msg)
  if (!body) return

  showNotification({
    title: c?.isGroup ? `${sender} · ${c.name}` : sender,
    body,
    tag: `chat-${msg.conversationId}`,
    onClick: () => {
      const target = conversations.value.find((x) => x.id === msg.conversationId)
      if (target) {
        activeTab.value = 'chats'
        openChat(target)
      }
    },
  })
}

// a ringing call should reach you even when the tab is in the background
watch(
  () => call.incoming,
  (inc) => {
    callNotification?.close()
    callNotification = null
    if (!inc || !pageIsAway()) return

    callNotification = showNotification({
      title: inc.isGroup ? `${inc.from.name} · ${inc.groupName}` : inc.from.name,
      body: `Incoming ${inc.type === 'video' ? 'video' : 'voice'} call`,
      tag: 'incoming-call',
      requireInteraction: true,
    })
  },
)

// the browser tab shows how many unread messages you have
const totalUnread = computed(() =>
  conversations.value.reduce((sum, c) => sum + (c.unreadCount || 0), 0),
)

watch(
  totalUnread,
  (n) => {
    document.title = n > 0 ? `(${n}) Connectly` : 'Connectly'
  },
  { immediate: true },
)

// ----- lifecycle -----
onMounted(() => {
  const socket = connectSocket()
  if (socket) {
    socket.on('message:new', onMessageNew)
    socket.on('message:updated', onMessageUpdated)
    socket.on('presence:list', onPresenceList)
    socket.on('presence:online', onPresenceOnline)
    socket.on('presence:offline', onPresenceOffline)
    socket.on('typing', onTyping)
    socket.on('conversation:read', onConversationRead)
    socket.on('conversation:new', onConversationNew)
    socket.on('conversation:updated', onConversationUpdated)
    socket.on('conversation:removed', onConversationRemoved)
    socket.on('user:updated', onUserUpdated)
    socket.on('message:reactions', onReactions)
    call.init(socket)
    socket.on('call:state', onCallState)
  }
  loadConversations()

  // refresh "now" every 30 seconds so Edit links disappear after 15 minutes
  clock = setInterval(() => {
    now.value = Date.now()
  }, 30000)
})

onUnmounted(() => {
  clearInterval(clock)
  clearTimeout(searchTimer)
  callNotification?.close()
  document.title = 'Connectly'
  call.teardown()
  disconnectSocket()
})

function logout() {
  call.teardown()
  disconnectSocket()
  auth.logout()
  router.push('/login')
}

// ----- display helpers -----
function formatTime(date) {
  return new Date(date).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

function formatDate(date) {
  return new Date(date).toLocaleDateString([], {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  })
}

function formatListTime(date) {
  const d = new Date(date)
  if (d.toDateString() === new Date().toDateString()) return formatTime(date)
  return d.toLocaleDateString([], { day: 'numeric', month: 'short' })
}

// turns a stored notice code into a sentence, from the viewer's point of view
function formatDuration(totalSeconds) {
  const s = Number(totalSeconds) || 0
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  const pad = (n) => String(n).padStart(2, '0')
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`
}

function describeSystem(content, senderId, senderName) {
  const mine = senderId === auth.user?.id
  const actor = mine ? 'You' : senderName || 'Someone'
  const parts = (content || '').split('|')
  const code = parts[0]
  const detail = parts.slice(1).join('|')

  // calls look like "CALL_ENDED|audio|93", "CALL_MISSED|video", "CALL_DECLINED|audio"
  if (code.startsWith('CALL_')) {
    const video = parts[1] === 'video'
    const icon = video ? '🎥' : '📞'
    const kind = video ? 'video' : 'voice'
    const label = video ? 'Video' : 'Voice'

    if (code === 'CALL_ENDED') return `${icon} ${label} call · ${formatDuration(parts[2])}`
    if (code === 'CALL_MISSED') {
      return mine
        ? `${icon} No answer · ${kind} call`
        : `${icon} Missed ${kind} call from ${senderName || 'someone'}`
    }
    if (code === 'CALL_DECLINED') {
      return mine ? `${icon} ${label} call declined` : `${icon} You declined a ${kind} call`
    }
    return ''
  }

  if (code === 'GROUP_RENAMED') return `${actor} changed the group name to "${detail}"`
  if (code === 'GROUP_ICON_CHANGED') return `${actor} changed the group icon`
  if (code === 'GROUP_ICON_REMOVED') return `${actor} removed the group icon`
  return ''
}

function systemText(m) {
  return describeSystem(m.content, m.senderId, m.sender?.name)
}

function previewText(c) {
  const last = c.lastMessage
  if (!last) return 'No messages yet'
  if (last.deletedAt) return 'This message was deleted'
  if (last.type === 'SYSTEM') {
    return describeSystem(last.content, last.senderId, last.senderName)
  }
  const mine = last.senderId === auth.user?.id
  const prefix = mine ? 'You: ' : c.isGroup ? `${last.senderName}: ` : ''
  return prefix + (last.content || '📎 Attachment')
}
</script>

<template>
  <div class="h-dvh flex bg-gray-100">
    <CallOverlay />
    <!-- Sidebar -->
    <aside class="w-full md:w-80 shrink-0 bg-white border-r border-gray-200 flex-col"
      :class="current ? 'hidden md:flex' : 'flex'">
      <div class="p-4 border-b border-gray-200 flex items-center justify-between gap-2">
        <button @click="openProfile" title="Edit your profile"
          class="flex items-center gap-3 min-w-0 text-left rounded hover:bg-gray-50">
          <UserAvatar :user-id="auth.user?.id" :name="auth.user?.name" :avatar-url="auth.user?.avatarUrl" :size="40" />
          <div class="min-w-0">
            <p class="font-semibold truncate">{{ auth.user?.name }}</p>
            <p class="text-xs text-gray-500 truncate">{{ auth.user?.email }}</p>
          </div>
        </button>
        <button @click="logout" class="shrink-0 text-sm text-red-500 hover:underline">Log out</button>
      </div>

      <div v-if="showNotifBanner"
        class="px-4 py-2 bg-indigo-50 border-b border-indigo-100 flex items-center gap-2 text-sm">
        <span class="flex-1 text-indigo-900">Get notified about new messages and calls</span>
        <button @click="enableNotifications" class="text-indigo-700 font-medium hover:underline">Enable</button>
        <button @click="dismissNotifBanner" title="Not now"
          class="text-gray-400 hover:text-gray-700 text-lg leading-none">×</button>
      </div>
      
      <!-- Tabs -->
      <div class="flex border-b border-gray-200 text-sm font-medium">
        <button @click="setTab('chats')" class="flex-1 py-2"
          :class="activeTab === 'chats' ? 'text-indigo-600 border-b-2 border-indigo-600' : 'text-gray-500'">
          Chats
        </button>
        <button @click="setTab('people')" class="flex-1 py-2"
          :class="activeTab === 'people' ? 'text-indigo-600 border-b-2 border-indigo-600' : 'text-gray-500'">
          People
        </button>
      </div>

      <div class="p-3 border-b border-gray-200 flex gap-2">
        <input v-model="search" type="text"
          :placeholder="activeTab === 'chats' ? 'Search chats...' : 'Search people...'"
          class="flex-1 min-w-0 border border-gray-300 rounded px-3 py-2 text-sm" />
        <button @click="openNewGroup" title="Create a group"
          class="shrink-0 bg-indigo-600 text-white text-sm px-3 rounded hover:bg-indigo-700">
          + Group
        </button>
      </div>

      <div class="flex-1 overflow-y-auto">
        <!-- Chats tab -->
        <template v-if="activeTab === 'chats'">
          <p v-if="conversationsLoading" class="p-4 text-sm text-gray-500">Loading...</p>
          <p v-else-if="conversationsError" class="p-4 text-sm text-red-600">{{ conversationsError }}</p>
          <p v-else-if="filteredConversations.length === 0" class="p-4 text-sm text-gray-500">
            {{ search ? 'No chats found' : 'No chats yet. Open the People tab to start one.' }}
          </p>

          <button v-for="c in filteredConversations" :key="c.id" @click="openChat(c)"
            class="w-full flex items-center gap-3 px-4 py-3 text-left hover:bg-gray-50"
            :class="{ 'bg-indigo-50': activeId === c.id }">
            <div class="relative shrink-0">
              <UserAvatar
                :user-id="c.isGroup ? null : c.otherUser?.id"
                :group-id="c.isGroup ? c.id : null"
                :name="chatTitle(c)"
                :avatar-url="c.isGroup ? c.avatarUrl : c.otherUser?.avatarUrl"
                :bg-class="c.isGroup ? 'bg-emerald-600' : 'bg-indigo-600'"
                :size="40" />
              <span v-if="!c.isGroup && isOnline(c.otherUser?.id)"
                class="absolute bottom-0 right-0 w-3 h-3 bg-green-500 border-2 border-white rounded-full"></span>
            </div>
            <div class="flex-1 min-w-0">
              <div class="flex items-center justify-between gap-2">
                <span class="font-medium truncate">{{ chatTitle(c) }}</span>
                <span class="text-xs text-gray-500 shrink-0">
                  {{ formatListTime(c.lastMessage?.createdAt ?? c.createdAt) }}
                </span>
              </div>
              <div class="flex items-center justify-between gap-2">
                <span v-if="typingLabel(c)" class="text-sm text-green-600 truncate">{{ typingLabel(c) }}</span>
                <span v-else class="text-sm text-gray-500 truncate"
                  :class="{ 'italic': c.lastMessage?.deletedAt, 'font-semibold text-gray-900': c.unreadCount > 0 }">
                  {{ previewText(c) }}
                </span>
                <span v-if="c.unreadCount > 0"
                  class="shrink-0 bg-indigo-600 text-white text-xs rounded-full min-w-5 h-5 px-1.5 flex items-center justify-center">
                  {{ c.unreadCount }}
                </span>
              </div>
            </div>
          </button>
        </template>

        <!-- People tab -->
        <template v-else>
          <p v-if="usersLoading" class="p-4 text-sm text-gray-500">Loading...</p>
          <p v-else-if="usersError" class="p-4 text-sm text-red-600">{{ usersError }}</p>
          <p v-else-if="users.length === 0" class="p-4 text-sm text-gray-500">No users found</p>

          <button v-for="user in users" :key="user.id" @click="openUser(user)"
            class="w-full flex items-center gap-3 px-4 py-3 text-left hover:bg-gray-50"
            :class="{ 'bg-indigo-50': current && !current.isGroup && current.otherUser?.id === user.id }">
            <div class="relative shrink-0">
              <UserAvatar :user-id="user.id" :name="user.name" :avatar-url="user.avatarUrl" :size="40" />
              <span v-if="isOnline(user.id)"
                class="absolute bottom-0 right-0 w-3 h-3 bg-green-500 border-2 border-white rounded-full"></span>
            </div>
            <span class="font-medium">{{ user.name }}</span>
          </button>
        </template>
      </div>
    </aside>

    <!-- Main area -->
    <main class="flex-1 min-w-0 flex-col" :class="current ? 'flex' : 'hidden md:flex'">
      <div v-if="!current" class="flex-1 flex items-center justify-center text-gray-500">
        <p>Select a chat to start messaging</p>
      </div>

      <template v-else>
        <!-- Chat header -->
        <div class="bg-white border-b border-gray-200 px-4 py-3 flex items-center gap-3">
          <button @click="closeActive" title="Back to chats"
            class="md:hidden shrink-0 -ml-2 w-9 h-9 rounded-full text-xl text-gray-600 hover:bg-gray-100">←</button>
          <div class="relative shrink-0">
            <UserAvatar
              :user-id="current.isGroup ? null : current.otherUser?.id"
              :group-id="current.isGroup ? current.id : null"
              :name="chatTitle(current)"
              :avatar-url="current.isGroup ? current.avatarUrl : current.otherUser?.avatarUrl"
              :bg-class="current.isGroup ? 'bg-emerald-600' : 'bg-indigo-600'"
              :size="40" />
            <span v-if="!current.isGroup && isOnline(current.otherUser?.id)"
              class="absolute bottom-0 right-0 w-3 h-3 bg-green-500 border-2 border-white rounded-full"></span>
          </div>
          <div class="flex-1 min-w-0">
            <p class="font-semibold leading-tight truncate">{{ chatTitle(current) }}</p>
            <p v-if="typingLabel(current)" class="text-xs text-green-600">{{ typingLabel(current) }}</p>
            <p v-else-if="current.isGroup" class="text-xs text-gray-500 truncate">
              {{ current.members.map((m) => m.name).join(', ') }}
            </p>
            <p v-else-if="isOnline(current.otherUser?.id)" class="text-xs text-green-600">online</p>
            <p v-else class="text-xs text-gray-500">offline</p>
          </div>
          <template v-if="!current.isGroup || !groupCalls[current.id]">
            <button @click="startCallFromHeader('audio')" :disabled="call.status !== 'idle'"
              title="Voice call"
              class="shrink-0 w-9 h-9 rounded-full border border-gray-300 hover:bg-gray-50 disabled:opacity-50">📞</button>
            <button @click="startCallFromHeader('video')" :disabled="call.status !== 'idle'"
              title="Video call"
              class="shrink-0 w-9 h-9 rounded-full border border-gray-300 hover:bg-gray-50 disabled:opacity-50">🎥</button>
          </template>
          <button v-if="current.isGroup" @click="openInfo" class="text-sm text-indigo-600 hover:underline">
            Group info
          </button>
        </div>

        <!-- a group call is running -->
        <div v-if="current.isGroup && groupCalls[current.id] && call.status === 'idle'"
          class="bg-green-50 border-b border-green-200 px-4 py-2 flex items-center gap-3 text-sm">
          <span>{{ groupCalls[current.id].type === 'video' ? '🎥' : '📞' }}</span>
          <span class="flex-1">
            {{ groupCalls[current.id].type === 'video' ? 'Video' : 'Voice' }} call in progress ·
            {{ groupCalls[current.id].count }} in the call
          </span>
          <button @click="joinGroupCall"
            class="bg-green-600 text-white px-3 py-1 rounded hover:bg-green-700">Join</button>
        </div>
        
        <!-- Messages -->
        <div ref="messagesContainer" @scroll="onMessagesScroll"
          class="flex-1 min-h-0 overflow-y-auto p-4 space-y-2">
          <div v-if="!messagesLoading && messages.length > 0" class="text-center text-xs py-1">
            <p v-if="loadingOlder" class="text-gray-500">Loading older messages...</p>
            <button v-else-if="hasMore" type="button" @click="loadOlder"
              class="text-indigo-600 hover:underline">
              Load older messages
            </button>
            <p v-else class="text-gray-400">
              Beginning of your conversation · {{ formatDate(messages[0].createdAt) }}
            </p>
          </div>
          <p v-if="messagesLoading" class="text-center text-sm text-gray-500">Loading messages...</p>
          <p v-else-if="messagesError" class="text-center text-sm text-red-600">{{ messagesError }}</p>
          <p v-else-if="messages.length === 0" class="text-center text-sm text-gray-500">
            No messages yet. Say hello!
          </p>

          <template v-for="m in messages" :key="m.id">
          <div v-if="m.type === 'SYSTEM'" class="text-center">
            <span class="inline-block text-xs rounded-full px-3 py-1"
              :class="m.content?.startsWith('CALL_MISSED') && m.senderId !== auth.user?.id
                ? 'text-red-700 bg-red-50'
                : 'text-gray-500 bg-gray-200/70'">
              {{ systemText(m) }} · {{ formatTime(m.createdAt) }}
            </span>
            <button v-if="callBackKind(m)" type="button"
              @click="startCallFromHeader(callBackKind(m))"
              :disabled="call.status !== 'idle'"
              class="ml-2 text-xs text-indigo-600 hover:underline disabled:opacity-50">
              {{ m.senderId === auth.user?.id ? 'Call again' : 'Call back' }}
            </button>
          </div>
          <div v-else class="flex" :data-message-id="m.id"
            :class="m.senderId === auth.user?.id ? 'justify-end' : 'justify-start'">
            <div class="max-w-[85%] md:max-w-md px-3 py-2 rounded-lg transition-shadow"
              :class="[
                m.senderId === auth.user?.id ? 'bg-indigo-600 text-white' : 'bg-white border border-gray-200',
                { 'ring-2 ring-amber-400': highlightedId === m.id },
              ]">

              <!-- Editing mode -->
              <form v-if="editingId === m.id" @submit.prevent="saveEdit(m)" class="space-y-2">
                <input v-model="editText" type="text" @keydown.esc="cancelEdit"
                  class="w-full rounded px-2 py-1 text-gray-900" />
                <div class="flex justify-end gap-3 text-xs">
                  <button type="button" @click="cancelEdit" class="underline">Cancel</button>
                  <button type="submit" class="underline font-semibold">Save</button>
                </div>
              </form>

              <!-- Normal mode -->
              <template v-else>
                <p v-if="current.isGroup && m.senderId !== auth.user?.id"
                  class="text-xs font-semibold text-emerald-700 mb-0.5">{{ m.sender?.name }}</p>
                <p v-if="m.deletedAt" class="italic opacity-70">This message was deleted</p>
                <template v-else>
                  <button v-if="m.replyTo" type="button" @click="jumpToMessage(m.replyTo.id)"
                    class="block w-full text-left mb-1 rounded border-l-4 px-2 py-1 text-xs"
                    :class="m.senderId === auth.user?.id ? 'bg-white/15 border-white/60' : 'bg-gray-100 border-indigo-400'">
                    <span class="block font-semibold truncate">{{ replyAuthor(m.replyTo) }}</span>
                    <span class="block truncate" :class="{ 'italic opacity-70': m.replyTo.deletedAt }">{{ replyPreviewText(m.replyTo) }}</span>
                  </button>
                  <div v-if="m.attachments?.length" class="space-y-1" :class="{ 'mb-1': m.content }">
                    <MessageAttachment v-for="a in m.attachments" :key="a.id"
                      :conversation-id="m.conversationId" :attachment="a"
                      :mine="m.senderId === auth.user?.id" />
                  </div>
                  <p v-if="m.content" class="whitespace-pre-wrap break-words">{{ m.content }}</p>
                </template>
                <p class="text-xs mt-1 opacity-70 text-right">
                  <template v-if="!m.deletedAt">
                    <button @click="togglePicker(m.id)" class="underline mr-2">React</button>
                    <button @click="startReply(m)" class="underline mr-2">Reply</button>
                    <button v-if="canEdit(m)" @click="startEdit(m)" class="underline mr-2">Edit</button>
                    <button v-if="m.senderId === auth.user?.id" @click="deleteMsg(m)" class="underline mr-2">Delete</button>
                    <span v-if="m.isEdited" class="mr-1">(edited)</span>
                  </template>{{ formatTime(m.createdAt) }}
                  <span v-if="!current.isGroup && m.senderId === auth.user?.id && !m.deletedAt"
                    class="ml-1 font-bold" :class="isRead(m) ? 'text-cyan-300' : ''">{{ isRead(m) ? '✓✓' : '✓' }}</span>
                </p>

                <!-- emoji picker -->
                <div v-if="pickerFor === m.id && !m.deletedAt"
                  class="mt-1 ml-auto w-fit flex gap-1 rounded-full bg-white px-2 py-1 shadow text-lg text-gray-900">
                  <button v-for="e in REACTIONS" :key="e" type="button" @click="react(m, e)"
                    class="rounded-full px-1 hover:bg-gray-100 hover:scale-125 transition-transform">{{ e }}</button>
                </div>

                <!-- reaction pills -->
                <div v-if="!m.deletedAt && m.reactions?.length" class="mt-1 flex flex-wrap justify-end gap-1">
                  <button v-for="g in groupedReactions(m)" :key="g.emoji" type="button"
                    @click="react(m, g.emoji)" :title="reactionTitle(g)"
                    class="flex items-center gap-1 rounded-full px-2 py-0.5 text-xs border"
                    :class="iReacted(g)
                      ? 'bg-amber-100 border-amber-400 text-gray-900'
                      : (m.senderId === auth.user?.id ? 'bg-white/20 border-white/40 text-white' : 'bg-gray-100 border-gray-300 text-gray-800')">
                    <span class="text-sm">{{ g.emoji }}</span>
                    <span>{{ g.users.length }}</span>
                  </button>
                </div>
              </template>
            </div>
          </div>
          </template>
        </div>

        <!-- Message input -->
        <div class="bg-white border-t border-gray-200">
          <!-- replying to -->
          <div v-if="replyingTo" class="px-3 pt-3">
            <div class="flex items-center gap-3 bg-gray-100 border-l-4 border-indigo-500 rounded px-3 py-2">
              <div class="flex-1 min-w-0">
                <p class="text-xs font-semibold text-indigo-600 truncate">Replying to {{ replyAuthor(replyingTo) }}</p>
                <p class="text-sm text-gray-600 truncate">{{ replyPreviewText(replyingTo) }}</p>
              </div>
              <button type="button" @click="cancelReply"
                class="text-gray-500 hover:text-red-600 text-lg leading-none">×</button>
            </div>
          </div>

          <!-- selected file preview -->
          <div v-if="selectedFile || fileError" class="px-3 pt-3">
            <p v-if="fileError" class="text-sm text-red-600">{{ fileError }}</p>
            <div v-if="selectedFile" class="flex items-center gap-3 bg-gray-100 rounded px-3 py-2">
              <span>📎</span>
              <span class="flex-1 min-w-0 text-sm truncate">{{ selectedFile.name }}</span>
              <span class="text-xs text-gray-500 shrink-0">{{ formatSize(selectedFile.size) }}</span>
              <button type="button" @click="clearFile"
                class="text-gray-500 hover:text-red-600 text-lg leading-none">×</button>
            </div>
          </div>

          <form @submit.prevent="sendMessage" class="p-3 flex gap-2">
            <input ref="fileInput" type="file" class="hidden" :accept="ACCEPT" @change="onFileChange" />
            <button type="button" @click="fileInput?.click()" :disabled="!current || sending"
              title="Attach a file"
              class="px-3 border border-gray-300 rounded hover:bg-gray-50 disabled:opacity-50">📎</button>
            <input ref="messageInput" v-model="newMessage" type="text" placeholder="Type a message..."
              @input="onInput"
              :disabled="!current"
              class="flex-1 border border-gray-300 rounded px-3 py-2" />
            <button :disabled="!current || sending || (!newMessage.trim() && !selectedFile)"
              class="bg-indigo-600 text-white px-4 py-2 rounded hover:bg-indigo-700 disabled:opacity-50">
              {{ sending ? 'Sending...' : 'Send' }}
            </button>
          </form>
        </div>
      </template>
    </main>

    <!-- Create group popup -->
    <div v-if="showNewGroup" @click.self="showNewGroup = false"
      class="fixed inset-0 z-20 bg-black/40 flex items-center justify-center p-4">
      <form @submit.prevent="createGroup" class="bg-white rounded-xl shadow w-full max-w-sm p-5 space-y-3">
        <h2 class="text-lg font-bold">New group</h2>

        <p v-if="groupError" class="text-sm text-red-600 bg-red-50 p-2 rounded">{{ groupError }}</p>

        <input v-model="groupName" type="text" maxlength="50" placeholder="Group name"
          class="w-full border border-gray-300 rounded px-3 py-2" />

        <p class="text-sm font-medium text-gray-700">Select members</p>
        <div class="max-h-48 overflow-y-auto border border-gray-200 rounded divide-y divide-gray-100">
          <p v-if="allUsers.length === 0" class="p-3 text-sm text-gray-500">No users available</p>
          <label v-for="u in allUsers" :key="u.id"
            class="flex items-center gap-3 px-3 py-2 cursor-pointer hover:bg-gray-50">
            <input type="checkbox" :value="u.id" v-model="groupSelected" />
            <span>{{ u.name }}</span>
          </label>
        </div>

        <div class="flex justify-end gap-2 pt-1">
          <button type="button" @click="showNewGroup = false" class="px-4 py-2 text-gray-600">Cancel</button>
          <button :disabled="groupCreating"
            class="bg-indigo-600 text-white px-4 py-2 rounded hover:bg-indigo-700 disabled:opacity-50">
            {{ groupCreating ? 'Creating...' : 'Create group' }}
          </button>
        </div>
      </form>
    </div>

    <!-- Group info panel -->
    <div v-if="showInfo && current?.isGroup" @click.self="closeInfo"
      class="fixed inset-0 z-20 bg-black/40 flex justify-end">
      <div class="bg-white w-80 max-w-full h-full flex flex-col">
        <div class="p-4 border-b border-gray-200 flex items-center justify-between">
          <p class="font-bold">Group info</p>
          <button @click="closeInfo" class="text-gray-500 hover:text-gray-800 text-xl leading-none">×</button>
        </div>

        <div class="p-4 border-b border-gray-200 flex flex-col items-center gap-3">
          <UserAvatar :group-id="current.id" :name="current.name" :avatar-url="current.avatarUrl"
            bg-class="bg-emerald-600" :size="88" />

          <!-- admins can edit -->
          <template v-if="current.myRole === 'ADMIN'">
            <input ref="groupAvatarInput" type="file" class="hidden"
              accept="image/jpeg,image/png,image/webp" @change="onGroupAvatarChange" />
            <div class="flex gap-3 text-sm">
              <button type="button" @click="groupAvatarInput?.click()" :disabled="groupBusy"
                class="text-indigo-600 hover:underline disabled:opacity-50">
                {{ current.avatarUrl ? 'Change picture' : 'Upload picture' }}
              </button>
              <button v-if="current.avatarUrl" type="button" @click="removeGroupPicture" :disabled="groupBusy"
                class="text-red-500 hover:underline disabled:opacity-50">Remove</button>
            </div>
            <form @submit.prevent="saveGroupName" class="w-full flex gap-2">
              <input v-model="groupNameEdit" type="text" maxlength="50"
                class="flex-1 min-w-0 border border-gray-300 rounded px-3 py-1.5 text-sm" />
              <button :disabled="groupBusy"
                class="shrink-0 bg-indigo-600 text-white text-sm px-3 rounded hover:bg-indigo-700 disabled:opacity-50">
                Save
              </button>
            </form>
          </template>

          <!-- members just see the name -->
          <p v-else class="font-semibold text-center">{{ current.name }}</p>

          <p class="text-xs text-gray-500">{{ current.members.length }} members</p>
        </div>

        <div class="flex-1 overflow-y-auto">
          <p v-if="infoError" class="m-3 text-sm text-red-600 bg-red-50 p-2 rounded">{{ infoError }}</p>

          <!-- Members -->
          <div v-for="m in current.members" :key="m.id" class="flex items-center gap-3 px-4 py-2">
            <UserAvatar :user-id="m.id" :name="m.name" :avatar-url="m.avatarUrl" :size="36" />
            <div class="flex-1 min-w-0">
              <p class="truncate">{{ m.name }}<span v-if="m.id === auth.user?.id" class="text-gray-500"> (you)</span></p>
              <p v-if="m.role === 'ADMIN'" class="text-xs text-emerald-700">Admin</p>
            </div>
            <button v-if="current.myRole === 'ADMIN' && m.role !== 'ADMIN'"
              @click="removeMemberAction(m)" class="text-xs text-red-500 hover:underline">Remove</button>
          </div>

          <!-- Add members (admin only) -->
          <div v-if="current.myRole === 'ADMIN'" class="border-t border-gray-200 mt-2 p-4">
            <p class="text-sm font-medium text-gray-700 mb-2">Add members</p>
            <p v-if="addCandidates.length === 0" class="text-sm text-gray-500">Everyone is already in this group</p>
            <label v-for="u in addCandidates" :key="u.id"
              class="flex items-center gap-3 py-1.5 cursor-pointer">
              <input type="checkbox" :value="u.id" v-model="addSelected" />
              <span>{{ u.name }}</span>
            </label>
            <button v-if="addCandidates.length > 0" @click="addSelectedMembers"
              :disabled="addSelected.length === 0"
              class="mt-2 w-full bg-indigo-600 text-white py-2 rounded hover:bg-indigo-700 disabled:opacity-50">
              Add selected
            </button>
          </div>
        </div>

        <div class="p-4 border-t border-gray-200">
          <button @click="leaveGroupAction"
            class="w-full text-red-600 border border-red-300 py-2 rounded hover:bg-red-50">
            Leave group
          </button>
        </div>
      </div>
    </div>

    <!-- Profile popup -->
    <div v-if="showProfile" @click.self="closeProfile"
      class="fixed inset-0 z-20 bg-black/40 flex items-center justify-center p-4">
      <div class="bg-white rounded-xl shadow w-full max-w-sm p-5 space-y-4">
        <div class="flex items-center justify-between">
          <h2 class="text-lg font-bold">Your profile</h2>
          <button @click="closeProfile" class="text-gray-500 hover:text-gray-800 text-xl leading-none">×</button>
        </div>

        <p v-if="profileError" class="text-sm text-red-600 bg-red-50 p-2 rounded">{{ profileError }}</p>
        <p v-if="profileMessage" class="text-sm text-green-700 bg-green-50 p-2 rounded">{{ profileMessage }}</p>

        <!-- Picture -->
        <div class="flex flex-col items-center gap-3">
          <UserAvatar :user-id="auth.user?.id" :name="auth.user?.name" :avatar-url="auth.user?.avatarUrl" :size="96" />
          <input ref="avatarInput" type="file" class="hidden" accept="image/jpeg,image/png,image/webp"
            @change="onAvatarChange" />
          <div class="flex gap-3 text-sm">
            <button type="button" @click="avatarInput?.click()" :disabled="profileBusy"
              class="text-indigo-600 hover:underline disabled:opacity-50">
              {{ auth.user?.avatarUrl ? 'Change picture' : 'Upload picture' }}
            </button>
            <button v-if="auth.user?.avatarUrl" type="button" @click="removeMyAvatar" :disabled="profileBusy"
              class="text-red-500 hover:underline disabled:opacity-50">Remove</button>
          </div>
          <p class="text-xs text-gray-500">JPG, PNG or WebP, up to 2 MB</p>
        </div>

        <!-- Name -->
        <form @submit.prevent="saveName" class="space-y-2">
          <label class="text-sm font-medium text-gray-700">Name</label>
          <input v-model="profileName" type="text" maxlength="50"
            class="w-full border border-gray-300 rounded px-3 py-2" />
          <p class="text-xs text-gray-500">Email: {{ auth.user?.email }}</p>
          <div class="flex justify-end gap-2 pt-1">
            <button type="button" @click="closeProfile" class="px-4 py-2 text-gray-600">Close</button>
            <button :disabled="profileBusy"
              class="bg-indigo-600 text-white px-4 py-2 rounded hover:bg-indigo-700 disabled:opacity-50">
              Save name
            </button>
          </div>
        </form>
      </div>
    </div>
  </div>
</template>
