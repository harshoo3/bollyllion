#!/usr/bin/env node
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { SCHEDULE_DAYS, istToday, writeSchedule } from './lib/catalog.mjs'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))

function isDirectRun() {
  const entry = process.argv[1]
  if (!entry) return false
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return import.meta.url === pathToFileURL(entry).href
  }
}

function argument(name, fallback) {
  const index = process.argv.indexOf(name)
  if (index === -1 || !process.argv[index + 1]) return fallback
  return process.argv[index + 1]
}

function readJson(path, label) {
  if (!existsSync(path)) {
    console.error(`Missing ${label} at ${path}.`)
    if (label === 'snapshot') {
      console.error('Run scripts/import-tmdb.mjs after setting TMDB_API_KEY or TMDB_READ_ACCESS_TOKEN.')
    }
    process.exit(1)
  }
  return JSON.parse(readFileSync(path, 'utf8'))
}

function main() {
  const snapshotPath = resolve(argument('--snapshot', `${repoRoot}/data/tmdb-snapshot.json`))
  const overridesPath = resolve(argument('--overrides', `${repoRoot}/data/overrides.json`))
  const outDir = resolve(argument('--out', `${repoRoot}/data/schedule`))
  const startDate = argument('--from', istToday())
  const days = Number(argument('--days', String(SCHEDULE_DAYS)))
  const snapshot = readJson(snapshotPath, 'snapshot')
  const overrides = readJson(overridesPath, 'overrides')
  try {
    const result = writeSchedule({
      snapshot,
      overrides,
      outDir,
      startDate,
      days,
      now: new Date(),
    })
    console.error(`schedule written ${result.written.length}, left untouched ${result.skipped.length}`)
  } catch (error) {
    console.error(error.message || error)
    process.exit(1)
  }
}

if (isDirectRun()) main()
