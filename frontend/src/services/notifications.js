export const notificationsSupported =
  typeof window !== 'undefined' && 'Notification' in window

export function getPermission() {
  return notificationsSupported ? Notification.permission : 'unsupported'
}

// must be called from a click, because browsers refuse it otherwise
export async function askPermission() {
  if (!notificationsSupported) return 'unsupported'
  try {
    return await Notification.requestPermission()
  } catch {
    return Notification.permission
  }
}

// true when the person is not looking at the page
export function pageIsAway() {
  return document.hidden || !document.hasFocus()
}

export function showNotification({ title, body, tag, requireInteraction = false, onClick }) {
  if (getPermission() !== 'granted') return null

  try {
    const n = new Notification(title, {
      body,
      requireInteraction,
      // the same tag replaces the older notification from that chat
      ...(tag && { tag, renotify: true }),
    })
    n.onclick = () => {
      window.focus()
      n.close()
      onClick?.()
    }
    return n
  } catch {
    return null
  }
}