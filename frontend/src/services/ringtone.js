// Ring sounds made with the browser's audio engine (no sound files needed).

let ctx = null
let timer = null

function getContext() {
  if (!ctx) {
    const AudioCtx = window.AudioContext || window.webkitAudioContext
    if (!AudioCtx) return null
    ctx = new AudioCtx()
  }
  if (ctx.state === 'suspended') ctx.resume().catch(() => {})
  return ctx
}

// Browsers only allow sound after the person has clicked or typed on the page once.
// This unlocks audio on that first interaction.
if (typeof window !== 'undefined') {
  const unlock = () => {
    getContext()
    window.removeEventListener('pointerdown', unlock)
    window.removeEventListener('keydown', unlock)
  }
  window.addEventListener('pointerdown', unlock)
  window.addEventListener('keydown', unlock)
}

function tone(c, freqs, start, duration, volume) {
  const gain = c.createGain()
  gain.gain.setValueAtTime(0, start)
  gain.gain.linearRampToValueAtTime(volume, start + 0.03)
  gain.gain.setValueAtTime(volume, start + duration - 0.05)
  gain.gain.linearRampToValueAtTime(0, start + duration)
  gain.connect(c.destination)

  for (const freq of freqs) {
    const osc = c.createOscillator()
    osc.type = 'sine'
    osc.frequency.value = freq
    osc.connect(gain)
    osc.start(start)
    osc.stop(start + duration + 0.05)
  }
}

function play(pattern) {
  stopTone()
  const c = getContext()
  if (!c) return

  const playCycle = () => {
    if (c.state !== 'running') {
      c.resume().catch(() => {})
      return // audio is still locked: skip this round
    }
    const t0 = c.currentTime
    for (const b of pattern.bursts) tone(c, b.freqs, t0 + b.at, b.dur, b.volume)
  }

  playCycle()
  timer = setInterval(playCycle, pattern.cycleMs)
}

// what the person being called hears: a double ring, every 3 seconds
export function playIncomingRing() {
  play({
    cycleMs: 3000,
    bursts: [
      { at: 0, dur: 0.4, freqs: [440, 480], volume: 0.15 },
      { at: 0.6, dur: 0.4, freqs: [440, 480], volume: 0.15 },
    ],
  })
}

// what the caller hears while waiting: a softer, longer ring
export function playRingback() {
  play({
    cycleMs: 4000,
    bursts: [{ at: 0, dur: 1.2, freqs: [440, 480], volume: 0.08 }],
  })
}

export function stopTone() {
  clearInterval(timer)
  timer = null
}