# Bollyllion: Product and Implementation Specification

Status: implementation baseline for the local MVP and offline catalog  
Repository: `harshoo3/bollyllion`  
Date: 2026-12-27  

This document is the canonical, implementation-oriented version of the
Bollyllion project plan. `PLAN.md` preserves the project-plan snapshot. This
spec records the intended behavior, boundaries, data contracts, and checks
that future work must preserve.

## 1. Product

Bollyllion is a once-a-day Hindi-film trivia game in the Krillion shape:

- five short open-ended prompts;
- 30 seconds per prompt;
- one shared puzzle per Asia/Kolkata calendar date;
- a fixed accepted-answer list for each prompt;
- more points for rarer listed answers;
- one run per browser per day;
- a saved answer board on return visits; and
- a percentile against finished players on that date.

There is no sign-in. The game does not ask for a name, email, or account and
does not use the hosting identity. A browser that returns with its cookie sees
the same board. A second device, or a browser whose site data was cleared,
looks like a new player; this limitation is accepted for the MVP.

## 2. Boundaries and principles

The app has two strictly separate planes:

1. **Authoring plane, offline.** TMDB is imported into a checked-in snapshot.
   Overrides are applied, answers are ranked, and daily puzzle files are
   generated ahead of play.
2. **Play plane, request time.** The running app reads only frozen puzzle files
   and writes the current browser's play record. It never calls TMDB, creates a
   prompt lazily, or changes a date's puzzle after publication.

The browser is a view of server state. It never decides the date, score,
deadline, or whether a day is complete. The running site must not receive the
TMDB API key.

The current repository contains the offline import and scheduler, tests, and
overrides file. The snapshot and 180 schedule documents are not present until
the operator supplies a TMDB credential through the environment and runs the
authoring commands.

## 3. Architecture

```mermaid
flowchart TB
  subgraph authoring [Authoring plane, offline]
    tmdb[TMDB Hindi-film snapshot]
    overrides[Overrides]
    knowledge[Knowledge base]
    schedule[Frozen daily puzzle files]
    tmdb --> knowledge
    overrides --> knowledge
    knowledge --> schedule
  end
  subgraph play [Play plane, request time]
    screen[Game screen]
    api[Play API]
    cookie[Anonymous player cookie]
    catalog[Puzzle catalog]
    matcher[Matcher]
    session[Session store]
    standings[Standings]
    screen --> api
    cookie --> api
    api --> catalog
    api --> matcher
    api --> session
    api --> standings
    schedule --> catalog
  end
```

### 3.1 Authoring plane

`scripts/import-tmdb.mjs` writes the TMDB snapshot. It reads
`TMDB_API_KEY` or `TMDB_READ_ACCESS_TOKEN` from the process environment only.
It must never write the credential to the repository, page, command output,
or logs. If neither variable is set, it exits before making a request.

`data/overrides.json` contains three correction types:

- `aliases`: additional accepted names for a person or film;
- `drop`: films or people to remove; and
- `tierBumps`: an exceptional film-tier override when popularity alone is
  misleading.

`scripts/build-schedule.mjs` reads the snapshot and overrides, then writes one
frozen JSON document for each date. A later import cannot change a schedule
file that already exists. The scheduler refuses to create new dates from a
snapshot older than six months.

### 3.2 Play plane

The play plane has four pieces plus an anonymous cookie:

- **Player cookie:** on the first response, the server creates a random
  HttpOnly identifier. The browser sends it automatically. The game does not
  expose it in page JavaScript and request bodies cannot select a different
  player.
- **Puzzle catalog:** computes today's IST date, loads that file, and reports
  when it is missing. It returns a prompt without accepted answers while a
  run is live and the full list only after completion.
- **Matcher:** a pure function taking typed text and one frozen answer list.
  It normalizes case, accents, punctuation, and aliases. It has no clock or
  database dependency.
- **Session store:** the only writer of play state. It stores one row per
  cookie and IST date, answer rows, current question, deadline, score, and
  completion time.
- **Standings:** after completion, counts finished scores for that date and
  produces percentile copy. It never returns another player's answer text.

## 4. Daily document contract

Each `data/schedule/YYYY-MM-DD.json` file is the contract between authoring
and play. It contains:

```json
{
  "date": "2026-12-27",
  "prompts": [
    {
      "prompt": "Name a Hindi film directed by Example Director",
      "answers": [
        {
          "name": "Example Film",
          "aliases": ["Example Film (alternate title)"],
          "tier": "Showstopper",
          "points": 100,
          "fact": "2001, Example Director"
        }
      ]
    }
  ]
}
```

There are exactly five prompts. A published answer exposes only the canonical
name, aliases, tier, points, and optional Showstopper fact. TMDB IDs,
popularity, vote counts, templates, and authoring metadata stay out of this
contract.

Schedule files are server-only data. They must not be imported into the
browser bundle.

