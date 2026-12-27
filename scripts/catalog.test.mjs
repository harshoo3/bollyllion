import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, existsSync, statSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

import {
  POINTS,
  SCHEDULE_DAYS,
  applyTierBumps,
  assignTiers,
  buildCandidates,
  capAnswers,
  isPlayable,
  isSnapshotFresh,
  prepareKnowledge,
  subjectKeyFromPrompt,
  subjectsBlocked,
  writeSchedule,
} from './lib/catalog.mjs'
import { credentialsFrom, mapMovie, peopleToFetch, redact } from './lib/tmdb.mjs'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const NOW = new Date('2026-12-27T08:00:00.000Z')
const FETCHED = '2026-12-01T00:00:00.000Z'

function emptyOverrides() {
  return { aliases: [], drop: [], tierBumps: [] }
}

function film(fields) {
  return {
    tmdbId: fields.tmdbId,
    title: fields.title,
    originalTitle: fields.originalTitle || fields.title,
    year: fields.year,
    popularity: fields.popularity,
    voteCount: fields.voteCount ?? 80,
    runtime: fields.runtime ?? 140,
    directors: fields.directors,
    cast: fields.cast || [],
    composers: fields.composers || [],
    alternativeTitles: fields.alternativeTitles || [],
  }
}

function rankedFilms(count, directorName = 'Aditya Chopra') {
  return Array.from({ length: count }, (_, i) => film({
    tmdbId: i + 1,
    title: `Film ${String(i).padStart(2, '0')}`,
    year: 1990 + i,
    popularity: 100 - i,
    directors: [{ tmdbId: 50, name: directorName }],
  }))
}

function groupSnapshot() {
  const directors = [1, 2, 3, 4].map((id) => ({ tmdbId: id, name: `Director ${id}` }))
  const actors = [11, 12, 13, 14].map((id) => ({ tmdbId: id, name: `Actor ${id}` }))
  const composers = [21, 22, 23, 24].map((id) => ({ tmdbId: id, name: `Composer ${id}` }))
  const decades = [1990, 2000, 2010, 2020]
  const films = []
  let id = 100
  for (let g = 0; g < 4; g += 1) {
    for (let i = 0; i < 8; i += 1) {
      films.push(film({
        tmdbId: id,
        title: `${directors[g].name} Picture ${i}`,
        year: decades[g] + i,
        popularity: 1000 - (g * 100) - i,
        directors: [directors[g]],
        cast: [{ ...actors[g], order: 0 }],
        composers: [{ ...composers[g], job: 'Original Music Composer' }],
      }))
      id += 1
    }
  }
  return {
    fetchedAt: FETCHED,
    source: 'tmdb',
    scope: { minVoteCount: 50, minRuntimeMinutes: 60 },
    films,
    people: [],
  }
}

function scheduleOptions(snapshot, outDir, extra = {}) {
  return {
    snapshot,
    overrides: emptyOverrides(),
    outDir,
    startDate: '2026-12-27',
    days: 1,
    now: NOW,
    ...extra,
  }
}

test('ranks answers from most popular to least popular', () => {
  const result = assignTiers(rankedFilms(10))
  assert.equal(result.ok, true)
  const obvious = result.answers.filter((answer) => answer.tier === 'Obvious')
  assert.equal(obvious[0].name, 'Film 00')
  assert.equal(obvious[0].points, POINTS.Obvious)
  const showstopper = result.answers.find((answer) => answer.tier === 'Showstopper')
  assert.equal(showstopper.name, 'Film 09')
  assert.equal(showstopper.points, 100)
  assert.equal(showstopper.fact, '1999, Aditya Chopra')
  for (const tier of ['Obvious', 'Familiar', 'Offbeat', 'Deep cut', 'Showstopper']) {
    assert.equal(result.answers.some((answer) => answer.tier === tier), true, tier)
    assert.equal(POINTS[tier] > 0, true)
  }
  assert.equal(result.answers.find((answer) => answer.tier === 'Familiar').fact, null)
})

test('two directors share a showstopper fact', () => {
  const films = rankedFilms(8)
  films[7] = {
    ...films[7],
    directors: [
      { tmdbId: 1, name: 'Aditya Chopra' },
      { tmdbId: 2, name: 'Yash Chopra' },
    ],
  }
  const showstopper = assignTiers(films).answers.find((answer) => answer.tier === 'Showstopper')
  assert.equal(showstopper.fact, '1997, Aditya Chopra, Yash Chopra')
})

