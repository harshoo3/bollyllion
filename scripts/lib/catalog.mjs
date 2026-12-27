import { mkdirSync, readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs'
import { join } from 'node:path'

export const TIERS = ['Obvious', 'Familiar', 'Offbeat', 'Deep cut', 'Showstopper']
export const POINTS = {
  Obvious: 10,
  Familiar: 25,
  Offbeat: 50,
  'Deep cut': 80,
  Showstopper: 100,
}
export const SCHEDULE_DAYS = 180
export const COOLDOWN_DAYS = 45
export const MIN_ANSWERS = 8
export const MIN_TIERS = 4
export const MAX_PUBLISHED = 20
export const STARRING_BILLING = 8

const FAME = Object.fromEntries(TIERS.map((tier, index) => [tier, index]))
const PROMPTS = [
  ['director', 'Name a Hindi film directed by '],
  ['actor', 'Name a Hindi film starring '],
  ['composer', 'Name a Hindi film with music by '],
  ['decade', 'Name a Hindi film from the '],
]

export function normalizeName(value) {
  return String(value)
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

export function istToday(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(now)
}

export function addDays(isoDate, days) {
  const [year, month, day] = isoDate.split('-').map(Number)
  const date = new Date(Date.UTC(year, month - 1, day + days))
  return date.toISOString().slice(0, 10)
}

export function daysBetween(earlier, later) {
  const start = Date.parse(`${earlier}T00:00:00Z`)
  const end = Date.parse(`${later}T00:00:00Z`)
  return Math.round((end - start) / 86400000)
}

export function decadeLabel(year) {
  return `${Math.floor(year / 10) * 10}s`
}

export function isSnapshotFresh(fetchedAt, now, months = 6) {
  const fetched = new Date(fetchedAt)
  if (Number.isNaN(fetched.getTime())) return false
  const limit = new Date(fetched.getTime())
  limit.setUTCMonth(limit.getUTCMonth() + months)
  return now.getTime() <= limit.getTime()
}

export function showstopperFact(film) {
  const names = (film.directors || []).map((person) => person.name).filter(Boolean)
  if (names.length === 0) return String(film.year)
  return `${film.year}, ${names.join(', ')}`
}

function byPopularity(a, b) {
  return (b.popularity ?? 0) - (a.popularity ?? 0)
    || (b.voteCount ?? 0) - (a.voteCount ?? 0)
    || (a.tmdbId ?? 0) - (b.tmdbId ?? 0)
}

function splitEven(items, parts) {
  const buckets = Array.from({ length: parts }, () => [])
  const base = Math.floor(items.length / parts)
  let remainder = items.length % parts
  let index = 0
  for (let part = 0; part < parts; part += 1) {
    const size = base + (remainder > 0 ? 1 : 0)
    if (remainder > 0) remainder -= 1
    buckets[part] = items.slice(index, index + size)
    index += size
  }
  return buckets
}

function toAnswer(film, tier) {
  return {
    name: film.title,
    aliases: [...(film.aliases || [])],
    tier,
    points: POINTS[tier],
    fact: tier === 'Showstopper' ? showstopperFact(film) : null,
    tmdbId: film.tmdbId,
    popularity: film.popularity ?? 0,
    year: film.year,
  }
}

export function assignTiers(films) {
  const sorted = films.slice().sort(byPopularity)
  if (sorted.length < MIN_ANSWERS) return { ok: false, reason: 'too-few', answers: [] }
  const showstopper = sorted[sorted.length - 1]
  const buckets = splitEven(sorted.slice(0, -1), 4)
  const answers = []
  ;['Obvious', 'Familiar', 'Offbeat', 'Deep cut'].forEach((tier, index) => {
    for (const film of buckets[index]) answers.push(toAnswer(film, tier))
  })
  answers.push(toAnswer(showstopper, 'Showstopper'))
  if (!isPlayable(answers)) return { ok: false, reason: 'tiers', answers }
  return { ok: true, answers }
}

export function isPlayable(answers) {
  if (!answers || answers.length < MIN_ANSWERS) return false
  return new Set(answers.map((answer) => answer.tier)).size >= MIN_TIERS
}

export function sortAnswers(answers) {
  return answers.slice().sort((a, b) => {
    const tier = TIERS.indexOf(a.tier) - TIERS.indexOf(b.tier)
    if (tier) return tier
    return (b.popularity ?? 0) - (a.popularity ?? 0) || (a.tmdbId ?? 0) - (b.tmdbId ?? 0)
  })
}

export function applyTierBumps(answers, bumps) {
  const next = answers.map((answer) => {
    const bump = bumps?.get(answer.tmdbId)
    if (!bump || FAME[bump] == null) return answer
    if (FAME[bump] < FAME[answer.tier]) {
      return {
        ...answer,
        tier: bump,
        points: POINTS[bump],
        fact: bump === 'Showstopper' ? answer.fact : null,
      }
    }
    return answer
  })
  return sortAnswers(next)
}

function sampleEvenly(items, count) {
  if (count >= items.length) return items.slice()
  if (count === 1) return [items[0]]
  const used = new Set()
  const picked = []
  for (let i = 0; i < count; i += 1) {
    let index = Math.round((i * (items.length - 1)) / (count - 1))
    while (used.has(index) && index < items.length - 1) index += 1
    used.add(index)
    picked.push(items[index])
  }
  return picked
}

export function capAnswers(answers, limit = MAX_PUBLISHED) {
  const ordered = sortAnswers(answers)
  if (ordered.length <= limit) return ordered
  const groups = new Map(TIERS.map((tier) => [tier, []]))
  for (const answer of ordered) groups.get(answer.tier)?.push(answer)
  const present = TIERS.filter((tier) => groups.get(tier).length > 0)
  const take = new Map(present.map((tier) => [tier, 1]))
  let left = limit - present.length
  const room = (tier) => groups.get(tier).length - take.get(tier)
  while (left > 0) {
    const next = present
      .filter((tier) => room(tier) > 0)
      .sort((a, b) => room(b) - room(a) || TIERS.indexOf(a) - TIERS.indexOf(b))[0]
    if (!next) break
    take.set(next, take.get(next) + 1)
    left -= 1
  }
  const picked = []
  for (const tier of TIERS) {
    const count = take.get(tier) || 0
    if (count > 0) picked.push(...sampleEvenly(groups.get(tier), count))
  }
  return picked
}

function uniqueAliases(title, aliases) {
  const seen = new Set()
  const titleKey = normalizeName(title)
  const out = []
  for (const alias of aliases) {
    if (typeof alias !== 'string') continue
    const trimmed = alias.trim()
    const key = normalizeName(trimmed)
    if (!key || key === titleKey || seen.has(key)) continue
    seen.add(key)
    out.push(trimmed)
  }
  out.sort((a, b) => a.localeCompare(b))
  return out
}

function rowMatches(row, { tmdbId, name }) {
  if (row.tmdbId != null && tmdbId != null && row.tmdbId === tmdbId) return true
  if (row.name && name && normalizeName(row.name) === normalizeName(name)) return true
  return false
}

export function prepareKnowledge(snapshot, overrides = {}) {
  const minVotes = snapshot.scope?.minVoteCount ?? 50
  const drops = overrides.drop || []
  const aliasRows = overrides.aliases || []
  const bumpRows = overrides.tierBumps || []
  const personDropped = (person) => drops.some((row) => row.kind === 'person' && rowMatches(row, person))
  const films = []
  const bumps = new Map()

  for (const source of snapshot.films || []) {
    if ((source.voteCount ?? 0) < minVotes) continue
    if (drops.some((row) => row.kind === 'film' && rowMatches(row, { tmdbId: source.tmdbId, name: source.title }))) continue
    const film = {
      ...source,
      directors: (source.directors || []).filter((person) => !personDropped(person)).map((person) => ({ ...person })),
      cast: (source.cast || []).filter((person) => !personDropped(person)).map((person) => ({ ...person })),
      composers: (source.composers || []).filter((person) => !personDropped(person)).map((person) => ({ ...person })),
      alternativeTitles: [...(source.alternativeTitles || [])],
    }
    const extra = []
    if (film.originalTitle) extra.push(film.originalTitle)
    extra.push(...film.alternativeTitles)
    for (const row of aliasRows) {
      if (row.kind === 'film' && rowMatches(row, { tmdbId: film.tmdbId, name: film.title })) {
        extra.push(...(row.aliases || []))
      }
    }
    film.aliases = uniqueAliases(film.title, extra)
    const bump = bumpRows.find((row) => rowMatches(row, { tmdbId: film.tmdbId, name: film.title }))
    if (bump?.tier && FAME[bump.tier] != null) bumps.set(film.tmdbId, bump.tier)
    films.push(film)
  }

  const people = (snapshot.people || []).filter((person) => !personDropped(person)).map((person) => {
    const extra = [...(person.alsoKnownAs || [])]
    for (const row of aliasRows) {
      if (row.kind === 'person' && rowMatches(row, { tmdbId: person.tmdbId, name: person.name })) {
        extra.push(...(row.aliases || []))
      }
    }
    return {
      tmdbId: person.tmdbId,
      name: person.name,
      alsoKnownAs: uniqueAliases(person.name, extra),
    }
  })

  return { fetchedAt: snapshot.fetchedAt, films, people, bumps }
}

function addFilm(groups, role, label, film) {
  if (!label) return
  const subjectKey = `${role}:${normalizeName(label)}`
  let group = groups.get(subjectKey)
  if (!group) {
    group = { role, label, subjectKey, films: new Map() }
    groups.set(subjectKey, group)
  }
  group.films.set(film.tmdbId, film)
}

function promptFor(role, label) {
  const prefix = PROMPTS.find(([name]) => name === role)?.[1]
  return `${prefix}${label}`
}

function disambiguate(answers) {
  const counts = new Map()
  for (const answer of answers) {
    const key = normalizeName(answer.name)
    counts.set(key, (counts.get(key) || 0) + 1)
  }
  return answers.map((answer) => {
    if ((counts.get(normalizeName(answer.name)) || 0) < 2 || !answer.year) return answer
    return {
      ...answer,
      name: `${answer.name} (${answer.year})`,
      aliases: uniqueAliases(`${answer.name} (${answer.year})`, [answer.name, ...answer.aliases]),
    }
  })
}

function publishAnswers(answers) {
  return answers.map((answer) => ({
    name: answer.name,
    aliases: [...answer.aliases],
    tier: answer.tier,
    points: answer.points,
    fact: answer.fact ?? null,
  }))
}

export function buildCandidates(knowledge) {
  const groups = new Map()
  for (const film of knowledge.films) {
    for (const director of film.directors) addFilm(groups, 'director', director.name, film)
    for (const actor of film.cast) {
      if (Number.isInteger(actor.order) && actor.order < STARRING_BILLING) addFilm(groups, 'actor', actor.name, film)
    }
    for (const composer of film.composers) {
      if (composer.job === 'Original Music Composer') addFilm(groups, 'composer', composer.name, film)
    }
    if (film.year) addFilm(groups, 'decade', decadeLabel(film.year), film)
  }

  const candidates = []
  for (const group of groups.values()) {
    const tiered = assignTiers([...group.films.values()])
    if (!tiered.ok) continue
    const bumped = applyTierBumps(tiered.answers, knowledge.bumps)
    if (!isPlayable(bumped)) continue
    const capped = capAnswers(bumped)
    if (!isPlayable(capped)) continue
    candidates.push({
      template: group.role,
      subjectKey: group.subjectKey,
      prompt: promptFor(group.role, group.label),
      answers: publishAnswers(disambiguate(capped)),
    })
  }
  candidates.sort((a, b) => a.subjectKey.localeCompare(b.subjectKey) || a.template.localeCompare(b.template))
  return candidates
}

function hashSeed(value) {
  let hash = 2166136261
  const text = String(value)
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

function mulberry32(seed) {
  let state = seed >>> 0
  return function next() {
    state = (state + 0x6D2B79F5) | 0
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296
  }
}

function shuffle(items, random) {
  const copy = items.slice()
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1))
    ;[copy[i], copy[j]] = [copy[j], copy[i]]
  }
  return copy
}

