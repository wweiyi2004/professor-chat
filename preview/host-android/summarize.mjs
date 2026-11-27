import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const outputDir = fileURLToPath(new URL('../../output/host-android/', import.meta.url))

function percentileNearestRank(samples, fraction) {
  const valid = samples.filter((v) => typeof v === 'number' && Number.isFinite(v))
  if (valid.length === 0) {
    return null
  }
  const sorted = [...valid].sort((a, b) => a - b)
  const index = Math.ceil(sorted.length * fraction) - 1
  return sorted[Math.max(0, Math.min(sorted.length - 1, index))]
}

function stats(samples) {
  const valid = samples.filter((v) => typeof v === 'number' && Number.isFinite(v))
  if (valid.length === 0) {
    return null
  }
  const sorted = [...valid].sort((a, b) => a - b)
  return {
    count: valid.length,
    min: sorted[0],
    median: percentileNearestRank(valid, 0.5),
    p90: percentileNearestRank(valid, 0.9),
    max: sorted[sorted.length - 1],
    samples: valid,
  }
}

function stripMemorySamples(report) {
  const copy = { ...report }
  delete copy.memorySamples
  return copy
}
async function readJsonBomAware(filePath) {
  const buf = await readFile(filePath)
  const text =
    buf[0] === 0xff && buf[1] === 0xfe
      ? buf.slice(2).toString('utf16le')
      : buf.toString('utf8').replace(/^\uFEFF/, '')
  return JSON.parse(text)
}

async function summarizeHost(host) {
  const [measurements, x64Apk, arm64Apk] = await Promise.all([
    readJsonBomAware(path.join(outputDir, `${host}-measurements.json`)),
    readJsonBomAware(path.join(outputDir, `${host.toLowerCase()}-x86_64-apk-report.json`)),
    readJsonBomAware(path.join(outputDir, `${host.toLowerCase()}-arm64-apk-report.json`)),
  ])

  const firstInstall = measurements.startup.find((s) => s.firstOnFreshInstall)
  const coldRuns = measurements.startup.filter((s) => !s.firstOnFreshInstall)
  const normalReplays = measurements.replays.filter((r) => r.scenario === 'normal')
  const failedReplay = measurements.replays.find((r) => r.scenario === 'failed')
  const interruptedReplay = measurements.replays.find((r) => r.scenario === 'interrupted')

  const idleAppPss = measurements.idleMemory.map((m) => m.totalPssKb)
  const idleWithServicePss = measurements.idleMemory.map((m) => m.totalWithSharedServicePssKb)
  const allReplayMem = [
    ...measurements.replays.flatMap((r) => r.memorySamples ?? []),
    ...(measurements.activeReplayMemory?.samples ?? []),
  ]
  const peakAppPss = allReplayMem.map((m) => m.totalPssKb)
  const peakWithServicePss = allReplayMem.map((m) => m.totalWithSharedServicePssKb)

  return {
    host,
    packageName: measurements.packageName,
    activity: measurements.activity,
    installedReadableDuKb: measurements.installedReadableDuKb,
    installedFilesListing: measurements.installedFilesListing,
    apk: {
      arm64: arm64Apk,
      x86_64: x64Apk,
    },
    startup: {
      firstInstall,
      coldCount: coldRuns.length,
      launchToNavigationMs: stats(coldRuns.map((s) => s.launchToNavigationMs)),
      launchToPaintMs: stats(coldRuns.map((s) => s.launchToPaintMs)),
      launchToInputMs: stats(coldRuns.map((s) => s.launchToInputMs)),
      firstContentfulPaintMs: stats(coldRuns.map((s) => s.firstContentfulPaintMs)),
      firstInputMs: stats(coldRuns.map((s) => s.firstInputMs)),
      amStartTotalTimeMs: stats(coldRuns.map((s) => s.amStartTotalTimeMs)),
      activityDisplayedMs: stats(coldRuns.map((s) => s.activityDisplayedMs)),
      coldStartNoDevtoolsCheck: measurements.coldStartNoDevtoolsCheck,
    },
    sqliteRoundTripMs: stats(measurements.replays.map((r) => r.sqliteRoundTripMs)),
    normalReplays: {
      count: normalReplays.length,
      firstTextVisibleMs: stats(normalReplays.map((r) => r.firstTextVisibleMs)),
      scrollFrameCount: stats(normalReplays.map((r) => r.scrollFrameCount)),
      scrollFrameMedianMs: stats(normalReplays.map((r) => r.scrollFrameMedianMs)),
      scrollFrameP95Ms: stats(normalReplays.map((r) => r.scrollFrameP95Ms)),
      rawReports: normalReplays.map(stripMemorySamples),
    },
    failedReplay: failedReplay ? stripMemorySamples(failedReplay) : null,
    interruptedReplay: interruptedReplay ? stripMemorySamples(interruptedReplay) : null,
    memoryKb: {
      idleAppAndRendererMedian: percentileNearestRank(idleAppPss, 0.5),
      idleAppAndRendererMax: Math.max(...idleAppPss),
      idleWithSharedServiceMedian: percentileNearestRank(idleWithServicePss, 0.5),
      peakAppAndRenderer: Math.max(...peakAppPss),
      peakWithSharedService: Math.max(...peakWithServicePss),
      idleSamples: measurements.idleMemory,
      activeReplaySamples: measurements.activeReplayMemory?.samples ?? [],
    },
    device: measurements.device,
  }
}

const tauri = await summarizeHost('Tauri')
const maui = await summarizeHost('MAUI')
const summary = { generatedAt: new Date().toISOString(), Tauri: tauri, MAUI: maui }
await writeFile(path.join(outputDir, 'summary.json'), JSON.stringify(summary, null, 2) + '\n')
process.stdout.write(
  JSON.stringify(
    {
      arm64ApkBytes: { Tauri: tauri.apk.arm64.downloadBytes, MAUI: maui.apk.arm64.downloadBytes },
      x64ApkBytes: { Tauri: tauri.apk.x86_64.downloadBytes, MAUI: maui.apk.x86_64.downloadBytes },
      coldLaunchToPaintMedianMs: {
        Tauri: tauri.startup.launchToPaintMs.median,
        MAUI: maui.startup.launchToPaintMs.median,
      },
      coldLaunchToInputMedianMs: {
        Tauri: tauri.startup.launchToInputMs.median,
        MAUI: maui.startup.launchToInputMs.median,
      },
      sqliteMedianMs: {
        Tauri: tauri.sqliteRoundTripMs.median,
        MAUI: maui.sqliteRoundTripMs.median,
      },
      firstTextMedianMs: {
        Tauri: tauri.normalReplays.firstTextVisibleMs.median,
        MAUI: maui.normalReplays.firstTextVisibleMs.median,
      },
      scrollMedianMs: {
        Tauri: tauri.normalReplays.scrollFrameMedianMs.median,
        MAUI: maui.normalReplays.scrollFrameMedianMs.median,
      },
      idlePssKb: {
        Tauri: tauri.memoryKb.idleAppAndRendererMedian,
        MAUI: maui.memoryKb.idleAppAndRendererMedian,
      },
      peakPssKb: {
        Tauri: tauri.memoryKb.peakAppAndRenderer,
        MAUI: maui.memoryKb.peakAppAndRenderer,
      },
    },
    null,
    2
  ) + '\n'
)
