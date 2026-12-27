---
name: Bollyllion daily game
overview: 'Build Bollyllion, a once-a-day Bollywood trivia game: five 30-second prompts, predetermined rarity tiers, a percentile against other players, and a saved answer board on return visits.'
todos:
  - id: scaffold
    content: Create the local Node app and remember each player with an anonymous cookie
    status: completed
  - id: content
    content: Ship the small curated sample puzzle used by the local MVP
    status: completed
  - id: scoring
    content: 'Implement server matching, the 30s window, play-once storage, and percentile'
    status: completed
  - id: ui
    content: 'Build landing, timed play, per-answer result, and the return-visit board'
    status: completed
  - id: verify
    content: 'Test scoring and play the full day in the browser, including reload'
    status: completed
  - id: tmdb-catalog
    content: Import a Hindi-film snapshot from TMDB, rank answers by popularity, and freeze the daily schedule
    status: pending
  - id: publish
    content: Show the MVP without a login. Publishing as private or team would add the host sign-in, so that waits until a no-sign-in host is possible
    status: pending
isProject: false
---
# Bollyllion

A daily Bollywood trivia game in the Krillion shape: five prompts, 30 seconds each, a fixed answer list per prompt, and more points for rarer listed answers. One run per browser per day. Finishing opens the full answer board; coming back in that same browser opens that same board.

There is no sign-in. The game does not ask for a name, email, or account, and it does not use the hosting identity. A player who comes back on another device, or after clearing site data, looks like a new player and can play that day again. That limit is accepted for this version.

The copy you open for the MVP is the local site, which has no login in front of it. Publishing on this account is private or team only, and that host would put its own sign-in in front of the app. That publish waits.

## MVP architecture

One Next.js app. The browser is a view of server state. It never decides the date, the score, or whether today is finished. Two planes stay apart: an authoring plane that builds puzzles before anyone plays, and a play plane that only reads the puzzle for today and writes that browser's run.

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

### Authoring plane

Nothing in a request calls TMDB or invents a prompt. The import script writes the knowledge base. The schedule script reads that base plus overrides and writes one JSON document per IST date. The running app only reads those files. A later import cannot change a date whose file already exists.

The daily document is the contract between the two planes. It holds the date, five prompts, and for each prompt the accepted answers with canonical name, aliases, tier, points, and the optional Showstopper fact. The play plane does not know about templates, TMDB ids, or popularity scores.

### Play plane

Four pieces, plus the cookie that ties a browser to its rows:

- **Player cookie.** The first response sets an HttpOnly cookie to a random id the server generated. The browser sends it back by itself. The game never reads the id, and a request body cannot name a different player. There is no accounts table and no login screen. Clearing the cookie starts a new player.
- **Puzzle catalog.** Given the IST date, it loads that day's file or reports that no puzzle exists. It can hand the API a prompt with the answer list removed, or the full list after the run is over. It does not talk to the database.
- **Matcher.** A pure function. It takes the typed text and one question's answer list and returns a miss or the canonical name, tier, and points. Case, accents, punctuation, and aliases are its whole job. No clock, no database.
- **Session store.** The only writer. One row per cookie per IST date. It starts the run, stores each answer, moves the clock, and marks the run finished. Postgres in production, PGlite on this machine. A route reads and writes only the cookie's rows. Writes also require the request to come from the game page itself.
- **Standings.** After a run is finished, it counts finished scores for that date and returns the percentile sentence. It returns counts only, never another player's text.

The game screen is one route. It paints whichever of the four views the latest API response describes: landing, question, the short result beat, or the board.

### What the browser is allowed to know

A live response contains the current prompt, the question number, the server's clock, and the deadline. It also contains the player's own earlier results for today: the text they typed, the matched name, the tier, and the points. It does not contain any other accepted answer.

The answer lists and the knowledge base are imported only by server code, so they are not in the JavaScript the browser downloads. The full list arrives only in the finished-board response, after the fifth answer is stored. Reloading after that returns the same board. Reloading before that returns the next unanswered question; the result beat is not stored as its own step.

### Play record

A play moves through three states.

```mermaid
stateDiagram-v2
  [*] --> Absent
  Absent --> Live: Play
  Live --> Live: Answer while questions remain
  Live --> Complete: Fifth answer stored
  Complete --> Complete: Later visit today
```

- **Absent.** No row. The screen is the landing page. Opening the site does not start the clock.
- **Live.** A row exists, the current question index is 0–4, and that question has a deadline. Play created the row at question 0 with a deadline 30 seconds out.
- **Complete.** All five answers are stored. Later visits today read this state and render the board. Tomorrow's date is a different row.

Each stored answer keeps the raw text, the canonical match if any, the tier, and the points. The play row keeps a running score, the current index, the current deadline, and the completion time. The score is updated in the same write as the answer so the percentile query is a count over one table.

Legal transitions, and what a repeat request does:

