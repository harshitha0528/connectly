// A stable color for a person or group: the same id always gives the same hue (0 to 359).
// Multiplying by the golden angle spreads neighbouring ids far apart on the color wheel.
export function hueFor(key) {
  let n = 0
  if (typeof key === 'number') {
    n = key
  } else {
    for (const ch of String(key ?? '')) n = (n * 31 + ch.charCodeAt(0)) % 100000
  }
  return Math.round((n * 137.508) % 360)
}