export function pickPrompts(candidates, { seed, count = 5, blocked = new Set() }) {
  const available = candidates.filter((candidate) => !blocked.has(candidate.subjectKey))
  const random = mulberry32(hashSeed(seed))
  const shuffled = shuffle(available, random)
  const templateOrder = shuffle(PROMPTS.map(([role]) => role), random)
  const picked = []
  const used = new Set()
  for (const template of templateOrder) {
    const found = shuffled.find((candidate) => candidate.template === template && !used.has(candidate.subjectKey))
    if (!found) continue
    picked.push(found)
    used.add(found.subjectKey)
  }
  for (const candidate of shuffled) {
    if (picked.length >= count) break
    if (used.has(candidate.subjectKey)) continue
    picked.push(candidate)
    used.add(candidate.subjectKey)
  }
  if (picked.length < count) {
    return { ok: false, prompts: picked.slice(0, count), reason: `only ${picked.length} prompts available` }
  }
  return { ok: true, prompts: picked.slice(0, count) }
}

export function subjectKeyFromPrompt(prompt) {
  for (const [role, prefix] of PROMPTS) {
    if (prompt.startsWith(prefix)) return `${role}:${normalizeName(prompt.slice(prefix.length))}`
  }
  return null
}

export function subjectsBlocked(history, date, cooldown = COOLDOWN_DAYS) {
  const blocked = new Set()
  for (const row of history) {
    const gap = daysBetween(row.date, date)
    if (gap > 0 && gap <= cooldown) {
      for (const key of row.keys) blocked.add(key)
    }
  }
  return blocked
}

