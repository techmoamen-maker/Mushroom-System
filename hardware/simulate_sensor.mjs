#!/usr/bin/env node
/**
 * Mushroom room sensor simulator.
 *
 * Sends the same JSON packet an ESP32 node sends, so you can watch the live
 * dashboard and alerts work before any hardware exists. No dependencies: Node 22+
 * (the repo's engine) ships `fetch`.
 *
 * Usage:
 *   CONVEX_SITE_URL=https://<deployment>.convex.site \
 *   DEVICE_ID=room_1 API_KEY=<key-from-settings> \
 *   node hardware/simulate_sensor.mjs
 *
 * Flags:
 *   --once                 send one packet and exit
 *   --interval <seconds>   default 60 (the firmware's cadence)
 *   --stage <name>         spawn_run | casing | pinning | cropping (default cropping)
 *   --device <code>        overrides DEVICE_ID
 *   --key <apiKey>         overrides API_KEY
 *   --url <site>           overrides CONVEX_SITE_URL
 *   --spike                force a threshold-crossing packet on every send (testing alerts)
 */

const PROFILES = {
  spawn_run: { temperature: 23.5, humidity: 92, co2: 4200 },
  casing: { temperature: 23, humidity: 88, co2: 2600 },
  pinning: { temperature: 16.5, humidity: 89, co2: 900 },
  cropping: { temperature: 16.5, humidity: 87, co2: 850 },
}

function parseArgs(argv) {
  const out = { once: false, spike: false, interval: 60, stage: 'cropping' }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--once') {
      out.once = true
    } else if (arg === '--spike') {
      out.spike = true
    } else if (arg === '--interval') {
      out.interval = Number(argv[++i])
    } else if (arg === '--stage') {
      out.stage = argv[++i]
    } else if (arg === '--device') {
      out.device = argv[++i]
    } else if (arg === '--key') {
      out.key = argv[++i]
    } else if (arg === '--url') {
      out.url = argv[++i]
    } else if (arg === '--help' || arg === '-h') {
      out.help = true
    }
  }
  return out
}

function usage() {
  console.log(`Mushroom sensor simulator

  CONVEX_SITE_URL=https://<deployment>.convex.site \\
  DEVICE_ID=room_1 API_KEY=<key> node hardware/simulate_sensor.mjs [flags]

Flags: --once --interval <s> --stage <name> --device <code> --key <key> --url <site> --spike
Stages: ${Object.keys(PROFILES).join(', ')}`)
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

let tick = 0

/** Realistic-ish readings: a slow daily drift plus noise; optional forced spike. */
function nextReading(profile, stage, forceSpike) {
  tick += 1
  const drift = Math.sin(tick / 18) * 0.8
  const noise = (Math.random() - 0.5) * 0.6
  let temperature = profile.temperature + drift + noise
  let humidity = profile.humidity - drift * 0.6 + (Math.random() - 0.5) * 1.5
  let co2 = profile.co2 + Math.round(Math.sin(tick / 11) * 120 + (Math.random() - 0.5) * 80)

  const spike = forceSpike || Math.random() < 0.08
  if (spike) {
    const kind = Math.floor(Math.random() * 3)
    if (kind === 0) temperature += stage === 'spawn_run' ? -2.5 : 4.5
    else if (kind === 1) humidity -= 9
    else co2 += 1800
  }

  return {
    temperature: Number(clamp(temperature, -20, 60).toFixed(2)),
    humidity: Number(clamp(humidity, 0, 100).toFixed(2)),
    co2: Math.round(clamp(co2, 0, 20_000)),
    spike,
  }
}

function endpointOf(site) {
  const trimmed = site.trim().replace(/\/+$/, '')
  return trimmed.endsWith('/api/sensors/readings') ? trimmed : `${trimmed}/api/sensors/readings`
}

async function send(url, deviceId, apiKey, reading) {
  const payload = {
    deviceId,
    apiKey,
    temperature: reading.temperature,
    humidity: reading.humidity,
    co2: reading.co2,
    recordedAt: new Date().toISOString(),
  }
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15_000),
    })
    const text = await response.text()
    const mark = response.ok ? '✅' : '❌'
    console.log(
      `${mark} ${new Date().toLocaleTimeString()}  ${reading.temperature.toFixed(1)}°C  ` +
        `${reading.humidity.toFixed(1)}%  ${reading.co2}ppm  → HTTP ${response.status}` +
        (reading.spike ? '  (spike)' : ''),
    )
    if (text !== '') {
      console.log(`   ${text}`)
    }
    return response.ok
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error(`❌ ${new Date().toLocaleTimeString()}  network error: ${message}`)
    return false
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.help) {
    usage()
    return
  }

  const site = args.url ?? process.env.CONVEX_SITE_URL ?? ''
  const deviceId = args.device ?? process.env.DEVICE_ID ?? 'room_1'
  const apiKey = args.key ?? process.env.API_KEY ?? ''
  const stage = args.stage in PROFILES ? args.stage : 'cropping'
  const intervalMs = Number.isFinite(args.interval) && args.interval > 0 ? args.interval * 1000 : 60_000

  if (site.trim() === '') {
    console.error('Missing site URL. Pass --url or set CONVEX_SITE_URL.')
    usage()
    process.exitCode = 1
    return
  }
  if (apiKey.trim() === '') {
    console.error('Missing API key. Pass --key or set API_KEY (Settings → Devices shows it once).')
    process.exitCode = 1
    return
  }

  const url = endpointOf(site)
  const profile = PROFILES[stage]
  console.log(`Simulating ${deviceId} (${stage}) → ${url}`)
  console.log(`Cadence: ${args.once ? 'one packet' : `${intervalMs / 1000}s`} — Ctrl+C to stop\n`)

  let sent = 0
  let accepted = 0
  let stopping = false
  process.on('SIGINT', () => {
    stopping = true
    console.log(`\nStopped: ${accepted}/${sent} accepted.`)
    process.exit(0)
  })

  while (!stopping) {
    const reading = nextReading(profile, stage, args.spike)
    const ok = await send(url, deviceId, apiKey, reading)
    sent += 1
    if (ok) accepted += 1
    if (args.once) {
      if (!ok) process.exitCode = 1
      return
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
}

void main()
