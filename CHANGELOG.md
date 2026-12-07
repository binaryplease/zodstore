# Changelog

Notable changes to `zodstore`, newest first. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the versions follow
[semantic versioning](https://semver.org/spec/v2.0.0.html).

A version here is what a consumer pins and compares against: before `0.1.0` there
was nothing to name, so "which docstore is this?" could only be answered by
diffing trees (F008). Releases from `0.4.2` on are published to npm as
`@binaryplease/zodstore`.

## 0.6.1 — 2026-12-07

### Fixed

- **Opening a collection takes no write lock for rows the backfill cannot
  fill.** A row the open-time backfill leaves unchanged — a parent stored as
  `null` under a nested default, a row that does not parse under the current
  schema, a row whose filled default does not read back, such as a
  `z.date()` default — matched the backfill's probe on every open. Every open
  on a new connection then took the write lock for it, and threw after
  `busyTimeoutMs` while another connection held the lock
  ([#21](https://github.com/binaryplease/zodstore/issues/21)).

  The backfill now reads each batch of candidate rows without a lock and takes
  `BEGIN IMMEDIATE` only for a batch that holds a row to rewrite. Inside that
  transaction it reads those rows again, so a row changed in the meantime is
  filled from its current text. Rows the backfill can fill still take the
  write lock while they are written.

- **The open-time backfill keeps every stored key and value as stored.** It
  parsed a row with `JSON.parse`, added the missing keys and wrote the whole
  row back with `JSON.stringify`, which rounds an integer above 2^53
  (`12345678901234567890` became `12345678901234567000`) and keeps only the
  last of two duplicate keys. Only rows written outside zodstore (raw SQL,
  another language, an import) hold such values
  ([#22](https://github.com/binaryplease/zodstore/issues/22)).

  The backfill now adds each missing key with SQLite's `json_insert`, path and
  value bound as parameters, so the rest of the stored text stays as it was.
  `insert`, `update` and `replace` still serialise with `JSON.stringify`.

- **`update`'s patch type accepts a nested patch that leaves out members of a
  closed object, `ref()` members included.** The patch was typed
  `Partial<TInput>`, partial at the top level only, so `update("u1", {
  profile: { name: "renamed" } })` failed `tsc` with TS2741 when `profile`
  declares a `ref()` member, although the deep merge from 0.6.0 keeps the
  stored reference ([#23](https://github.com/binaryplease/zodstore/issues/23)).

  The patch type is now `UpdatePatch<TSchema>`, exported from the package and
  read from the schema type on both Zod majors. A field the schema declares as
  a closed object, under any wrapper (`.nullable()`, `.default()`,
  `.transform()`, `.pipe()`, `.brand()`, `z.lazy()`), takes a nested patch at
  every depth. A record, a `.passthrough()` or `.catchall()` object, a union,
  an intersection and an array are replaced wholesale and still take a
  complete value. `Collection` gains a third type parameter for the patch,
  which defaults to `Partial<TInput>`, so a `Collection<TInput, TDocument>`
  annotation keeps compiling.

- **A failed cleanup `DROP INDEX` after a failed backfill is covered by a
  regression test.** 0.6.0 already keeps the backfill's error when dropping the
  open's indexes fails too, and names the failed drop in it; no test exercised
  that path. The new test makes both fail on `SQLITE_BUSY` in one open and
  asserts the error. Behaviour is unchanged
  ([#24](https://github.com/binaryplease/zodstore/issues/24)).

## 0.6.0 — 2026-12-07

### Fixed

- **Filters, counts, deletes and sorts now agree with reads after a schema
  extension.** A field added by an extended schema was missing from every row
  written before it, so `json_extract` read SQL `NULL` where `get()` read the
  declared default. `find`, `findOne`, `count`, `deleteMany` and `orderBy` acted
  on a different set of rows than reads showed, and `deleteMany({ role: { ne:
  "member" } })` deleted a row that reads as `"member"`
  ([#4](https://github.com/binaryplease/zodstore/issues/4)).

  Opening a collection now writes each declared default into the stored rows
  that lack its key. It only adds missing keys: an existing value, a stored
  `null` included, is never overwritten; a key the schema no longer declares is
  never removed; a parent stored as `null` stays `null`; and a row that does not
  parse under the current schema is left unchanged. The query compiler is
  unchanged, so expression indexes still serve these filters.

  ```ts
  store.collection("people", version1).insert({ id: "p_old", name: "old" });
  const people = store.collection("people", version2); // adds role, default "member"
  people.count({ role: "member" });
  // was: 0 — p_old reads as "member" but stored no role
  // now: 1
  ```

  Four effects are visible to a caller:

  - Opening a collection takes the write lock, once per batch of 1,000 rows,
    when stored rows lack a declared key. An open takes no lock only when no row
    lacks one. A row the backfill leaves unchanged (a parent stored as `null`, a
    row that does not parse, a default that does not read back) still lacks the
    key, so in 0.6.0 every open on a new connection takes the lock for it again.
    The Unreleased section above removes that lock: such a row no longer takes
    it ([#21](https://github.com/binaryplease/zodstore/issues/21)).
  - A function default, such as `.default(() => crypto.randomUUID())` or
    `.default(() => new Date())`, is called once per row at backfill and its
    value is stored. Before, every read of a row that lacked the key produced a
    new value.
  - A `unique` index on a newly added field with a fixed default makes the open
    throw once two or more existing rows would receive that default. The
    failing batch rolls back and the indexes that open created are dropped.
  - During a rolling deploy, a process still on the old schema can write rows
    without the new key after the scan. The next open by a process on the new
    schema fills them. A reopen on the same connection does not rescan: it
    remembers in memory which paths it has backfilled for a table.

- **A nested `undefined` in an `update` patch no longer resets the stored
  field.** The strip that treats an `undefined` patch key as "not supplied" was
  one level deep, and the merge was a shallow spread, so `update(id, { profile:
  { name, bio: undefined } })` replaced the stored `profile` and reset `bio` to
  its default ([#12](https://github.com/binaryplease/zodstore/issues/12)).

  `update` now merges a nested plain object into the stored one wherever the
  schema declares that field as a closed object, and skips `undefined` at every
  depth. Arrays are replaced wholesale, an explicit `null` still sets `null`,
  and the merged document still goes through `schema.parse`. This also changes
  the result for a nested key the patch omits entirely: `update(id, { profile:
  { name } })` used to reset every other member of `profile` to its default,
  and now keeps their stored values. Use `replace` for the wholesale form.

  A `z.record()`, a `.passthrough()` or `.catchall()` object, a union and an
  intersection are still replaced wholesale, as before. Their keys are caller
  data, so a merge could only add keys and `update(id, { permissions: { read:
  true } })` could never revoke a stored `admin: true`.

## 0.5.0 — 2026-09-17

### Fixed

- **A conflicting `idField` reopen is now refused across connections, not only
  within one.** The registry that pins a table's identity convention lives in
  memory, so a second process opening the same file started with an empty one and
  accepted a reopen the first process would have refused — leaving one table
  holding rows under two identity conventions, where a row written through one
  handle cannot be read through the other. A server that keeps one SQLite file per
  customer is exactly that shape: the file is opened per process, and the registry
  that would refuse the conflict is empty every time the conflict can occur
  ([#1](https://github.com/binaryplease/zodstore/issues/1)).

  ```ts
  // process 1
  first.collection("ks", z.object({ id: ref("k") })).insert({ id: "k_1" });
  first.close();

  // process 2, on the same file
  second.collection("ks", z.object({ slug: ref("k") }), { idField: "slug" });
  // was: accepted — SELECT id FROM ks → [{ id: "k_1" }, { id: "k_2" }],
  //      and reading k_1 through the slug handle threw
  // now: throws: collection("ks"): stored rows are keyed by idField "id",
  //      cannot reopen with "slug"
  ```

  The convention is read back off a stored row rather than out of any
  library-owned schema: every write stores the id column as `document[idField]`,
  so a row whose `idField` value is not its own primary key was written under a
  different convention. Nothing is added to the file, so the check answers on
  files that already exist and needs no migration. Its limit is the evidence: an
  **empty** table carries none, and there the in-memory registry — which still
  runs first, and still catches the same-process case before any statement — is
  the whole of the check. A reopen with an *extended* schema and the same
  `idField` is unaffected on any connection, and a row whose stored JSON is
  malformed is never the evidence, so `validate()` and `{ onParseError: "skip" }`
  can still open a damaged collection to repair it.

- **A `like` operand that is not a string is now refused instead of compiling a
  filter that matches nothing.** `like` was the one operator in the LIKE family
  without an operand guard: `contains`, `startsWith` and `endsWith` all refuse a
  non-string naming the operator, while `like` pushed its operand straight to the
  parameter binder, which refuses only `NaN` and an invalid `Date`. `LIKE NULL`
  is `NULL` for every row, so the filter answered nothing and an empty answer is
  indistinguishable from a truthful "no rows"
  ([#16](https://github.com/binaryplease/zodstore/issues/16)).

  ```ts
  users.find({ where: { nick: { like: null } } });
  // was: [] — no error, and a deleteMany carrying it removed nothing
  // now: throws: Operator "like" expects a string operand, got null
  users.find({ where: { nick: { like: "%ee%" } } }); // unchanged
  ```

  `like` is declared `?: string`, so the `null` an HTTP layer forwards reached it
  without a cast. The raw-pattern semantics of a *valid* string operand are
  untouched — `like` is still the escape hatch where the caller's own wildcards
  and the `ESCAPE '\'` clause mean what SQL means; only the operand's type is
  read first, and it is returned verbatim rather than escaped.

- **Two index declarations can no longer collapse onto one name, silently
  dropping a UNIQUE.** The index name replaced every `.` in a field path with
  `_`, so the distinct paths `a.b` and `a_b` produced one name — and the
  statement it feeds is `CREATE … INDEX IF NOT EXISTS`, which keys on the name
  alone: it compares neither the indexed expression nor the uniqueness. The
  second declaration was a no-op with no diagnostic, so a `unique: true` index
  was never created and the collection accepted the duplicate row it was declared
  to refuse (F043, [#6](https://github.com/binaryplease/zodstore/issues/6)).

  ```ts
  store.collection("things", schema, { indexes: ["a.b"] });
  store.collection("things", schema, { indexes: [{ fields: ["a_b"], unique: true }] });
  // was: one index, idx_things_a_b, non-unique, over $.a.b — the duplicate lands
  // now: idx_things_a_dot_b over $.a.b, and UNIQUE idx_things_a__b over $.a_b
  ```

  The name is now derived through an encoding that loses nothing — a literal `_`
  doubles, a `.` becomes `_dot_`, and `_and_` separates two fields — so no two
  field lists can produce one name. It stays a pure function of the fields, so
  reopening a collection with the same declaration still creates exactly one
  index. A single field with neither a `.` nor a `_` — `["status"]` — is spelled
  exactly as before.

  An index name is scoped to the *database*, not to the table it is on, so two
  collections can still derive onto one name — a collection called `t_a_` with a
  field `b`, and one called `t` with a field `a_b`. That is the same silent no-op
  one table wider, and it is now **refused loudly** by the same rule: the open
  checks the whole catalogue for the name it derives, not just its own table's
  indexes, and names the table already holding it.

- **A redefinition of an index is now refused loudly instead of ignored.** The
  same silent no-op also covered a genuine change of mind: the same fields
  declared once non-unique and once unique. `unique` is deliberately not part of
  the name, so the redefinition collides and throws, naming the `DROP INDEX` that
  accepts it. Reconciling it silently is not on offer in either direction —
  dropping a UNIQUE index takes away a constraint the application may still
  believe it has, and adding one can fail against rows already stored, so both
  are the caller's decision (F043). An index declaration naming no fields, which
  used to reach SQLite as a syntax error after the table had been created, is
  refused at the edge for the same reason.

- **A file written by an earlier version keeps one index per declaration.** An
  index found under the name versions up to `0.4.2` wrote, over the same
  expression, is the same
  index: the open creates it under the new name and then drops the old one, in
  that order, so a process that dies between the two leaves a duplicate the next
  open clears rather than a table with no index and — for a UNIQUE one — no
  constraint. An index under that name over a *different* expression is left
  alone, because it is an index an earlier run declared and cumulative indexes
  are the documented behaviour. Nothing here is a migration a caller has to run.

  One consequence to expect on an existing file: a `unique: true` declaration
  that was silently dropped by the collision above is now *created*, so if
  duplicate rows landed while the constraint was missing, the open fails with
  SQLite's `UNIQUE constraint failed`. That is the defect surfacing where it can
  be acted on — the alternative is a collection that keeps reporting a constraint
  it does not have. Remove the duplicates, or drop the `unique` flag from the
  declaration.

- **A `collection()` call that fails on an option no longer poisons the
  connection.** `bindTable` recorded the table's identity convention before the
  `indexes` option was validated — its field paths were path-checked inside the
  loop that creates them, below the binding and below `CREATE TABLE` — and
  `TABLE_BINDINGS` is keyed on the `Database`, so a binding left by a call that
  then threw outlived that call for the life of the connection. A typo in an
  index path therefore made the *corrected* retry with a different `idField` fail
  permanently, against an identity convention no successful call ever established
  (F045, [#8](https://github.com/binaryplease/zodstore/issues/8)).

  ```ts
  store.collection("t", Schema, { idField: "userId", indexes: ["bad path!"] });
  // throws: Invalid field path "bad path!"
  store.collection("t", OtherSchema);
  // was: throws: already open with idField "userId", cannot reopen with "id"
  // now: opens — the failed call left no binding, and no table either
  ```

  Every option is now validated and resolved in one step upstream of the open,
  which never sees the raw options: the ordering the comment at that binding
  asserts holds structurally rather than by line order, so an option added later
  is unreachable until it is validated there too. The binding itself is now
  *checked* before the first statement and *recorded* after the last one, so a
  statement that throws leaves nothing behind either — `CREATE UNIQUE INDEX`
  failing against rows a previous run stored used to poison the connection in
  exactly the way a bad option did. The F013 guard is unchanged — two
  *successful* opens with conflicting `idField`s are still refused, including the
  case-variant spelling.

- **An `in`/`notIn` list no longer retains a prepared statement per distinct
  length.** The element *count* was part of the SQL text — `in` over three values
  and `in` over four were two statements — and `bun:sqlite` caches one prepared
  statement per distinct SQL string, with no eviction, for the life of the
  `Database`. `findByIds` spelled the same thing for its batch size. This is the
  axis F024 left open when it bound the page bounds, and it is the worse of the
  two: the list length is what an endpoint forwards from `?ids=a,b,c` or a
  multi-select filter, so the cardinality of that cache was the caller's to choose
  rather than the code's, and the cost is quadratic in the longest list seen
  because each retained statement is itself proportional to its arity. Measured
  over lengths 1..2000 against a fixed-length control: ~240 MB retained on
  `find({ where: { id: { in: … } } })` and ~125 MB on `findByIds`, against ~0.5 MB
  (F027, [#3](https://github.com/binaryplease/zodstore/issues/3)).

  The list now binds as a **single JSON array parameter**, read back by
  `json_each`, so one statement covers every length:

  ```sql
  -- was, one statement per length, per operator, per null-presence
  json_extract(doc, '$.id') IN (?, ?, ?)
  -- now
  json_extract(doc, '$.id') IN (SELECT value FROM json_each(?))
  ```

  Measured before it was chosen, against padding the list up to a power-of-two
  bucket: the subquery form removes the axis outright where padding only bounds
  it at ~16 statements per form, and `EXPLAIN QUERY PLAN` reports the same
  `SEARCH … USING INDEX (id=?)` for both — on the `id` primary key and on a
  declared `json_extract` expression index alike, which is the difference between
  this and a table scan. The suite asserts the plan.

  **No change to what any list returns**, at any length: an empty `in` still
  matches nothing and an empty `notIn` everything, `in: [null]` is still
  `eq: null` and `notIn: [null]` still `ne: null`, the two operators are still
  exact complements at every list shape, and `findByIds` still dedupes and
  preserves the order of first appearance. Values still travel as bound data —
  the array is one TEXT parameter SQLite parses, so no element reaches the
  statement text. One list that used to fail now works: past SQLite's bound on
  how many parameters a statement may carry — 65 535, measured on the SQLite Bun
  ships rather than assumed — the placeholder run refused the query, and a single
  bound array has no such ceiling.
- **The declared-default guard now walks a schema all the way down.** It read one
  shape and stopped, so a member nested inside a defaulted object was never asked
  for a default of its own — and a parent's `.default(…)` does not cover it: a row
  that already stores the object is parsed against every member of it (F048,
  [#11](https://github.com/binaryplease/zodstore/issues/11)):

  ```ts
  // v1 wrote: { id: "s_old", settings: { theme: "light" } }
  store.collection("s", z.object({
    id: ref("s"),
    settings: z.object({ theme: z.string().default("light"), fontSize: z.number() })
               .default({ theme: "light", fontSize: 14 }),
  }));
  // was accepted — and then every row written before the extension failed to read
  // now throws: field "settings.fontSize" has no default …
  ```

  The guard's reach is the guarantee's reach, so a walk that stopped at depth one
  promised forward-readability for flat documents only. It arrived loudly (on the
  default `onParseError: "throw"`) but at the wrong time: on the first read of an
  old row, in a deployed system, against one customer's file — instead of at
  `store.collection(...)`, in the developer's own process, seconds after the
  schema was written. No fixture could have caught it, because every test row is
  written under the current schema.

  The walk now recurses into every declared field and into every value a schema
  stores *without* a declared field name — an array's elements, a tuple's declared
  positions and its `rest` tail, a record's values, an object's `.catchall()` keys
  — and names the full path (`settings.fontSize`, `tags[].color`,
  `prefs.<key>.size`, `bag.<key>.size`) rather than the leaf. A `ref()` stays
  exempt at any depth; `idField` exempts
  only at the top level, because that name is the column the rows are keyed by, so
  a nested `id` is an ordinary field. A nested union or intersection is refused
  naming the field, on the same terms a top-level one already was. Where the walk
  stops is decided and written down in `README.md` rather than left in a test
  comment: at a shape already walked (which is what terminates a self-referential
  schema), at the contents of a `z.map()` or `z.set()` (neither survives the write
  gate's JSON round-trip, so no such field reaches storage at all), and at ten
  levels of nesting, which is refused rather than skipped — which is where a
  `z.lazy(() => z.object({…}))` lands, because a body that *builds* the object
  returns a fresh shape per call. Put the `lazy` around the reference
  (`children: z.lazy(() => z.array(Node))`) and the walk sees one shape; `README.md`
  shows both spellings.

  This **refuses schemas that opened cleanly before**: a nested optional without a
  default now throws at `store.collection(...)`. That is the point — the row it
  would have stranded is the one already on disk — but expect a batch of them on
  upgrade. Fix them at the schema, or pass `{ enforceDefaults: false }` to stage
  the change, as the top-level rule has always allowed.

- **Both collection guards now see through the wrappers around a schema.**
  `assertNoReservedFieldNames` and `assertDefaultsDeclared` each read
  `schema.shape` and treated an absent `.shape` as "nothing to enforce". That is
  true of `z.string()`; it is not true of `z.object({…}).transform(…)`,
  `.pipe()`, `.brand()` or `.default()`, which have fields and no `.shape` — so
  the two checks this library performs where a schema is declared silently did
  nothing on a schema spelled that way (F020,
  [#2](https://github.com/binaryplease/zodstore/issues/2)):

  ```ts
  const Doc = z.object({ id: ref("d"), NOT: z.string().default("") }).transform((doc) => doc);
  const rows = store.collection("rows", Doc);           // was accepted, now throws
  rows.find({ where: { NOT: { eq: "v" } } });           // was 0 rows of 1 — "NOT" read as the combinator
  ```

  Past the reserved-name guard the collision is silent, not loud: the field is
  matched as a where-clause combinator before it can reach `json_extract`, so the
  filter above compiled to `WHERE NOT (json_extract(doc, '$.eq') = ?)` and
  answered with rows that do not match — through `deleteMany`, a silently wrong
  delete. The defaults half is the costlier one: a `.transform()` on a stored
  schema turned off the rule that makes "no migrations" true, and the write gate
  explicitly permits an idempotent transform, so the library invited the exact
  shape that disabled its own guards.

  Both guards now read the schema through one helper (`src/schema-shape.ts`)
  that follows `.transform()`, `.pipe()`, `.brand()`, `.refine()`, `.optional()`,
  `.nullable()`, `.default()`, `.catch()`, `.readonly()` and `z.lazy()` to the
  object underneath, on both declared peer majors. It is deliberately a second
  reader rather than a reuse of `unwrapSchema`/`declaredShape`: those answer what
  a value honestly *is* after every transform has run — which is why they refuse
  to follow a `.transform()`, and that refusal stays load-bearing for the write
  gate's path elision — while this one answers what the schema *declares*.

  The reserved-name half reads **both sides of a `.pipe()`**, because what a
  write stores is the output side, so a pipe whose far side declares `OR` or
  `NOT` is refused too. It remains a strong default rather than a proof: a
  `.transform()` that *adds or renames* a field declares its output in a function
  body, which no reader can see into, and a schema whose fields are not one
  readable shape contributes no names. Both cases are disclosed in `README.md`,
  in `Where`'s JSDoc and on the guard itself — do not name a field `OR` or `NOT`.

- **A `ref()` keeps its identity exemption through a wrapper.** The exemption
  from the declared-default rule was carried by the schema *object* `ref()`
  returned, held in a `WeakSet`. Zod schemas are immutable, so every chained
  method returns a new object the set does not hold, and the ordinary shape of an
  optional relation was refused with a message naming the exemption it was
  refusing to grant (F044,
  [#7](https://github.com/binaryplease/zodstore/issues/7)):

  ```ts
  store.collection("posts", z.object({ id: ref("post"), authorId: ref("user").nullable() }));
  // was: field "authorId" has no default … now: accepted, and `authorId: null` round-trips
  ```

  `ref("user").optional()` and even `ref("user").describe("the author")` were
  refused the same way, though the latter changes nothing about the field. Both
  ways out were wrong in a way the caller could feel: a `.default(null)` on a
  foreign key is a fabricated reference re-entering storage on every write, and
  `{ enforceDefaults: false }` is collection-wide — one optional relation took
  the rule off every other field on the table, which is the failure mode of an
  enforcement mechanism rather than an inconvenience.

  The mark now sits on the schema's definition, which both peer majors copy when
  a schema is chained from it, and the wrappers that build a new definition
  around the old one are followed. `.nullable()`, `.optional()`, `.describe()`,
  `.brand()` and `.refine()` keep the exemption; an ordinary field wrapped the
  same way — `z.string().nullable()` — is still refused, because only a
  reference is identity-shaped.

- **`ne` and `notIn` no longer drop the rows whose value is `NULL`.** Both
  compiled to the bare SQL predicate — `expr <> ?` and `expr NOT IN (…)` — and
  in SQL each of those evaluates to `NULL`, not true, when the left side is
  `NULL`. A `WHERE` keeps only what evaluates to true, so every row with no
  value silently fell out of the answer to an *exclusion* filter, while the
  inclusion half (`eq`, `in`) answered exactly what it looked like it answered.
  Nothing in the types, the JSDoc or the README hinted at the asymmetry, and the
  operand the caller wrote was not null, so there was no cue at the call site
  either (F042, [#5](https://github.com/binaryplease/zodstore/issues/5)).

  ```ts
  users.insert({ id: "user_1", nickname: "mine" });
  users.insert({ id: "user_2", nickname: null });

  users.find({ where: { nickname: { ne: "mine" } } });       // was [] , now [user_2]
  users.find({ where: { nickname: { notIn: ["mine"] } } });  // was [] , now [user_2]
  ```

  The schema that triggers it — `z.string().nullable().default(null)` — is the
  one this library's own mandatory-defaults rule pushes a caller toward, and the
  consequence is worst on the write path: `deleteMany({ field: { ne: "keep" } })`
  is the retention shape, and it deleted the named rows while silently sparing
  every null-valued one. A store that must prove what it deleted cannot do so
  through a sweep that skips a subset.

  Both operators are now **total over the nullable domain**: a row with no value
  is excluded from the named *set*, not from the *answer*. `ne` on a non-null
  operand compiles to `(expr IS NULL OR expr <> ?)` and `notIn` wraps its
  `NOT IN` the same way. The compound predicates are emitted already
  parenthesised, so nesting them under a sibling `AND`, an `OR` branch or a
  `NOT` cannot re-scope them. `eq: null`, `ne: null`, `isNull` and every
  inclusion filter are unchanged, as is an `in`/`notIn` list of non-null values.

- **An operand that cannot be compared is now refused, naming the operator or
  field at fault, instead of silently mis-filtering.** Three paths through the
  where-compiler answered nonsense with a filter, in a file that names a bad
  operand everywhere else (F046,
  [#9](https://github.com/binaryplease/zodstore/issues/9)):

  ```ts
  people.find({ where: { age: Number.NaN } });             // was [] , now throws
  people.find({ where: { age: { gt: Number.NaN } } });     // was [] , now throws
  people.find({ where: { nick: { isNull: "false" } } });   // was the null-valued rows, now throws
  people.find({ where: { age: { gt: null } } });           // was [] , now throws
  ```

  `NaN` binds as SQL `NULL` and every comparison against `NULL` is unknown, so
  the filter could only return an empty answer no caller can tell apart from a
  truthful one — and `NaN` is what `Number(badQueryParam)` produces. `isNull`
  branched on raw JavaScript truthiness rather than on the `boolean` its type
  declares, so `isNull: "false"` — what a query string yields for
  `?isNull=false` before anything parses it — selected exactly the rows
  `isNull: false` was asked to exclude, and through
  `deleteMany({ nick: { isNull: false } })` deleted the complement of what the
  caller named. A `null` operand to `gt`/`gte`/`lt`/`lte` compiled to a `> ?`
  that matched no row; the message now names `isNull` and `eq: null` as the
  spellings that do have an answer.

  **`Infinity` and `-Infinity` still pass**, decided rather than inherited: they
  bind as numbers and order against every stored value, so `{ age: { lt:
  Infinity } }` is the working "any number" filter it looks like, and refusing it
  would have removed a query that answers correctly rather than a way to spell a
  mistake. Every valid spelling compiles to exactly the SQL it compiled to
  before — including a `Date` operand, which travels the same tightened path.

- **An operator object naming no operator now narrows instead of throwing about
  a value.** `{ age: {} }` fell through the operator-object test and was reported
  as an unsupported *value* — *"where-clauses compare scalar fields only"* — to a
  caller who had supplied no condition at all (F047,
  [#10](https://github.com/binaryplease/zodstore/issues/10)). It is the shape
  `{ ...(bound !== undefined && { gte: bound }) }` produces, which is the
  idiomatic optional filter and is `{}` precisely when the filter is at its
  widest — the default state of most filter screens.

  ```ts
  const minimumAge: number | undefined = undefined;
  users.find({ where: { age: { ...(minimumAge !== undefined && { gte: minimumAge }) } } });
  // was: throws about a scalar comparison
  // now: [] , the same answer as the sibling spelling `{ age: { gte: undefined } }`
  ```

  It is treated as an absent condition rather than refused by name, because the
  compiler already has an answer for a value that went missing at two depths and
  this is the third spelling of the same situation (`F022`): absent narrows,
  never widens, and the gap survives a `NOT` rather than being negated into a
  match. A plain object supplied as a field *value* still raises the
  scalar-comparison error, which is the case that test exists to catch.

### Changed

- **A schema whose fields are not one readable shape is now refused rather than
  skipped.** A union of object schemas or an intersection declares fields, but
  not as one shape this library can read, and "declares no fields" and "declares
  fields I cannot read" used to be the same answer — skip. Enforcing nothing
  there is a rule reporting a check it never ran, so the second answer is now a
  throw at `store.collection(...)` naming `{ enforceDefaults: false }` as the way
  past it. That option takes the declared-default rule off every field of the
  collection, which makes the exception a caller's decision rather than an
  accident of how the schema was spelled. A schema that declares no fields at all
  — `z.string()`, `z.record(...)`, a union of scalars — is skipped exactly as
  before. This is the decision `F020` asked to be made deliberately.
- **A `.default(...)` on a `ref()` is no longer identity-shaped.** A defaulted
  foreign key invents a reference to a row that may not exist, which is what the
  identity exemption exists to prevent, so such a field is held to the ordinary
  rule instead — and passes it, because it declares a default. No schema changes
  its verdict; the boundary is now stated in `ref()`'s JSDoc and in `README.md`
  rather than decided by which object a `WeakSet` happened to hold.
- **A `null` inside an `in`/`notIn` list now names the rows that have no
  value.** It used to bind as a parameter, and no row equals a bound `NULL`, so
  `in: [null]` matched nothing and `notIn: [null]` excluded nothing — the list
  form disagreed with the singleton form of the same question. `null` is now a
  member of the named set, carried by an `IS NULL` test rather than a
  placeholder: `in: [null]` means `eq: null`, `notIn: [null]` means `ne: null`,
  and `notIn: ["mine", null]` returns the rows that are neither. This is the
  decision `F042` asked to be made deliberately rather than inherited; without
  it, `in` and `notIn` would not be complements of each other at a list
  containing `null`.
- **A stored JSON `null` and an absent key are documented as indistinguishable**
  to the where-clause. `json_extract` returns SQL `NULL` for both, which is what
  `eq: null` always did; `README.md` and the `FieldOperators` JSDoc now state it
  instead of leaving it to be discovered. No behaviour changes.

### Note

Two changes that land with the where-grammar fixes above and alter no behaviour,
recorded because they are what keeps those fixes from being undone by an
ordinary future edit. Nothing about the exported surface changes.

- **The where-grammar's bookkeeping is now the compiler's rather than a
  reviewer's.** An operator used to live in three places that had to agree —
  `FieldOperators`, the `KNOWN_OPERATORS` set, and the switch that compiles it —
  and nothing checked that they did. The switch returned `void` with no
  `default` branch, so a new operator declared and not compiled pushed *no
  condition*, and a clause that loses its only condition is an unfiltered
  `DELETE FROM`. `KNOWN_OPERATORS` is now derived from a record keyed by
  `FieldOperators`, and the switch has an exhaustiveness backstop, so a missing
  case fails `mise run typecheck` rather than shipping (F050,
  [#13](https://github.com/binaryplease/zodstore/issues/13)). The same
  duplication one layer up: the reserved combinator names `"OR"` and `"NOT"`
  were written out in both `src/query.ts` and `src/collection.ts`, so the guard
  that stops a document field shadowing a combinator was correct only while
  somebody remembered to edit both. `src/query.ts` owns the grammar and now
  exports the set — internally; `src/index.ts` does not re-export it — and the
  schema gate reads it, message included (F051,
  [#14](https://github.com/binaryplease/zodstore/issues/14)).

## 0.4.2 — 2026-08-31

### Changed

- **The package is now `@binaryplease/zodstore`.** The registry refused the
  unscoped name outright — `403`, *"Package name too similar to existing package
  zod-store"* — so the bare `zodstore` was never publishable, and no version was
  ever published under it. Nothing about the library changes: the same modules,
  the same exports, the same `src/index.ts` entry point. Only the specifier
  moves.

  ```bash
  bun add @binaryplease/zodstore zod
  ```

  ```ts
  import { createStore } from "@binaryplease/zodstore";
  ```

  A scoped package is restricted by default, so it publishes with
  `--access public`. The repository keeps its own name and address.

## 0.4.1 — 2026-08-27

### Changed

- **The published tarball is now an allowlist.** `package.json` declares
  `files: ["src", "README.md", "CHANGELOG.md", "LICENSE"]`, so an install brings
  the library, its documentation and its licence and nothing else — the test
  suite, the CI workflow, the flake, `tsconfig.json` and the ignore files no
  longer ship. Nothing exported changes and no consumer loses anything it could
  import.

  The reason is the direction the control fails in. npm packs the *working
  directory*, not git, so the only thing deciding a tarball used to be an
  `.npmignore` denylist keyed to names and suffixes — and a denylist fails open
  on whatever nobody thought to name. That list reached `server.env` and a stray
  `-wal` sidecar; it did not reach `id_rsa`, `.envrc`, `.netrc` or
  `.git-credentials`, all of which a real `npm pack` shipped. An allowlist fails
  closed instead, and a registry version is never taken back. `.npmignore` stays
  as a second layer (F052).

### Fixed

- **A stored row that fails the schema no longer reports its own content.** The
  read path withheld the JSON parser's message but forwarded a `ZodError`'s
  verbatim, on the premise — stated in the code, in the `0.2.0` entry below, and
  never measured — that a `ZodError` names paths and types and carries no
  values. It does not. Its `message` is the serialised issue list, an issue's
  `path` runs through a `z.record()`'s keys, and under Zod 3 the issue carries
  the rejected value as `received`. A row of valid JSON that merely fails the
  *current* schema — ordinary schema drift, on `onParseError: "throw"`, the
  default — therefore put document content into the exception thrown by `get()`,
  `find()`, `findByIds()` and `findOne()`, and from there into a log (F028).

  The issue list is now rendered rather than forwarded: each issue reads
  `"consents.<key>" (invalid_type, expected boolean)` — the path, the `code`,
  and `expected` where it is a string. A path segment is printed when the schema
  declares it and elided as `<key>` when it does not, which is the rule the
  write gate has always applied to a record's keys; an array index is printed,
  because a position is not content. The `ZodError` remains the `cause`, so a
  caller that deliberately inspects it loses nothing.

  Message text only: what is thrown, when it is thrown, and what `validate()`
  returns are all unchanged.
- **The write gate's round-trip refusal, by the same reflex and the same
  remedy.** `serializeDocument` interpolated a `ZodError`'s message into the
  refusal it raises for a document whose stored form its own schema rejects —
  immediately above a second refusal that goes to great length to print paths
  and never values. It renders the issue list through the same renderer now, and
  says so in the same words its neighbour does.

### Note

`zod3` — the older declared peer major, aliased — is a devDependency now, so the
suite proves both ends of the `^3.24.0 || ^4.3` peer range rather than only the
one this repository develops against. The peer range itself is unchanged, and a
consumer installs neither.

## 0.4.0 — 2026-08-27

The package is named `zodstore` and is publishable. No behaviour changed — every
export, option and default is exactly what `0.3.2` shipped.

> **Superseded by `0.4.2`.** The unscoped name in this entry was never accepted
> by the registry and no version was published under it. The specifier to import
> is `@binaryplease/zodstore`.

### Changed

- **The package is `zodstore`.** That is the specifier every consumer imports,
  and the rename from the pre-release name is a breaking change for anyone on
  `0.3.x` — the whole reason this is a minor bump rather than a patch. The name locks
  Zod — the single source of truth this library is built on — and leaves the
  storage backend unnamed, because that is a targeting decision rather than the
  identity. `DocStore`, the exported type, keeps its name: it is a document-store
  handle, and renaming it would break the API for nothing.
- **`package.json` is publishable.** `private: true` is removed — it blocks
  `npm publish` while leaving `npm pack` working, so it fails at the one step
  that cannot be retried. Added alongside it: `author`, `homepage`, `repository`,
  `bugs`, `keywords` and an `engines.bun` floor, which are what a registry page
  and a consumer's tooling read.
- **`README.md` install section** names the package, installs it beside its Zod
  peer, and says out loud that the published artifact is TypeScript source rather
  than a bundle — `exports` points at `src/index.ts`. That is right for a
  Bun-only library and unusual enough on npm to be worth stating.
- **The versioning note** no longer says the package is private and unpublished.

### Fixed

- **The published tarball is the library, not the working tree.** npm packs from
  the working tree rather than from git, and falls back to `.gitignore` when no
  `.npmignore` exists. Removing `private: true` turned a directory that could not
  be published into one that could, with nothing in between. The `.npmignore`
  added here is that something, and it ships with the package rather than staying
  behind — because the patterns that matter are the ones about files that are
  never committed at all: an environment file that is not dot-prefixed, a key, a
  `-wal` sidecar left by a test run. A clean git history is silent about every one
  of them, and a registry never takes a version back.

## 0.3.2 — 2026-08-27

The files a public repository needs, and a task set that works in one. Nothing a
caller runs changed.

### Added

- **`CONTRIBUTING.md`, `CODE_OF_CONDUCT.md` and `SECURITY.md`**, plus issue and
  pull-request templates under `.github/`. `CONTRIBUTING.md` states the
  contribution terms: **no contributor licence agreement and no sign-off** —
  opening a pull request offers the change under the same MIT licence the
  project is released under, which is the ordinary inbound-matches-outbound
  convention. `SECURITY.md` names GitHub's private vulnerability reporting as
  the reporting path, describes what is in scope, and says plainly what is not —
  documents are stored as plaintext JSON, and encryption at rest belongs above
  this library or in the filesystem underneath it.

### Changed

- **The task set is split by where it travels.** `.mise.toml` now holds
  `typecheck`, `test`, `build`, `lint` and `ci` — everything that needs nothing
  but a checkout and the pinned toolchain. The tasks that operate on material
  which does not ship moved to `mise.local.toml`, which mise merges into the
  same config, so `mise run check` and `mise run findings:index` behave exactly
  as before and `mise tasks ls` still shows all eight.

  The reason is that `.mise.toml` is one of the files that would travel to a
  published copy of this library, and two of its tasks operated on a directory
  that would not — so a published checkout would document commands that fail.
  `.github/workflows/check.yml` travels for the same reason and now reads as a
  gate on its own terms.
- **`README.md`'s Development section documents the tasks that will exist**, and
  leads with `bun install` and the plain `bunx tsc --noEmit` / `bun test` pair
  for anyone without mise. It links `CONTRIBUTING.md` and `SECURITY.md` instead
  of anything that does not ship.
- **The changelog's finding references are plain ids, not links.** Thirty-three
  Markdown links pointed at files that do not ship — resolvable while they sat
  beside them, so nothing flagged them, and dead in a published copy. The ids
  stay as opaque references; only the links are gone.

### Fixed

- **The confidentiality guard now catches a link that stays behind.** It already
  refused a link escaping the repository root; it now also refuses one that
  resolves *inside* the repository but outside the set of files that travel —
  which is what the thirty-three changelog links were. It also asserts that the
  readiness surface above is in that set, since a file is only published if it
  travels.

## 0.3.1 — 2026-08-27

The licence, and nothing a caller runs.

### Changed

- **Licensed MIT.** `LICENSE` is the standard MIT text, `Copyright (c) 2026
  Enrico Scherlies`, and `package.json`'s `license` field is `"MIT"` — it was
  `"UNLICENSED"` beside a `LICENSE` that read "proprietary and confidential" and
  granted no permission to anyone. Anyone holding a copy of this library may now
  use, modify and redistribute it under those terms.

  `"private": true` is unchanged and deliberate: the source is licensed openly,
  but nothing is published to a registry yet, and `private` is what keeps that
  from happening by accident. Consumers still vendor the library or depend on it
  by path, and still pin against the version here.

  The paragraph the old licence carried about vendoring a copy into another
  project is gone rather than reworded. MIT grants that permission to everyone,
  so it no longer needs to live in the legal text.
- **Comments and documentation no longer cite documents a reader cannot open.**
  Every rule that was cited by a document number is now stated in plain words at
  the place it was cited, including the message
  `store.collection(...)` throws for a field with no `.default(...)` — which
  names the rule and the `{ enforceDefaults: false }` opt-out instead of a
  document number. The diagnosis each message carries is unchanged, and so is
  every behaviour: this is comment, prose and licence text only.

  The worked examples changed with them. The cross-store transaction example — in
  the README, in `transactionAcross`'s doc comment and in the test suite — now
  spans an `orders` and an `inventory` store rather than the two files a
  particular deployment happened to have, because an example that reproduces one
  reader's architecture is not a neutral example. Same API, same assertions.
- **A guard in the suite keeps it that way.** The test suite now reads every file
  that would travel to a published copy — `src/`, `test/`, `README.md`,
  `CHANGELOG.md`, `LICENSE`, `package.json`, `tsconfig.json`, `flake.nix`,
  `.gitignore`, directories walked recursively — and fails if that vocabulary
  reappears, or if `LICENSE`, `package.json` and the README's licence statement
  stop agreeing.

## 0.3.0 — 2026-08-18

### Added

- **`transactionAcross(stores, work)` — one transaction over several stores.**
  `store.transaction` covers the connection it was called on and no other, so a
  callback that also wrote through a collection of a *different* store was only
  half inside a transaction: the other write committed on its own statement, and
  a throw rolled back one half while leaving the other behind. No ordering of the
  two writes made the pair atomic
  (F035).
  `transactionAcross` attaches every store's file to a connection of its own and
  runs the work there under `BEGIN IMMEDIATE`, so a throw rolls every file back
  and a return commits every file.

  The callback receives one `AttachedStore` handle per store, in the order the
  stores were given, and **only those handles are inside the transaction** — a
  collection opened on an outer store object still writes on that store's own
  connection, though it can no longer do so quietly: the transaction holds the
  write lock on every file it spans, so such a write waits out its
  `busyTimeoutMs` and then throws `database is locked`.

  **The limit is part of the feature, not a footnote.** SQLite commits attached
  databases atomically *only when the journal mode is not WAL*
  (`sqlite.org/lang_attach.html`), and `"WAL"` is this library's default. Under
  WAL the **error path is closed** — a throw rolls both files back — while the
  **crash window between the two file commits is not**. Order the writes so that
  window fails in the direction you can live with, or open the stores with a
  non-WAL `journalMode`, where the multi-file commit is atomic outright. The
  README states this where it announces the guarantee.

  Everything it refuses, all before anything is opened: an empty list; a store
  `createStore` did not open; an in-memory store in any position, because
  `ATTACH ':memory:'` opens a second, empty database rather than reaching the
  store's and every write would land there; the same file twice, symlinks
  resolved; more than 11 stores, because `SQLITE_LIMIT_ATTACHED` is 10 and one
  store is the connection's own; and a set whose `journalMode`s disagree — an
  attached database keeps the mode its own header says, and the weakest member
  decides the commit, so a mixed set would hand WAL's guarantee to a caller who
  had taken the non-WAL escape hatch above.

  `busy_timeout` is a per-connection pragma and the transaction runs on a
  connection of its own, so a set of stores with differing `busyTimeoutMs` is
  governed by `stores[0]`'s.

- **`AttachedStore`** — the handle type `transactionAcross` hands its callback.
  `collection(name, schema, options?)` only: a transaction is already running,
  and the connection under it belongs to `transactionAcross`.

### Changed

- Nothing a caller sees. Internally, collection statements are now
  schema-qualified (`"main"."users"` rather than `"users"`), which is what lets
  one connection address several attached files without their tables colliding,
  and the reopen binding that pins `idField` is keyed per database as well as per
  table name. That registry hangs off the connection, and `transactionAcross`
  opens one per call, so it also carries each store's bindings onto that
  connection before handing out handles and back onto the store's after a commit
  — without which the `idField` guard would be unreachable on this path, and a
  handle could reopen a collection under an identity convention the store itself
  refuses. The per-connection registry is otherwise unchanged: a second
  `createStore` on the same file still starts with an empty one (F018).

## 0.2.0 — 2026-08-14

Two ways an absent value changed a statement's meaning, closed together because
they are one confusion with two answers: the query compiler read `undefined` as
"no-op", the write path read it as "assign", and each file had taken the reading
that is unsafe in its own context.

A minor bump rather than a patch, and rather than folding these into `0.1.0`:
`0.1.0` is already vendored downstream, both changes alter what existing
code does, and one version number naming two materially different trees is the
condition F008 exists to
prevent.

It also carries the non-blocking follow-ups the branch's land review left behind,
below the two above.

### Changed

- **`compileLimitOffset` returns a `CompiledClause`, not a `string` — breaking
  for a direct caller.** It now hands back `{ sql, parameters }` like
  `compileWhere` already did, because the page bounds are bound rather than
  interpolated. The library's own callers are updated; the export is part of the
  public surface, so a consumer that composes SQL through it appends
  `pageClause.sql` and concatenates `pageClause.parameters` after the
  where-clause's own — they bind by position, and `WHERE` precedes `LIMIT` in the
  statement. `compileWhere`, `compileOrderBy` and `jsonExtract` are unchanged
  (F024).

### Fixed

- **An absent value narrows a `where` instead of widening it — breaking.** A
  condition whose value is `undefined` now compiles to a clause matching no row.
  It was *skipped*, so a filter built from state that had not loaded yet lost the
  condition it was written to apply, and a `where` that lost every condition
  compiled to no clause at all — `deleteMany({ ownerId })` with an undefined
  `ownerId` emitted a bare `DELETE FROM` and emptied the collection, while
  `count` and `find` answered over every row
  (F022).
  The rule now holds wherever the value goes missing: in an operator object
  (`{ age: { gte: undefined } }`) and beside a live sibling (`{ status: "open",
  assignee: undefined }` matches nothing rather than every open case).
  A disjunction with one live alternative is unaffected in positive position —
  `OR: [{ assignee: undefined }, { assignee: null }]` still returns the
  unassigned rows, as documented. To mean "no filter", omit `where` or pass `{}`;
  only a clause naming no key matches everything, which is what keeps
  `deleteMany({})` meaningful. **Migration:** a call relying on an `undefined`
  condition to drop out now returns nothing instead of everything — build the key
  conditionally (`...(assignee !== undefined && { assignee })`) where the filter
  is genuinely optional.
- **A gap can no longer be negated into a match — breaking.** A clause carrying a
  missing value anywhere below it compiles to "no rows" under `NOT` rather than
  being negated, at any depth. `NOT` flips polarity, so a disjunction that a
  missing branch *narrowed* produced a correspondingly *wider* complement:
  `deleteMany({ NOT: { OR: [{ assignee: currentUser }, { assignee: null }] } })`
  with an unset `currentUser` deleted every row except the unassigned ones,
  including the rows the missing condition existed to protect. That is the
  "delete everything except these" retention shape and the one the README teaches
  for `NOT`. A disjunction is now allowed to be a usable filter and unsafe to
  negate at the same time, which is the truth about it
  (F022).
  An *explicit* `OR: []` decided "no rows" with nothing missing, so
  `NOT: { OR: [] }` still matches every row. **Migration:** as above — a negated
  filter built from optional state now matches nothing rather than too much.
- **`update()` no longer resets a field to its default — breaking.** A patch key
  holding `undefined` is "not supplied" and leaves the stored value alone. It was
  spread in, so `JSON.stringify` dropped the key and the `.default(...)` every
  non-identity field is required to declare refilled it — replacing a stored
  value with no error, no log and no trace, on `update(id, { title: form.title })`
  with an optional `form.title`
  (F023).
  Clearing a field now means naming the value to clear it to (`{ note: null }`,
  or the empty value the schema takes). The rule covers `ref()` foreign keys too:
  an `undefined` there previously failed the parse loudly — `ref()` carries no
  default — and is now a no-op that keeps the stored reference, so one rule holds
  for every field. `replace()` is unchanged: it is a whole new document, so a
  field omitted there still takes its default; under `{ enforceDefaults: false }`
  it is also the only way to clear a field that declares no default, since such a
  field rests at `undefined` and `update()` has no value left to name.
  **Migration:** a call that relied on `undefined` to reset a field must pass that
  field's value explicitly.

- **A `Date` operand in a typed `where` now works instead of throwing.** The
  typed surface types a `dateParser` field's conditions as `Date`, but
  `toSqlParameter` rejected `Date` operands — so a type-correct comparison like
  `{ at: { gt: new Date(…) } }` compiled at the type level and threw
  `Unsupported filter value` at runtime, and the ISO-string spelling was a type
  error, leaving `dateParser` fields queryable neither way
  (F029).
  A `Date` now binds as `toISOString()` — the exact form `JSON.stringify`
  stores, so every operator and `orderBy` compare chronologically. An invalid
  `Date` is refused naming the operator or field at fault (`Invalid Date
  operand for operator "gt": …`) rather than surfacing as `toISOString()`'s
  opaque `RangeError`. The lexicographic premise is enforced, not assumed: a
  date outside years 0000–9999 stores in the expanded ISO form (`+275760-…`),
  which sorts before every in-range value — `dateParser` now refuses to store
  one and the compiler refuses one as an operand, so a far-future sentinel can
  no longer be silently deleted by a retention filter it should survive.
- **A paged read no longer retains a prepared statement per page.** The `LIMIT`
  and `OFFSET` bounds are bound rather than inlined, so every page of a query
  shares one cached statement. Inlined, each distinct `limit`/`offset` was a
  distinct SQL string and `bun:sqlite` caches a prepared statement per string for
  the life of the connection with no eviction — measured at ~56 MB retained
  across 20k pages of a five-row collection, unbounded, driven by a value an HTTP
  list endpoint normally forwards from its query string, and accumulating once
  per open `Database`
  (F024).
  No behavioural change to what a page returns.
- **Row bounds are validated as *safe* integers.** `limit`, `offset` and
  `maxRows` were checked with `Number.isInteger`, which is `true` for `1e21` — a
  number that no longer denotes one particular integer, and which reached the SQL
  text as the literal `LIMIT 1e+21`. They now use `Number.isSafeInteger`, and
  `maxRows` is additionally refused at `Number.MAX_SAFE_INTEGER` rather than
  below it, because `find()` compiles its ceiling as `maxRows + 1` and that sum
  has to stay representable — otherwise a ceiling accepted at the store's edge
  fails later in the query compiler, which is the wrong edge to report
  (F025). The
  `Invalid maxRows` message now names the upper bound as well as the lower.
- **A malformed row reports its position, not its contents.** The read path
  appended the JSON driver's own message, and JavaScriptCore quotes the token it
  failed on — so a row corrupted to hold a bare identifier reproduced that
  fragment of the stored document into the exception and from there into a log,
  which is the leak the write gate was hardened against, one surface along
  (F021).
  `get()` and `update()` on such a row now say `Malformed JSON at line 1, column
  12 — the parser's own message is withheld…`, still naming the collection and
  the row id. The original `SyntaxError` remains the `cause`, so a caller that
  deliberately inspects it loses nothing. **This covers the `JSON.parse` half
  only.** A row that fails *Zod* still has its `ZodError` message forwarded
  verbatim, and that message does reach stored content — a `z.record()`'s keys on
  both peer majors, and the rejected value itself under Zod 3. An earlier
  revision of this entry described that branch as carrying no values; it does,
  the gap is tracked as
  F028,
  and it is unchanged in this version.

One public type changed — `compileLimitOffset`, above. The absence tracking the
`NOT` guard needs is internal to `src/query.ts`, and `compileWhere`,
`compileOrderBy` and `jsonExtract` still have the signatures they shipped with.

## 0.1.0 — 2026-08-13

The first version worth pinning. Everything below already existed in the working
tree at some point; nothing was ever recorded against a version number, so this
entry is the whole shipped surface rather than a diff against a predecessor.

### Added

- **The store and collection surface.** `createStore` / `createCollection`
  (factory functions, not classes) over one `bun:sqlite` database; one fixed
  `(id TEXT PRIMARY KEY, doc TEXT NOT NULL)` table per collection with Zod
  validating every write and re-parsing every read; `json_extract`
  expression indexes; `get` / `find` / `findOne` / `count` / `insert` /
  `insertMany` / `update` / `replace` / `upsert` / `delete` / `deleteMany`;
  `store.transaction(work)`.
- **Batched joins.** `findByIds` (one `IN` query, deduped, order-preserving),
  `populate(parents, foreignKey, target, as)` — which emits an explicit `null`
  for a missing reference rather than dropping the key — and `ref`
  for typed `prefix_…` foreign keys.
- **`store.checkpoint(mode?)`.** Runs `PRAGMA wal_checkpoint` in `PASSIVE`,
  `FULL`, `RESTART`, or `TRUNCATE` mode; `TRUNCATE` is what reclaims a `-wal`
  sidecar that has grown to its high-water mark. Shipped with tests but recorded
  nowhere and absent from the README until now
  (F016).
- **`dateParser`.** A timestamp that survives storage — accepts a `Date` or an
  ISO string, always yields a `Date`
  (F003).
- **`collection.validate()`** and the **`onParseError`** policy (`"throw"` |
  `"skip"`), so one unparseable row is a listed id to act on rather than a
  broken collection
  (F006).
  Under `"skip"`, `findOne()` streams to the first *readable* match instead of
  taking `LIMIT 1` and filtering it away, so it no longer answers `null` while
  readable matches exist. `find({ limit })` still pages over rows before the
  skip applies and can return a short page — deliberate, and documented under
  `onParseError` in the README.
- **A result ceiling.** `maxRows` on the store and per collection, default
  `10_000` (`DEFAULT_MAX_ROWS`), `null` to disable. An unbounded `find()` throws
  rather than truncating — a silently truncated result is a wrong answer
  (F010).
- **Dotted field paths** in `where`, `orderBy`, and `indexes`, typed to three
  levels (F011), and
  the **`OR` / `NOT` combinators**, which nest and page as one query
  (F012).
- **Per-pragma store options** — `journalMode`, `synchronous`, `busyTimeoutMs` —
  each validated through a closed lookup map before the database is opened
  (F014).
  `busyTimeoutMs` accepts an integer in `0…2147483647`: above that SQLite's
  PRAGMA parser yields `0`, turning a request for a longer wait into no wait at
  all, so it is refused rather than applied.
- **The `enforceDefaults` gate.** `store.collection(...)` walks an object schema
  once and refuses a non-identity field with no `.default(...)`, naming it, so
  the default rule is enforced rather than documented. `{ enforceDefaults: false }` is
  the deliberate exception
  (F015).
  It defaults to `true`, so it is **breaking for an existing schema**: an optional
  field with no default now throws at `store.collection(...)`, including
  `ref("user").optional()` (the identity exemption rides on the object `ref()`
  returns, so a wrapper drops it — write `ref("user").nullable().default(null)`).
  The walk is one level deep; a nested object's members are not checked.
- **Repository hygiene.** A work-tracking register, this changelog, a `LICENSE`
  matching the README's licence claim, and a GitHub Actions gate running this
  repo's own mise task (F008).

### Changed

- **`zod` peer range widened to `^3.24.0 || ^4.3`** so the consumer owns the Zod
  version. It stays a peer dependency: two Zod copies in one process is a class
  of bug this library must never cause.
- **Writes are gated on a round trip.** A document is storable only if its
  stored JSON passes its own schema *and* re-parses to itself, so a schema whose
  parse rewrites an already-parsed value is rejected at the write rather than
  drifting on every read
  (F002,
  F003).
  "Re-parses to itself" is compared structurally, by type as well as by value, so
  a `Date` under `z.record(…, z.unknown())` or a union with a string branch — a
  value whose stored bytes are a fixed point while the value read back is a
  `String` — is refused too. The refusal names the offending **field paths** and
  never the values at them, so an uncaught throw cannot put document content into
  a log. A rejected id is reported the same way — by type ("got a number"), not
  by value, and the message now names the collection it came from.
- **Default pragmas are now `journal_mode=WAL`, `synchronous=NORMAL`,
  `busy_timeout=5000`.** `synchronous` was `FULL`, which cost roughly two orders
  of magnitude of write throughput against the benchmark that justified the
  design (F001);
  `busy_timeout` was `0`, so the second writer threw `database is locked`
  immediately (F004).

### Fixed

- **`update` is atomic.** The read-merge-write runs inside `BEGIN IMMEDIATE` and
  merges into the *stored* document rather than the parsed result of a read, so
  a racing connection waits out its `busyTimeoutMs` and fails loudly instead of
  having its committed change silently overwritten. `replace` takes the write
  lock the same way
  (F005).
- **`contains` / `startsWith` / `endsWith` escape their operand.** `%` and `_`
  are ordinary characters in names and paths; a search box that turned `%` into
  a full-collection scan was a cheap way to make a server unresponsive. `like`
  remains the raw escape hatch and compiles with `ESCAPE '\'`
  (F009). Because `\` is
  now the escape character, a literal backslash in a raw `like` pattern must be
  doubled; it fails closed (matching fewer rows, never more).
- **Every bad operand names itself.** `in` / `notIn` handed a non-array used to
  die as `values.map is not a function` from inside the compiler; they now throw
  naming the operator and the type they got, as `contains` / `startsWith` /
  `endsWith` already did, and `null` reads as `null` rather than as
  `typeof null` (F019).
  No compiled SQL changes for a valid operand.
- **A conflicting reopen throws.** Reopening a collection may extend the schema
  and add indexes, but may not change `idField` — identity is what the stored
  rows are keyed by, so two conventions can no longer be written into one table
  (F013).
  The binding is keyed case-insensitively, because SQLite identifiers are:
  `collection("KS")` and `collection("ks")` are one table and now one binding.
  The check holds within a connection only — a second connection to the same
  file starts empty
  (F018).

### Removed

- **`applyDefaultPragmas`** — breaking. One boolean covered both pragmas, and one
  of them (`PRAGMA foreign_keys`) was a no-op here: documents are JSON blobs and
  no `REFERENCES` clause is ever emitted, so the flag's only real effect was
  turning WAL off, which is never what a caller wants. Replaced by the
  `journalMode` / `synchronous` / `busyTimeoutMs` options above; `PRAGMA
  foreign_keys` is gone entirely, with the reason recorded in a comment in
  `src/store.ts`. No deprecated alias is carried — the package was at `0.0.0`
  with a single vendored consumer
  (F014).
