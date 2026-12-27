export const MIN_VOTE_COUNT = 50
export const MIN_RUNTIME_MINUTES = 60
export const CAST_LIMIT = 15
export const MIN_PERSON_CREDITS = 8

export function credentialsFrom(env) {
  const apiKey = typeof env.TMDB_API_KEY === 'string' ? env.TMDB_API_KEY.trim() : ''
  const token = typeof env.TMDB_READ_ACCESS_TOKEN === 'string' ? env.TMDB_READ_ACCESS_TOKEN.trim() : ''
  if (!apiKey && !token) return null
  return { apiKey, token }
}

export function redact(text, creds) {
  let out = String(text)
  for (const secret of [creds?.apiKey, creds?.token]) {
    if (secret) out = out.split(secret).join('[redacted]')
  }
  return out
}

function dedupePeople(rows, keep) {
  const seen = new Set()
  const people = []
  for (const row of rows || []) {
    if (!row?.id || !row.name || !keep(row) || seen.has(row.id)) continue
    seen.add(row.id)
    people.push(row)
  }
  return people
}

export function mapMovie(detail, options = {}) {
  if (!detail || detail.original_language !== 'hi') return null
  if (detail.adult === true || detail.video === true) return null
  const minRuntime = options.minRuntime ?? MIN_RUNTIME_MINUTES
  const minVoteCount = options.minVoteCount ?? MIN_VOTE_COUNT
  if (typeof detail.runtime !== 'number' || detail.runtime < minRuntime) return null
  if ((detail.vote_count ?? 0) < minVoteCount) return null
  const year = Number(String(detail.release_date || '').slice(0, 4))
  if (!year) return null

  const directors = dedupePeople(detail.credits?.crew, (row) => row.job === 'Director')
  const composers = dedupePeople(detail.credits?.crew, (row) => row.job === 'Original Music Composer')
  const cast = (detail.credits?.cast || [])
    .filter((row) => row?.id && row.name && Number.isInteger(row.order) && row.order < CAST_LIMIT)
    .sort((a, b) => a.order - b.order)
    .filter((row, index, list) => list.findIndex((other) => other.id === row.id) === index)
    .map((row) => ({ tmdbId: row.id, name: row.name, order: row.order }))

  const alternativeTitles = []
  if (detail.original_title) alternativeTitles.push(detail.original_title)
  for (const row of detail.alternative_titles?.titles || []) {
    if (row?.title) alternativeTitles.push(row.title)
  }

  return {
    tmdbId: detail.id,
    title: detail.title,
    originalTitle: detail.original_title || detail.title,
    year,
    popularity: detail.popularity ?? 0,
    voteCount: detail.vote_count ?? 0,
    runtime: detail.runtime,
    directors: directors.map((row) => ({ tmdbId: row.id, name: row.name })),
    cast,
    composers: composers.map((row) => ({ tmdbId: row.id, name: row.name, job: row.job })),
    alternativeTitles: [...new Set(alternativeTitles)].filter((title) => title && title !== detail.title).sort((a, b) => a.localeCompare(b)),
  }
}

export function mapPerson(detail) {
  if (!detail?.id || !detail.name) return null
  const alsoKnownAs = [...new Set((detail.also_known_as || [])
    .filter((name) => typeof name === 'string' && name.trim()))]
    .sort((a, b) => a.localeCompare(b))
  return { tmdbId: detail.id, name: detail.name, alsoKnownAs }
}

export function peopleToFetch(films, minCredits = MIN_PERSON_CREDITS) {
  const counts = new Map()
  for (const film of films) {
    const ids = new Set()
    for (const person of [...(film.directors || []), ...(film.cast || []), ...(film.composers || [])]) {
      if (person?.tmdbId) ids.add(person.tmdbId)
    }
    for (const id of ids) counts.set(id, (counts.get(id) || 0) + 1)
  }
  return [...counts.entries()]
    .filter(([, count]) => count >= minCredits)
    .map(([id]) => id)
    .sort((a, b) => a - b)
}