## 5. Play lifecycle

```mermaid
stateDiagram-v2
  [*] --> Absent
  Absent --> Live: Play
  Live --> Live: Answer while questions remain
  Live --> Complete: Fifth answer stored
  Complete --> Complete: Later visit today
```

- **Absent:** no row exists. The landing page is shown and opening the site
  does not start the clock.
- **Live:** a row exists with question index `0..4` and an absolute deadline.
  Starting creates question zero with a deadline 30 seconds in the future.
- **Complete:** all five answers are stored. Later visits that day return the
  same board. Tomorrow uses a different date key.

The play row stores the date, cookie identifier, current index, running score,
current deadline, and completion time. Each answer row stores question index,
raw text, canonical match if any, tier, and points.

### 5.1 Legal transitions and idempotence

- `Play` on an absent date creates the live row.
- `Play` on a live or complete date returns that state without moving the
  deadline.
- `Answer` is accepted only for the current question.
- Submitted text is truncated to 80 characters.
- More than two seconds after the deadline, or a blank timeout, is stored as a
  miss worth zero.
- A repeated answer for an already stored question returns its stored result
  and cannot score twice.
- An answer for a future question is rejected.
- A read of an expired live question stores its miss and advances before
  returning state.
- Closing a tab does not grant another clock.

The answer insert and play update occur in one transaction while the play row
is locked. Unique constraints on `(player_id, puzzle_date)` and
`(play_id, question_index)` backstop concurrent tabs.

## 6. Time and day boundaries

The server computes the date in `Asia/Kolkata`. Clients never send a date.
Deadlines are absolute timestamps. Responses include server time and deadline;
the countdown displays their difference so a wrong laptop clock cannot add
time. The two-second grace period is applied only by the server.

At midnight IST, the next schedule file and a new date-specific session key
are used. Yesterday's board remains stored but is not shown because the MVP
has no archive screen. If today's schedule file is missing, the catalog
reports that the puzzle is not ready and no play row is created.

## 7. Scoring and standings

Answers are predetermined. A plausible title not present in the frozen list
scores zero. Matching ignores case, accents, and punctuation. Every entry can
have aliases; for example `SRK`, `Shah Rukh Khan`, and `Shahrukh Khan` may
match the same row.

| Tier | Points |
| --- | ---: |
| Obvious | 10 |
| Familiar | 25 |
| Offbeat | 50 |
| Deep cut | 80 |
| Showstopper | 100 |

Showstopper is the least-popular eligible answer in that question's list. It
also includes a one-line fact from the film row: year and director. A perfect
run is 500 points.

Rarity is calculated from TMDB popularity inside each question's own answer
list, not from player submissions. Eligible answers are sorted most popular
to least popular and split across the five tiers. A question must have at
least eight answers across at least four tiers. The published list is capped
at 20 answers while retaining answers from every present tier.

Percentile is the share of finished runs on that IST date with a strictly
lower score. Ties count in the total and are reported separately. A lone
finisher sees `You're the first player today` rather than a percentage.

## 8. TMDB catalog scope

The first import accepts the limits of the scoped TMDB query. It does not claim
to know every Hindi film ever made. A correct-looking guess that TMDB did not
return, or that falls below the vote floor, scores zero.

The import scope is:

- movies whose original language is Hindi;
- feature films, not TV episodes;
- a minimum vote count to exclude one-vote stubs;
- cleanly readable cast, director, and original music-composer credits;
- title, original title, alternative titles, year, popularity, and vote count;
- person records with TMDB's `also known as` names; and
- aliases and nicknames from `data/overrides.json`.

Song prompts are intentionally excluded because TMDB coverage is too thin to
rank songs fairly.

Films and people that TMDB gets wrong are removed or corrected through
overrides; they are not silently trusted.

## 9. TMDB license and credential rules

The free TMDB developer API is appropriate while the game has no ads, fee, or
subscription. The importer still requires a key or read token.

Rules:

1. Read credentials from environment variables only.
2. Never commit, print, or send credentials to the browser.
3. Never call TMDB from the running site.
4. Record the snapshot fetch time.
5. Refresh a snapshot within six months; reject stale snapshots for new
   schedule days.
6. The eventual page must carry a Credits section with the TMDB logo and the
   notice: “This product uses the TMDB API but is not endorsed or certified by
   TMDB.”
7. TMDB data is not used to train a model.

## 10. Prompt templates and schedule rules

The initial templates are:

- `Name a Hindi film directed by {director}`
- `Name a Hindi film starring {actor}`
- `Name a Hindi film from the {decade}`
- `Name a Hindi film with music by {composer}`

A template is usable only if it can produce at least eight answers across at
least four tiers. The date is the deterministic random seed. A day's five
prompts must not reuse the same director, actor, composer, or decade from the
previous 45 days. Existing files are left untouched. The initial schedule
horizon is 180 days.