function keysFromRaw(raw) {
  try {
    const document = JSON.parse(raw)
    const keys = new Set()
    for (const prompt of document.prompts || []) {
      const key = subjectKeyFromPrompt(prompt.prompt || '')
      if (key) keys.add(key)
    }
    return keys
  } catch {
    return new Set()
  }
}

function dayDocument(date, prompts) {
  return {
    date,
    prompts: prompts.map((prompt) => ({
      prompt: prompt.prompt,
      answers: prompt.answers,
    })),
  }
}

export function writeSchedule(options) {
  const days = options.days ?? SCHEDULE_DAYS
  const now = options.now ?? new Date()
  const knowledge = prepareKnowledge(options.snapshot, options.overrides || {})
  const candidates = buildCandidates(knowledge)
  const history = []
  const written = []
  const skipped = []
  let freshnessChecked = false

  for (let offset = 0; offset < days; offset += 1) {
    const date = addDays(options.startDate, offset)
    const file = join(options.outDir, `${date}.json`)
    if (existsSync(file)) {
      skipped.push(file)
      history.push({ date, keys: keysFromRaw(readFileSync(file, 'utf8')) })
      continue
    }
    if (!freshnessChecked) {
      if (!isSnapshotFresh(options.snapshot.fetchedAt, now)) {
        throw new Error('Snapshot is older than six months. Refusing to create new schedule days.')
      }
      freshnessChecked = true
    }
    const picked = pickPrompts(candidates, {
      seed: date,
      count: 5,
      blocked: subjectsBlocked(history, date),
    })
    if (!picked.ok) {
      throw new Error(`Could not fill ${date}: ${picked.reason}. A later import with a deeper catalog is required.`)
    }
    mkdirSync(options.outDir, { recursive: true })
    const body = `${JSON.stringify(dayDocument(date, picked.prompts), null, 2)}\n`
    const temporary = `${file}.tmp`
    writeFileSync(temporary, body)
    renameSync(temporary, file)
    written.push(file)
    history.push({ date, keys: new Set(picked.prompts.map((prompt) => prompt.subjectKey)) })
  }

  return { written, skipped }
}