test('skips a question with fewer than 8 answers', () => {
  assert.equal(assignTiers(rankedFilms(7)).ok, false)
  const snapshot = groupSnapshot()
  snapshot.films.push(...rankedFilms(3, 'Thin Director').map((entry, index) => ({
    ...entry,
    tmdbId: 9000 + index,
    title: `Thin Picture ${index}`,
    directors: [{ tmdbId: 77, name: 'Thin Director' }],
    cast: [{ tmdbId: 78, name: 'Thin Actor', order: 0 }],
    composers: [{ tmdbId: 79, name: 'Thin Composer', job: 'Original Music Composer' }],
  })))
  const prompts = buildCandidates(prepareKnowledge(snapshot, emptyOverrides())).map((candidate) => candidate.prompt)
  assert.equal(prompts.some((prompt) => prompt.includes('Thin Director')), false)
  assert.equal(prompts.some((prompt) => prompt.includes('Thin Actor')), false)
  assert.equal(prompts.some((prompt) => prompt.includes('Thin Composer')), false)
})

test('skips a question that cannot fill 4 tiers', () => {
  const films = rankedFilms(8)
  const tiered = assignTiers(films)
  assert.equal(tiered.ok, true)
  const bumps = new Map(films.slice(2).map((entry) => [entry.tmdbId, 'Obvious']))
  const bumped = applyTierBumps(tiered.answers, bumps)
  assert.equal(isPlayable(bumped), false)

  const snapshot = groupSnapshot()
  const firstDirector = snapshot.films.filter((entry) => entry.directors[0].name === 'Director 1')
  const overrides = {
    ...emptyOverrides(),
    tierBumps: firstDirector.slice(2).map((entry) => ({ name: entry.title, tier: 'Obvious' })),
  }
  const prompts = buildCandidates(prepareKnowledge(snapshot, overrides)).map((candidate) => candidate.prompt)
  assert.equal(prompts.includes('Name a Hindi film directed by Director 1'), false)
  assert.equal(prompts.includes('Name a Hindi film directed by Director 2'), true)
})

test('caps a broad list at 20 answers taken from every tier', () => {
  const tiered = assignTiers(rankedFilms(30, 'Wide Director'))
  const capped = capAnswers(tiered.answers, 20)
  assert.equal(capped.length, 20)
  for (const tier of ['Obvious', 'Familiar', 'Offbeat', 'Deep cut', 'Showstopper']) {
    assert.equal(capped.some((answer) => answer.tier === tier), true, tier)
  }
  assert.equal(capped.find((answer) => answer.tier === 'Showstopper').name, 'Film 29')
  assert.equal(capped.find((answer) => answer.tier === 'Obvious').name, 'Film 00')
})

test('films under the vote floor cannot become answers', () => {
  const snapshot = groupSnapshot()
  snapshot.films.push(film({
    tmdbId: 9999,
    title: 'One Vote Stub',
    year: 1990,
    popularity: 0.01,
    voteCount: 1,
    directors: [{ tmdbId: 1, name: 'Director 1' }],
    cast: [{ tmdbId: 11, name: 'Actor 11', order: 0 }],
    composers: [{ tmdbId: 21, name: 'Composer 21', job: 'Original Music Composer' }],
  }))
  const names = buildCandidates(prepareKnowledge(snapshot, emptyOverrides()))
    .flatMap((candidate) => candidate.answers)
    .map((answer) => answer.name)
  assert.equal(names.includes('One Vote Stub'), false)
})

test('a date always rebuilds the same five prompts', () => {
  const snapshot = groupSnapshot()
  const first = mkdtempSync(join(tmpdir(), 'bolly-a-'))
  const second = mkdtempSync(join(tmpdir(), 'bolly-b-'))
  writeSchedule(scheduleOptions(snapshot, first, { days: 2 }))
  writeSchedule(scheduleOptions(snapshot, second, { days: 2 }))
  const dayOne = '2026-12-27.json'
  const dayTwo = '2026-12-28.json'
  assert.equal(readFileSync(join(first, dayOne), 'utf8'), readFileSync(join(second, dayOne), 'utf8'))
  assert.equal(readFileSync(join(first, dayTwo), 'utf8'), readFileSync(join(second, dayTwo), 'utf8'))

  const original = readFileSync(join(first, dayTwo), 'utf8')
  const document = JSON.parse(original)
  assert.equal(document.date, '2026-12-28')
  assert.equal(document.prompts.length, 5)
  rmSync(join(first, dayTwo))
  writeSchedule(scheduleOptions(snapshot, first, { days: 2 }))
  assert.equal(readFileSync(join(first, dayTwo), 'utf8'), original)

  const text = original
  assert.equal(text.includes('tmdbId'), false)
  assert.equal(text.includes('popularity'), false)
  assert.equal(text.includes('"template"'), false)
  const answer = document.prompts[0].answers[0]
  assert.equal(typeof answer.name, 'string')
  assert.equal(Array.isArray(answer.aliases), true)
  assert.equal(typeof answer.tier, 'string')
  assert.equal(typeof answer.points, 'number')
  assert.equal('fact' in answer, true)
})