The repository commands are:

```bash
# Requires TMDB_API_KEY or TMDB_READ_ACCESS_TOKEN in the environment.
node scripts/import-tmdb.mjs

# Builds 180 days from today's IST date by default.
node scripts/build-schedule.mjs

# Runs the offline catalog and scheduler tests.
node --test scripts/catalog.test.mjs
```

The importer writes `data/tmdb-snapshot.json`. The scheduler writes
`data/schedule/YYYY-MM-DD.json`. Neither command writes a credential.

## 11. App data model and API

The play plane is a Next.js app. In the intended app deployment:

- `cursor-app.json` declares Postgres.
- `migrations/001_plays.sql` defines `plays` and `answers`.
- `src/lib/db.ts` uses Postgres when `DATABASE_URL` is set and PGlite locally.
- the player ID is only in the HttpOnly cookie and never page JavaScript.

The required routes are:

- `GET /api/today`: landing, current question, or finished board;
- `POST /api/start`: starts an absent day;
- `POST /api/answer`: submits the current answer.

The client never sends a date or player ID.

Request flow:

1. Read the player cookie; set a random HttpOnly cookie when absent.
2. Compute today's IST date and load the frozen catalog file.
3. Read the cookie/date play row and settle an expired question on reads.
4. For a submission, match only if the question is current and the server
   window is open.
5. Commit the answer and score atomically.
6. After answer five, compute standings and return the board.

## 12. Browser information boundary

While live, a response may contain the current prompt, question number,
server time, deadline, and this player's own prior results. It must not
contain any other accepted answers.

After the fifth answer is committed, the board may contain the full accepted
lists grouped by tier, the player's picks highlighted, Showstopper facts,
total score, and percentile copy. Reloading after completion returns that
same board. Reloading during a live run returns the next unanswered question;
the short result beat is not stored separately.

## 13. Interface

The visual direction is a cinema marquee:

- near-black ground;
- maroon and gold accents;
- one focused screen and no extra modes.

Views:

1. **Landing:** title `Bollyllion`, IST date, one-line rule, and Play button.
2. **Question:** prompt, text field, submit action, and circular
   server-driven 30-second countdown.
3. **Result beat:** canonical match or miss, tier, and points, then Next.
4. **Board:** score out of 500, percentile sentence, all five prompts, the
   player's answer, accepted answers by tier, highlighted pick, and visible
   Showstopper note.
5. **Footer:** Credits section with TMDB logo and required non-endorsement
   notice.

## 14. Explicit non-goals

The current request path does not:

- call TMDB during play;
- build a puzzle lazily on first visit;
- provide a browser of past days;
- include song prompts;
- add extra themes or an editor;
- calculate rarity from live player submissions;
- add sign-in or cross-device saved boards; or
- publish the app.

Publishing remains separate from this catalog/spec work. A private or team
host can add the hosting provider's sign-in in front of a no-login app, so
publishing must wait for an explicitly suitable no-sign-in host.

## 15. Verification checklist

### Catalog and generator

- [x] popularity ranking assigns Obvious through Showstopper;
- [x] Showstopper fact contains year and director;
- [x] aliases and override drops change accepted answers;
- [x] fewer than eight answers skips a question;
- [x] fewer than four tiers skips a question;
- [x] broad lists cap at 20 while retaining tiers;
- [x] a date deterministically rebuilds the same five prompts;
- [x] existing schedule files are not rewritten;
- [x] subjects are not reused within the preceding 45 days;
- [x] snapshots older than six months are rejected;
- [x] no-key import exits before any network request;
- [x] credentials are redacted from error text.

### Play plane

- [ ] normalization, alias hits, and unknown guesses;
- [ ] 30-second deadline and two-second grace;
- [ ] duplicate and future-answer transitions;
- [ ] first-player, tie, and everyone-beaten percentile copy;
- [ ] no-login landing and Play flow;
- [ ] timeout/miss flow;
- [ ] fifth-answer completion and board;
- [ ] reload into the same completed board;
- [ ] second run in the same browser is refused;
- [ ] second cookie contributes to percentile;
- [ ] missing-today-file response creates no play row;
- [ ] browser bundle excludes accepted lists while live;
- [ ] browser bundle and logs exclude the TMDB credential.

## 16. Current repository status

Implemented and committed:

- `scripts/import-tmdb.mjs`
- `scripts/build-schedule.mjs`
- `scripts/lib/catalog.mjs`
- `scripts/lib/tmdb.mjs`
- `scripts/catalog.test.mjs`
- `data/overrides.json`

The offline test suite currently passes 17 tests. The TMDB snapshot and
180-day schedule are intentionally absent because this environment has no
`TMDB_API_KEY` or `TMDB_READ_ACCESS_TOKEN`. Supplying one through the
environment and rerunning the two authoring commands is the next catalog
step; no key should be added to git, logs, or page code.