- **Play** on an absent day creates the live row. Play on a live or complete day returns that state and does not move the deadline.
- **Answer** is accepted only for the current question. The text is truncated to 80 characters. More than 2 seconds past the deadline, or a blank timeout, is stored as a miss with 0 points. An answer for a question already stored returns the stored result and does not score it again. An answer for a future question is rejected.
- **Read** of a live day whose deadline has already passed stores the miss and advances, then returns the new state. Closing the tab does not grant a new clock.

The answer write and the play update happen in one transaction, with the play row locked for that transaction. Two tabs submitting the same question cannot both score it. The unique pair of player cookie and date, and the unique pair of play and question index, are the backstop.

### Time

The server computes today's date in Asia/Kolkata. The client never sends a date. Deadlines are absolute timestamps. The response includes the server time and the deadline, and the on-screen countdown is the difference, so a wrong laptop clock does not add seconds. The 2-second grace is applied only when the server judges the submit.

### Day boundary

At midnight IST the catalog loads the next file and the session key changes, because the key includes the date. Yesterday's board stays in the database and is not shown. The MVP has no archive screen. The same browser coming back today sees today's board. The same browser coming back tomorrow sees tomorrow's landing page.

If today's file is missing, the catalog says so, the screen shows that the next puzzle is not ready, and no play row is created.

### MVP boundary

In this version:

- One shared puzzle per IST date, five prompts, 30 seconds each, play once.
- Tiers and points from the frozen file. Percentile from finished runs of that date.
- The board, and the same board on a later visit that day in the same browser. No sign-in at any step.

Left for later, and not built into the request path:

- Calling TMDB while someone plays, or building a puzzle lazily on first visit.
- A browser of past days, song prompts, extra themes, or an editor for puzzles.
- Treating rarity as a live count of what players typed.
- Sign-in, and a saved board that follows a person across devices.
- Publishing. A private or team app on this account would put the host's sign-in in front of the game.

### How a request moves

1. The API reads the player cookie. If it is missing, the response sets a new one. The body cannot choose the id.
2. The catalog loads the IST date's file.
3. The session store reads that cookie's row and, on a read, settles an expired question before replying.
4. A submit runs the matcher only if this question is still open and inside the window, then commits the answer.
5. When the fifth answer commits, standings counts the day's finished scores and the response becomes the board.

The screen then renders that response. It does not keep a second copy of the score.

## How a day plays

Server date is **Asia/Kolkata**. Everyone shares one puzzle, which rolls over at midnight IST.

1. Landing states the rule in one line: rarer listed answers score more, one run today, 30 seconds each. The clock does not start until **Play**.
2. Each prompt is a short open question ("Name a Khan who has led a Hindi film"). The player types one answer. Enter or the button submits. At 0:00 the client sends a blank, which scores 0.
3. The server matches the text and answers with the canonical name, the rarity tier, and the points. **Next** moves on. Nothing else from the list is shown yet.
4. After question 5, the board shows the total, the percentile, and every accepted answer grouped by tier, with the player's pick highlighted.

Leaving mid-run does not reset the day. Each question's clock starts on the server when that question becomes current. A submit more than **2 seconds** past the 30 is stored as a miss, and a reload after the window has expired records the miss and moves on. Answer text is capped at 80 characters.

```mermaid
flowchart LR
  land[Landing] --> play[Question with 30s clock]
  play --> scored[Tier and points]
  scored --> play
  scored --> board[Score percentile and full list]
  board --> later[Later visit shows the same board]
```

## Scoring

Answers are predetermined. A guess that is not on the list scores 0, including a plausible name that was left off. The board says only listed answers score.

Five tiers, same points on every prompt:

- Obvious — 10
- Familiar — 25
- Offbeat — 50
- Deep cut — 80
- Showstopper — 100, the least popular answer that still clears the vote floor, plus a one-line fact from the film row (year and director)

A perfect run is **500**. Matching ignores case, accents, and punctuation, and each entry has aliases (`SRK`, `Shah Rukh Khan`, `Shahrukh Khan` all hit the same row).

Percentile uses finished runs for that IST date only: share of those scores that are **strictly lower**. Tied players count in the total and in a separate "tied with" count. A lone finisher sees "You're the first player today" instead of a percentage.

## Where each day's questions come from

The playable sample in [data/bollywood.json](data/bollywood.json) and [data/puzzle.json](data/puzzle.json) stays only until this import replaces it. The next catalog is TMDB.

Questions are not written by hand, and they are not invented when someone opens the site. An offline import turns a TMDB snapshot into a knowledge base, the scheduler freezes one puzzle per IST date, and the running server only reads that file. Every player on that date gets the same saved puzzle.

### What "every answer" means