test('an existing schedule file is not rewritten', () => {
  const outDir = mkdtempSync(join(tmpdir(), 'bolly-keep-'))
  const file = join(outDir, '2026-12-27.json')
  const sentinel = '{"sentinel":true}\n'
  writeFileSync(file, sentinel)
  const before = statSync(file).mtimeMs
  const result = writeSchedule(scheduleOptions(groupSnapshot(), outDir))
  assert.deepEqual(result.written, [])
  assert.deepEqual(result.skipped, [file])
  assert.equal(readFileSync(file, 'utf8'), sentinel)
  assert.equal(statSync(file).mtimeMs, before)
})

test('does not reuse a subject from the previous 45 days', () => {
  const outDir = mkdtempSync(join(tmpdir(), 'bolly-cool-'))
  writeSchedule(scheduleOptions(groupSnapshot(), outDir, { days: 2 }))
  const keysFor = (name) => JSON.parse(readFileSync(join(outDir, name), 'utf8'))
    .prompts
    .map((prompt) => subjectKeyFromPrompt(prompt.prompt))
  const first = keysFor('2026-12-27.json')
  const second = keysFor('2026-12-28.json')
  assert.equal(first.length, 5)
  assert.equal(new Set(first).size, 5)
  for (const key of first) assert.equal(second.includes(key), false, key)

  const history = [{ date: '2026-01-01', keys: new Set(['director:a']) }]
  assert.equal(subjectsBlocked(history, '2026-02-15').has('director:a'), true)
  assert.equal(subjectsBlocked(history, '2026-02-16').has('director:a'), false)
})

test('refuses to create days from a snapshot older than six months', () => {
  const outDir = mkdtempSync(join(tmpdir(), 'bolly-stale-'))
  const snapshot = groupSnapshot()
  snapshot.fetchedAt = '2020-01-01T00:00:00.000Z'
  assert.throws(
    () => writeSchedule(scheduleOptions(snapshot, outDir)),
    /six months/,
  )
  assert.equal(existsSync(join(outDir, '2026-12-27.json')), false)
  assert.equal(isSnapshotFresh('2026-06-27T00:00:00.000Z', new Date('2026-12-27T00:00:00.000Z')), true)
  assert.equal(isSnapshotFresh('2026-06-26T00:00:00.000Z', new Date('2026-12-27T00:00:00.000Z')), false)
})

test('override aliases and drops change the accepted list', () => {
  const snapshot = groupSnapshot()
  const target = snapshot.films.find((entry) => entry.directors[0].name === 'Director 1')
  target.title = 'Dilwale Dulhania Le Jayenge'
  target.originalTitle = 'Dilwale Dulhania Le Jayenge'
  const dropped = snapshot.films.find((entry) => entry.title === 'Director 2 Picture 3')
  const overrides = {
    aliases: [
      { kind: 'person', name: 'Shah Rukh Khan', aliases: ['SRK'] },
      { kind: 'film', name: 'Dilwale Dulhania Le Jayenge', aliases: ['DDLJ'] },
    ],
    drop: [{ kind: 'film', name: dropped.title }],
    tierBumps: [],
  }
  const answers = buildCandidates(prepareKnowledge(snapshot, overrides))
    .flatMap((candidate) => candidate.answers)
  const ddlj = answers.find((answer) => answer.name === 'Dilwale Dulhania Le Jayenge')
  assert.ok(ddlj)
  assert.equal(ddlj.aliases.includes('DDLJ'), true)
  assert.equal(answers.some((answer) => answer.name === dropped.title), false)
})

test('the override file records aliases, drops, and tier bumps', () => {
  const overrides = JSON.parse(readFileSync(join(repoRoot, 'data/overrides.json'), 'utf8'))
  assert.equal(Array.isArray(overrides.aliases), true)
  assert.equal(Array.isArray(overrides.drop), true)
  assert.equal(Array.isArray(overrides.tierBumps), true)
  const srk = overrides.aliases.find((row) => row.kind === 'person' && row.name === 'Shah Rukh Khan')
  const ddlj = overrides.aliases.find((row) => row.kind === 'film' && row.name === 'Dilwale Dulhania Le Jayenge')
  assert.equal(srk.aliases.includes('SRK'), true)
  assert.equal(ddlj.aliases.includes('DDLJ'), true)
})

