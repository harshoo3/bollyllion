#!/usr/bin/env node
import { mkdirSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  CAST_LIMIT,
  MIN_PERSON_CREDITS,
  MIN_RUNTIME_MINUTES,
  MIN_VOTE_COUNT,
  credentialsFrom,
  mapMovie,
  mapPerson,
  peopleToFetch,
  redact,
} from './lib/tmdb.mjs'

const API = 'https://api.themoviedb.org/3'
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

function sleep(ms) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms))
}

function createClient(creds) {
  const recent = []
  async function pace() {
    const now = Date.now()
    while (recent.length > 0 && now - recent[0] > 10000) recent.shift()
    if (recent.length >= 35) {
      await sleep(10000 - (now - recent[0]) + 40)
    }
    recent.push(Date.now())
  }

  async function getJson(path, params, attempt = 0) {
    await pace()
    const url = new URL(`${API}${path}`)
    for (const [key, value] of Object.entries(params || {})) {
      if (value !== undefined && value !== null) url.searchParams.set(key, String(value))
    }
    const headers = { accept: 'application/json' }
    if (creds.token) headers.authorization = `Bearer ${creds.token}`
    else url.searchParams.set('api_key', creds.apiKey)

    let response
    try {
      response = await fetch(url, { headers })
    } catch (error) {
      if (attempt < 4) {
        await sleep(400 * (attempt + 1))
        return getJson(path, params, attempt + 1)
      }
      throw new Error(`TMDB request failed for ${path}: ${redact(error?.message || error, creds)}`)
    }

    if (response.status === 429 || response.status >= 500) {
      if (attempt < 5) {
        const retryAfter = Number(response.headers.get('retry-after'))
        await sleep((Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : attempt + 1) * 1000)
        return getJson(path, params, attempt + 1)
      }
    }
    if (response.status === 404) return null
    if (!response.ok) {
      const body = await response.text()
      throw new Error(`TMDB ${response.status} for ${path}: ${redact(body, creds).slice(0, 240)}`)
    }
    return response.json()
  }

  return { getJson }
}

async function mapPool(items, limit, worker) {
  const results = new Array(items.length)
  let cursor = 0
  async function run() {
    while (cursor < items.length) {
      const index = cursor
      cursor += 1
      results[index] = await worker(items[index], index)
    }
  }
  const workers = Array.from({ length: Math.min(limit, items.length) }, () => run())
  await Promise.all(workers)
  return results
}

async function discoverMovies(client) {
  const ids = []
  let page = 1
  let totalPages = 1
  do {
    const data = await client.getJson('/discover/movie', {
      page,
      with_original_language: 'hi',
      include_adult: false,
      sort_by: 'popularity.desc',
      'vote_count.gte': MIN_VOTE_COUNT,
      'with_runtime.gte': MIN_RUNTIME_MINUTES,
    })
    if (!data) break
    totalPages = Math.min(data.total_pages || 1, 500)
    for (const movie of data.results || []) {
      if (movie?.id) ids.push(movie.id)
    }
    console.error(`discover page ${page}/${totalPages}`)
    page += 1
  } while (page <= totalPages)
  return [...new Set(ids)]
}

export async function importSnapshot(creds, outPath) {
  const fetchedAt = new Date().toISOString()
  const client = createClient(creds)
  const ids = await discoverMovies(client)
  console.error(`fetching details for ${ids.length} movies`)
  const films = []
  await mapPool(ids, 4, async (id, index) => {
    const detail = await client.getJson(`/movie/${id}`, {
      append_to_response: 'credits,alternative_titles',
      language: 'en-US',
    })
    const film = detail ? mapMovie(detail) : null
    if (film) films.push(film)
    if ((index + 1) % 100 === 0 || index + 1 === ids.length) {
      console.error(`film details ${index + 1}/${ids.length}`)
    }
  })

  films.sort((a, b) => (b.popularity ?? 0) - (a.popularity ?? 0) || a.tmdbId - b.tmdbId)
  const personIds = peopleToFetch(films, MIN_PERSON_CREDITS)
  console.error(`fetching ${personIds.length} people`)
  const people = []
  await mapPool(personIds, 4, async (id, index) => {
    const detail = await client.getJson(`/person/${id}`, { language: 'en-US' })
    const person = detail ? mapPerson(detail) : null
    if (person) people.push(person)
    if ((index + 1) % 100 === 0 || index + 1 === personIds.length) {
      console.error(`people ${index + 1}/${personIds.length}`)
    }
  })
  people.sort((a, b) => a.tmdbId - b.tmdbId)

  const snapshot = {
    fetchedAt,
    source: 'tmdb',
    scope: {
      originalLanguage: 'hi',
      media: 'movie',
      minRuntimeMinutes: MIN_RUNTIME_MINUTES,
      minVoteCount: MIN_VOTE_COUNT,
      starringBillingMax: 8,
      castStoredThroughBilling: CAST_LIMIT,
    },
    films,
    people,
  }
  mkdirSync(dirname(outPath), { recursive: true })
  const temporary = `${outPath}.tmp`
  writeFileSync(temporary, `${JSON.stringify(snapshot, null, 2)}\n`)
  renameSync(temporary, outPath)
  console.error(`wrote ${films.length} films and ${people.length} people`)
  return snapshot
}

async function main() {
  const creds = credentialsFrom(process.env)
  if (!creds) {
    console.error('Missing TMDB credentials. Set TMDB_API_KEY or TMDB_READ_ACCESS_TOKEN in the environment. The key is not written to the repo, the page, or logs.')
    process.exit(1)
  }
  const outPath = resolve(argument('--out', `${repoRoot}/data/tmdb-snapshot.json`))
  try {
    await importSnapshot(creds, outPath)
  } catch (error) {
    console.error(redact(error?.message || error, creds))
    process.exit(1)
  }
}

if (isDirectRun()) main()