The game accepts every answer TMDB returns for the scoped query that clears the vote floor. It does not claim to know every Hindi film ever made. A correct-looking guess that TMDB did not return, or that sits under the vote floor, scores 0. The board says only listed answers score. Films or people TMDB gets wrong are removed or corrected in the override file; they are not silently trusted.

Scope for the first TMDB import:

- Movies whose original language is Hindi.
- Feature films, not TV episodes.
- A minimum vote count, so a one-vote stub cannot become the rare answer.
- Credits we can read cleanly: cast, director, and original music composer.
- Title, original title, alternative titles, year, popularity, and vote count.
- Person records include TMDB's "also known as" names, plus nicknames in the override file (`SRK`, `DDLJ`).

Song prompts stay out. TMDB's song coverage is too thin to rank fairly.

### License rules we have to follow

The free TMDB developer API is enough while the game earns nothing: no ads, no fee, no subscription. The import still needs an API key. The key is read from the environment, never written into the repo, the page, or the logs.

The running site does not call TMDB. The import writes a snapshot, and that snapshot is refreshed within six months, which is TMDB's cache limit. A snapshot records the time it was fetched. The schedule builder refuses to create new days from a snapshot older than six months.

The page carries a Credits section with the TMDB logo and the notice "This product uses the TMDB API but is not endorsed or certified by TMDB." The data is not used to train a model.

### How rarity is assigned

Rarity comes from TMDB popularity inside that question's own answer list, not from how many players typed the name. Eligible answers are sorted from most popular to least popular and cut into Obvious, Familiar, Offbeat, Deep Cut, and Showstopper. The Showstopper is the least popular answer that still clears the vote floor. Its note is the year and director already on the film row.

[data/overrides.json](data/overrides.json) holds three kinds of corrections: extra aliases, rows to drop, and the rare case where a famous title must sit in a higher tier than its popularity score suggests.

### Templates and the frozen schedule

The first templates are the ones TMDB can fill from credits:

- Name a Hindi film directed by {director}
- Name a Hindi film starring {actor}
- Name a Hindi film from the {decade}
- Name a Hindi film with music by {composer}

A template is used only when it can fill at least 8 answers across at least 4 tiers. The published list is capped at 20 answers, taken from every tier, so a broad decade does not dump every title.

[scripts/import-tmdb.mjs](scripts/import-tmdb.mjs) writes the snapshot. [scripts/build-schedule.mjs](scripts/build-schedule.mjs) writes one file per day, [data/schedule/YYYY-MM-DD.json](data/schedule/YYYY-MM-DD.json), for the next 180 days. The date is the random seed. It does not reuse the same director, actor, composer, or decade from the previous 45 days. If a day's file already exists, the script leaves it alone.

Schedule files and the snapshot are read only by server code, so the browser bundle does not contain the answer lists. The client learns a question's result only after it is submitted, and the full list only after the run is finished. The API key never reaches the browser.

## App shape

The play plane is one Next.js app, published with `publish-app` (slug `bollyllion`) after the play-through works in the browser. These files are the architecture above, not a second design.

- [cursor-app.json](cursor-app.json) declares Postgres. Plays live in the app database; puzzle text stays in the repo.
- [migrations/001_plays.sql](migrations/001_plays.sql): `plays` (one row per player cookie per `puzzle_date`, score, completion time, whose question is live and when its clock started) and `answers` (one row per question: raw text, canonical match, tier, points). Unique on `(player_id, puzzle_date)` and `(play_id, question_index)`.
- [src/lib/db.ts](src/lib/db.ts) and [scripts/migrate.mjs](scripts/migrate.mjs) follow the apps-database pattern: Postgres when `DATABASE_URL` is set, PGlite locally.
- The player id lives only in an HttpOnly cookie set by the server. No identity helper, no login route, and no player id in the page's JavaScript.
- Routes: `GET /api/today` (landing, in-progress question, or finished board), `POST /api/start`, `POST /api/answer`. The client never sends a date.

## Interface

Cinema marquee, not an ocean dive: near-black ground, maroon, and gold. One screen, no extra modes.

- Landing: title **Bollyllion**, the IST date, the rule line, Play.
- Play: prompt, text field, circular 30s countdown driven by the server's remaining time.
- Beat after each answer: canonical name, tier, points.
- Board: score out of 500, percentile sentence, then five questions. Under each, the player's answer and the accepted list by tier, pick highlighted, Showstopper note visible.
- Footer: Credits section with the TMDB logo and the required non-endorsement notice.

## Checks

- Unit tests for normalization, alias hits, unknown guesses, the timeout window, and the percentile copy (first player, ties, everyone beaten).
- Generator tests: a date always rebuilds the same five prompts, an existing schedule file is not rewritten, and a question that cannot fill 8 answers across 4 tiers is skipped.
- Browser pass with no login screen: Play, answer, miss, finish, see the list, reload into the same board, and confirm a second run in that browser is refused. A second cookie covers the percentile. The first-player line is covered when only one cookie has finished.