test('the frozen schedule length is 180 days', () => {
  assert.equal(SCHEDULE_DAYS, 180)
})

test('maps a Hindi feature and rejects shorts, other languages, and one-vote stubs', () => {
  const detail = {
    id: 19666,
    title: 'Lagaan',
    original_title: 'लगान',
    original_language: 'hi',
    release_date: '2001-06-15',
    popularity: 12.5,
    vote_count: 400,
    runtime: 224,
    adult: false,
    video: false,
    credits: {
      cast: [
        { id: 1, name: 'Aamir Khan', order: 0 },
        { id: 2, name: 'Extra', order: 20 },
      ],
      crew: [
        { id: 3, name: 'Ashutosh Gowariker', job: 'Director' },
        { id: 4, name: 'A. R. Rahman', job: 'Original Music Composer' },
        { id: 5, name: 'Not A Composer', job: 'Music' },
      ],
    },
    alternative_titles: { titles: [{ title: 'Land Tax' }, { title: 'Lagaan' }] },
  }
  const mapped = mapMovie(detail)
  assert.equal(mapped.title, 'Lagaan')
  assert.equal(mapped.year, 2001)
  assert.equal(mapped.directors[0].name, 'Ashutosh Gowariker')
  assert.equal(mapped.composers.length, 1)
  assert.equal(mapped.composers[0].name, 'A. R. Rahman')
  assert.deepEqual(mapped.cast.map((person) => person.name), ['Aamir Khan'])
  assert.equal(mapped.alternativeTitles.includes('लगान'), true)
  assert.equal(mapped.alternativeTitles.includes('Land Tax'), true)
  assert.equal(mapped.alternativeTitles.includes('Lagaan'), false)
  assert.equal(mapMovie({ ...detail, original_language: 'en' }), null)
  assert.equal(mapMovie({ ...detail, runtime: 20 }), null)
  assert.equal(mapMovie({ ...detail, vote_count: 1 }), null)
  assert.equal(mapMovie({ ...detail, video: true }), null)
})

test('person fetches are limited to people with at least 8 credits', () => {
  const films = rankedFilms(8).map((entry) => ({
    ...entry,
    cast: [{ tmdbId: 7, name: 'Lead', order: 0 }],
    composers: [],
  }))
  films.push(film({
    tmdbId: 50,
    title: 'Side Film',
    year: 2000,
    popularity: 1,
    directors: [{ tmdbId: 8, name: 'Once' }],
    cast: [],
    composers: [],
  }))
  const ids = peopleToFetch(films, 8)
  assert.equal(ids.includes(50), true)
  assert.equal(ids.includes(7), true)
  assert.equal(ids.includes(8), false)
})

test('redact strips credentials from text', () => {
  const apiKey = 'test-api-key-value'
  const token = 'test-read-token-value'
  const cleaned = redact(`failed ${apiKey} and ${token}`, { apiKey, token })
  assert.equal(cleaned.includes(apiKey), false)
  assert.equal(cleaned.includes(token), false)
  assert.equal(credentialsFrom({}), null)
  assert.equal(credentialsFrom({ TMDB_API_KEY: '   ' }), null)
  assert.deepEqual(credentialsFrom({ TMDB_API_KEY: ' abc ' }), { apiKey: 'abc', token: '' })
})

test('import exits before any request when the environment has no TMDB key', () => {
  const env = { ...process.env }
  delete env.TMDB_API_KEY
  delete env.TMDB_READ_ACCESS_TOKEN
  const outDir = mkdtempSync(join(tmpdir(), 'bolly-import-'))
  mkdirSync(join(repoRoot, 'data'), { recursive: true })
  const snapshot = join(repoRoot, 'data/tmdb-snapshot.json')
  if (existsSync(snapshot)) rmSync(snapshot)
  const result = spawnSync(process.execPath, ['scripts/import-tmdb.mjs', '--out', join(outDir, 'snapshot.json')], {
    cwd: repoRoot,
    env,
    encoding: 'utf8',
  })
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /TMDB_API_KEY/)
  assert.match(result.stderr, /TMDB_READ_ACCESS_TOKEN/)
  assert.equal(result.stderr.includes('api_key='), false)
  assert.equal(existsSync(join(outDir, 'snapshot.json')), false)
  assert.equal(existsSync(snapshot), false)
})
