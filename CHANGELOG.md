# Changelog

All notable changes to the Karate Test Generator extension will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [2.6.0] - Release candidate

### Added

- **Test management** — Group Test Explorer examples by root and outline, preview Git impact and run selected tests with profiles and shared queues.
- **Quality Center** — Compare run and mutation trends, inspect failure evidence, review latency budgets and export quality decisions to JSON, HTML or JUnit.
- **Maintenance and data** — Trace helper outputs, preview setup and fixture extraction, generate synthetic datasets and export supported HTTP sequences to k6 and Gatling.
- **Local services** — Start isolated loopback mocks with seeded data, reset controls and scheduled faults.

### Changed

- Improved history migration, execution scope checks and packaged extension verification.

## [2.5.0]

### Added

- **Karate formatting** — Format documents, selections and files on save with configurable table alignment, blank lines and optional formatting for embedded JSON and XML.
- **Workspace navigation** — Find definitions, references and symbols, inspect declarations on hover and preview supported renames across files.
- **Live diagnostics** — Review unresolved references, variable usage and OpenAPI mismatches with targeted Quick Fixes.
- **Dependency exploration** — Trace callers, linked files, API operations and circular references across features.
- **OpenAPI editor tools** — Select a contract per workspace folder, navigate to an operation and preview response assertions in a separate editor.

### Changed

- **Smart suggestions** — Local completion now uses paths and response fields from the selected contract and field names and types from evaluated recordings.
- **Contract review** — Compare operations against a tracked baseline, inspect affected scenarios and indirect callers, then accept the reviewed version as the next baseline.
- **Runtime coverage** — Distinguish current, stale, unknown and uncovered operations using contract and operation fingerprints.

### Improved

- **Test generation** — Improved request handling and response checks across OpenAPI, GraphQL and Postman, with better preservation of edited files during regeneration.
- **Execution and reporting** — Improved run verification, scenario coverage and mutation comparisons across matching workloads.
- **Privacy** — Expanded credential masking across imports, recordings and exported evidence.

## [2.4.0] - 2026-12-16

### Added

- **Response mutation testing** replays native Karate checks against up to 100 variations of a captured response. Test missing and unexpected fields, nulls, types, booleans, numbers, strings, arrays, HTTP status, headers and simulated delays.
- **Assertion coverage** shows which lines caught a change. Compare masked values and use **Insert & retest** to try a suggested assertion on the same capture.
- **OpenAPI and business rules** generate schema violations and cross-field changes. Dependency testing changes an earlier response while holding later captures fixed.
- **Workspace and CLI runs** support saved fixtures or explicitly trusted live baselines. Export HTML, JSON and JUnit XML and gate scores, regressions, partial analysis and inconclusive results.

### Fixed

- `maxDrop` compares the latest passing run with the same workload and sampled mutation identities. Older history without these identities needs a new passing baseline. Other gates still apply on the first run.
- `failOnPartial` distinguishes omitted request setup from skipped checks. Unsupported steps and capped samples can still fail the gate.

## [2.3.0] - 2026-12-12

### Added

- **Karate: Import cURL from Clipboard** turns a Bash request into an unsaved `@ignore` scenario without sending it. Supports Postman multiline JSON, Chrome Bash escapes, bundled switches such as `-fsSL`, `--json` and vendor JSON media types. Credentials, query values and body values become samples. Review the retained host, path and field names.
- **Karate: Insert Assertions from JSON Clipboard** offers type checks from a sample response and optional `match each` checks for uniform arrays of flat objects. Select the checks to insert after a method or status step.
- **Karate: Check OpenAPI Coverage from Recorded Run** compares one recording with an OpenAPI 3.0 or 3.1 file. It flags undocumented statuses even for passing scenarios and can draft ignored scenarios for unobserved operations. Ambiguous calls mark only the matching operations as unknown. Incomplete recordings suppress drafts.

### Fixed
- A Karate jar is now identified by the version stored inside it, not its file name, so a 2.1+ jar named `karate.jar` is recorded. When recording is on and a run cannot be recorded, the reason is shown ([#10](https://github.com/mov2day/KaratePlugin/issues/10)).
- A run with no machine-readable report now says the results could not be read, instead of "Karate did not produce a report", keeps a link to that run's recording, and shows as an error rather than a failed test in Test Explorer. Plain Gradle builds now work without changes: the extension forwards `karate.options`, `karate.output.dir`, `karate.env` and configured system properties to the test JVM with a temporary init script ([#9](https://github.com/mov2day/KaratePlugin/issues/9)). The notification is short, with **Show details**.
- A run is no longer shown as passed when a Cucumber JSON file is missing or empty: the report is checked against the counts in `karate-summary.html` and the run recording.
- A damaged Cucumber JSON file was skipped silently, so a run could show as passed on the remaining files. Such a run now reports that its results could not be read, and names the files and any failures the others list.

## [2.2.0] - 2026-12-02

### Theme: Run recording and the Run Inspector

### Added
- **Run recording** for Karate 2.1+ on the standalone CLI and Gradle (Maven is wired but not yet verified): every step, request and response, and variables at a failed step, with secret-looking values masked. Called features and `callSingle` are included. Settings `karateDsl.execution.recordRuns` (off by default) and `karateDsl.execution.keepRecordings`.
- **Run Inspector** (**Karate: Inspect Last Run**): opens on the failing step with its request, response, variables and call chain, compares with the last passing run, and re-runs to that step in Workbench or the debugger. Linked from failure notifications and Test Explorer.
- **Set up prompt** offering run recording after a failed run (and Karate 2.1 when needed), and **Karate: Set Up Run Recording**.
- Commands to browse recordings, compare two runs, create a Karate mock from a run, export the recorder for CI and open recordings from GitHub Actions artifacts.
- MCP tool `get_run_evidence`.
- See the [recording guide](docs/recorder.md).

### Changed
- **Run recording is opt-in** (`karateDsl.execution.recordRuns`, off by default). Turn it on with **Karate: Set Up Run Recording** or from the offer after a failed run. Secret-looking values are masked by name and pattern; a secret under an ordinary name, in a URL path or in free text can still be recorded.

### Fixed
- **Open** on a scenario in Runs could fail with "This scenario no longer resolves inside the selected workspace", for projects in a subfolder, `classpath:` paths and Karate 1.x dotted names. Run history now stores workspace-relative paths.
- The result lens above a Scenario failed with "command 'karate-dsl.showScenarioDetails' not found"; it now opens the Run Inspector, or shows the result when the run was not recorded.
- The Copilot activity status bar item pointed at a command that did not exist.
- Execution settings can now be set per workspace folder.

### Notes
- The default jar is still Karate 1.5.0.RC3, which is not recorded.
- Maven recording has not been verified against a real Maven build, and the GitHub Actions download and CI steps have not been run against GitHub.
- A project with its own `karate-boot.js` needs `boot.ext('flightrecorder');` for Gradle or Maven runs to be recorded.

## [2.1.0] - 2026-11-05

### Theme: Free Karate language support

### Added
- **Karate language mode (`karate-dsl`).** Syntax highlighting (steps, `match` operators, fuzzy markers, `#(...)` expressions, tags, example tables, embedded JSON, XML and JavaScript) and folding for Karate `.feature` files. It is applied automatically only when the official Karate extension is not installed and the file or workspace looks like Karate; plain Cucumber files are left alone. New command **Karate: Use Karate Language Mode** and setting `karateDsl.language.autoDetect`.
- **Smart suggestions, built in.** A local engine (no AI model, no network) in the `karate-dsl` mode: ghost-text prediction of the next step from workflow rules (url, path, request, method, status, match) and from patterns repeated in the same file, ranked keyword completion, your variables with their shapes, object keys, `response.` fields learned from `match` lines in the file, the `karate.*` API (checked against Karate 2.1.4), HTTP methods, status codes, header names and values, `configure` keys, tags, `path` values used in other features, `karate-config.js` variables, `match` operators, fuzzy markers and `read('...')` / `classpath:` paths. Predictions learn from this file and the project's other features (strongest when the same request path and method were written before) and fall back to workflow rules; on the Petstore sample the right step is among the top three about 83% of the time for steps that repeat in the project. Setting `karateDsl.language.smartSuggestions` turns the ghost text off.
- **Folding.** Feature, Rule, Background, Scenario, Scenario Outline, Examples and doc-strings each fold on their own (a doc-string folds from its opening `"""`).
- **Step debugger.** Breakpoints on Gherkin steps, continue, step over, step in and step out, a variables view and an evaluate box (for example hover or Watch `user.name`). The Pause button stops a running feature before the next step (a step already in flight, such as a slow request, finishes first). Run **Karate: Debug Feature** or use a `karate-dsl` launch configuration. It is built on Karate's open `debugSupport` hooks and does not use the Karate IDE jars; it needs Karate 2.1+ and Java 21+. JavaScript statements inside a step are not stop points.
- **Set up prompt.** The first time a Karate feature is opened in a project with nothing runnable set up, a one-time message offers to download Karate through the existing verified download.
- **Review request.** After a few successful runs or Workbench assertions, a single optional prompt asks for a short review (at most twice, never again after "Don't ask again"). Setting `karateDsl.reviewPrompt.enabled` turns it off. No network calls or telemetry.

### Fixed
- **Runs with Karate 2 were reported as "Karate did not produce a report (exit 0)".** Karate 2 writes HTML only, while the extension looked for the Karate 1 summary file. The extension now asks Karate 2 for Cucumber JSON (`-f html,cucumber:json`, unless you set your own formats) and reads results from it, for the standalone CLI, Gradle and Maven, so Run, Test Explorer and the review-prompt count work. Several Karate runners in one project no longer stop a run: the best fit is chosen (see `karateDsl.execution.runnerClass` to override).

### Changed
- New display name and description to reflect free Karate support in VS Code, Cursor, Windsurf and VSCodium; new keywords; README now leads with what is included.
- The linter also runs on `karate-dsl` documents.

## [2.0.6] - 2026-11-04

### Theme: Karate Workbench

### Added
- **Karate Workbench.** Run a scenario one step at a time from the editor against your real Karate configuration and see the response beside your code. A **Send** action above each `method` step (and the **Karate Workbench: Run to Cursor** / **Run This Step Only** commands) runs the steps in a persistent Karate 2 session, so variables carry over like a notebook. It uses the project's `karate-config.js`, `karate.env`, `callSingle`, Java helpers and Gradle/Maven dependency jars. See the [Workbench guide](docs/workbench.md).
- **Click-to-assert.** Hover a response field to insert a `match` (type or value), a `def`, a schema match, or a status check into the scenario. New lines go right after the last step that ran, so the next run reuses the session instead of sending the request again.
- **Advanced assertions.** **more...** on any field, object, array, the response bar or a response header lists options for that data type: contains, starts or ends with, regular expression, length, ranges, whole number, close to, optional, array size, every item, contains only, object fields, exact match ignoring changing fields, response time, status class, and header checks. Fields that change on every response (ids, dates, tokens) only get options that stay true on the next run, and secret-looking fields only get options that do not copy the value.
- **Safety.** Secret-looking values are masked in the Workbench view and never written into your test. Write requests (`POST`, `PUT`, `PATCH`, `DELETE`) to an environment whose name or base URL host matches `karateDsl.workbench.productionPattern` ask for confirmation first. Nothing runs in an untrusted workspace.
- New settings: `karateDsl.workbench.codeLens`, `.karateVersion`, `.javaPath`, `.requestTimeoutSeconds`, `.productionPattern` and `.buildArgs`.
- The Karate 2.1.4 jar's SHA-256 is now pinned in the downloader.

### Changed
- **Activation.** The extension now activates when the workspace contains a `.feature` file (`workspaceContains:**/*.feature`), so CodeLens actions such as **Send** appear without first opening the sidebar.
- The README, landing page and package description now lead with Workbench.

### Notes
- Workbench needs Karate 2.1 or newer and Java 21 or newer. Scenario Outlines, browser steps and Karate 1.x are not supported in Workbench.
- The extension package now includes a small Java session host as plain `.class` files (about 20 KB). Building the package needs a JDK 21 or newer; CI installs one and verifies a pinned Karate jar for the integration tests.
- Maven support follows the Gradle approach but has not been run against a real Maven build yet. Windows wrapper scripts are untested.

## [2.0.5] - 2026-10-25

- **No bundled Karate jar.** The ~68 MB Karate jar is no longer packaged; it is downloaded from GitHub Releases after an explicit prompt, SHA-256 verified for known versions, and cached in global storage. Set `karateDsl.execution.jarPath` for offline use. Also: untrusted workspaces are declared unsupported and the Java probe no longer uses a shell.

- **Automated releases.** Merging to `main` tags `v<package.json version>` (if new), builds the VSIX, creates a GitHub release, and publishes to the VS Code Marketplace and Open VSX when `VSCE_PAT` / `OVSX_PAT` secrets are set. Bump `version` in `package.json` to cut a release.

### Changed
- **Business enrich follows AI use.** `ai.enrich` now defaults to `business`: when AI generation is enabled (`karateDsl.useCopilot`, via the provider you selected) the model also gets the business context and may add marked `# AI-proposed` scenarios. Without AI nothing changes. Set `ai.enrich: "off"` in the config file to opt out.
- **AI business enrich covers GraphQL, Postman and HAR.** GraphQL generation now honors `karateDsl.useCopilot` (it was always off) and its model carries field, argument and type descriptions plus enum values. Postman models carry folder names, request descriptions, `pm.test` titles and saved example names; HAR models carry the resource tag and observed id flows. Descriptions are model-only and credential-redacted; generated features are unchanged.

### Fixed
- Postman `UNSUPPORTED (pm script)` comments and model entries no longer repeat credential-looking text from a script.

## [2.0.4] - 2026-10-24

### Theme: Generation quality (Karate 2.x)

### Breaking behavior
- **Karate v2 / Java 21+ target.** Generated suites require Karate 2.x and Java 21+. The bundled Karate 1.5.0.RC3 jar cannot run them; configure `karateDsl.execution.jarPath` or `karateDsl.execution.karateVersion` for Karate 2.x before Run, CodeLens, or Scout verification.
- **Exploratory scenarios are now opt-in.** Speculative `@exploratory` scenarios are no longer generated by default. Enable them with `scenarios.exploratory` in `.karate-generator.json` or `karateDsl.generation.exploratory`. The legacy `testTemplate` value `detailed` maps to exploratory on.
- **Generated config files.** Generation now scaffolds `karate-config.js`, `karate-config-<env>.js` (or `config/<env>.json` with `karateDsl.generation.configMode: env-json`), `common/auth.feature`, `common/utils.feature`, `data/*.json`, and `schemas/*.json`. An existing `karate-config*.js` is adopted and never overwritten. Features no longer hard-code `http://localhost:8080`.
- **`.karate-generator.json`.** A new workspace config file (`karateDsl.generation.configFile`) overrides VS Code settings. `karateDsl.generation.structuringStrategy`, `autoTag`, `smartTestData`, `scenarioOutlineThreshold`, `sharedStylePath`, and `karateDsl.outputPath` are deprecated but still read.
- **`@lock=<name>` replaces `@parallel=false`.** `@parallel=false` is not supported in Karate v2; rule `V2-LOCK-001` flags it and offers a quick fix.
- **Regeneration rules changed.** Generated feature files carry a header with a content hash. Unchanged files are overwritten, edited files get a `<name>.generated.feature` sibling, and user-owned config, data, and schema files are never overwritten.
- **Safer generated output.** Output-path traversal and absolute output paths are rejected. A user-edited generated sibling is preserved by choosing a unique `<name>.generated.generated.feature` path. Karate v2 dry runs stage content in a temporary directory before protected writes; parse failures produce draft siblings rather than replacing existing features.
- **Legacy generation safety.** MCP OpenAPI generation now uses the shared pipeline and protected writer. Legacy spec sync gates its compatibility output and writes a sibling for review instead of replacing a scenario in place; the legacy generator no longer supplies a localhost fallback.
- **Old `.github/skills` replaced by `skills/`.** The AI skill pack now lives in `skills/` with `skills/manifest.json` and ships in the extension package. Skills in a workspace `.github/skills` folder are still loaded as extra, lower-priority guidance.
- **`ResourceLifecycleAnalyzer` removed.** Recorded sessions no longer produce per-resource lifecycle scenarios, response-time assertions, or commented negative ideas. Session and HAR output use `<slug>/<slug>.feature` (no timestamp) with the `domain` layout; `flat` and `method` layouts emit `<slug>.feature`. Output respects the no-clobber rules, and session logs mask credentials.
- **Templates are ignored for OpenAPI/Combined generation.** User-chosen test templates are no longer honoured for OpenAPI or Combined generation (and Jira output continues to ignore `template`); the contract-driven pipeline selects scenarios.
- **MCP generation writes files.** `generate_tests` writes protected scaffold, data, and feature files and returns absolute paths. `include_background` is ignored because the v2 pipeline always emits a safe Background.
- **Reusability engine retired.** The caller-less regex-driven reusability engine is internal only and is not exposed as a command. Reuse now comes from the scaffolded `common/` helpers and from `callonce` only for pure-data blocks.

### Added
- **Pipeline and output by mode.** OpenAPI and combined OpenAPI + Confluence now use the adapter → normalized model → planner → renderer → scaffolder → optional AI refiner → quality gate → protected writer → optional staged dry-run pipeline. They produce layout-strategy feature files, a safe Background, contract-derived status/schema assertions, request `data/` and response `schemas/` where planned, and category-tagged positive, negative, edge, boundary, and security scenarios. Required/enum/boundary negatives, CRUD chaining, and 401/403 scenarios are planned only where the supplied contract supports them; `@exploratory` is opt-in.
- **Requirements modes.** Confluence and Jira acceptance criteria are mapped to contract operations when possible; otherwise their output is an honest, traceable `@ignore` draft instead of a runnable guessed request. Combined mode appends those requirement drafts to its contract features.
- **Import modes.** Postman conversion preserves supplied requests, variables, authentication, scripts, assertions, and order as native Karate scenarios. HAR/session conversion preserves captured flow and writes `<slug>/<slug>.feature` (no timestamp); captured/session logging redacts credentials. GraphQL builds a model from the supplied schema and produces features that use supplied operations/variables and assert data and errors. Directory batch gives each specification a namespace to prevent output collisions.
- **Scout, MCP, and maintenance paths.** Scout suite save now gates and demotes failing scenarios before the protected writer saves its suite. MCP `generate_tests` routes OpenAPI through the shared pipeline, writes the protected scaffold/data/features, returns generated files, and always emits the safe Background (`include_background` is obsolete). Legacy spec sync gates compatibility output and always creates a review sibling rather than replacing a scenario in place. Coverage-dashboard append rejects changes that introduce new gate errors and uses protected sibling output when the target lacks a consistent generated header. AI enhancement and repair use the shared prompt/refinement contracts; rejected refinement retains deterministic output.
- **Project scaffold.** New projects can include `karate-config.js`, `karate-config-<env>.js` or `config/<env>.json`, `common/auth.feature`, `common/utils.feature`, `data/*.json`, and `schemas/*.json`. Existing `karate-config*.js` files are adopted, never overwritten. Secrets are read only through `karate.sysenv(...)` or system properties. An authored `common/auth.feature` can declare supported security schemes with `# Configures: schemeName, otherScheme`; absent coverage causes affected secured operations to become drafts, while a missing header warns that coverage cannot be verified.
- **Configuration and migration.** Added validated `.karate-generator.json` project configuration. Precedence is built-in defaults, then VS Code settings, then this workspace file; invalid files/keys warn and fall back rather than block generation. It supports `karateVersion`, `layout`, `config`, `style`, `tags`, `scenarios`, `data`, `ai`, and `gate` fields documented in `docs/generation.md`. Legacy settings remain a lower-priority layer; `testTemplate` is only migrated when no config file exists: `standard` keeps defaults, `detailed` enables exploratory scenarios, and `minimal` selects positive/negative categories.
- **Settings added.** Added `karateDsl.generation.configFile` (the project config path), `karateDsl.generation.configMode` (`standard` or `env-json` scaffold mode), and `karateDsl.generation.exploratory` (opt-in exploratory scenarios). The project configuration is the preferred place for their corresponding choices.
- **Quality gate and linter.** Added the shared `Karate Gate` linter integration and optional staged Karate v2 dry run. Rules can be disabled with `karate.linter.enabledRules`; duplicate same-line `K001`/`S002` diagnostics are suppressed. `V2-LOCK-001` flags `@parallel=false` and offers the `@lock=<name>` quick fix. Dry run uses a v2 CLI found on `PATH` or a configured v2 JAR with Java 21+; no CLI, disabled dry run, environmental failures, or unrecognized non-zero output are explicitly **skipped**, not passes.

| Rule | Meaning |
|---|---|
| `V2-GHERKIN-001` | Step is outside a Background or Scenario. |
| `V2-GHERKIN-002` | Step appears after an `Examples:` table. |
| `V2-LOCK-001` | `@parallel=false` is unsupported in Karate v2; use `@lock=<name>`. |
| `V2-CFG-001` | Feature hard-codes an HTTP URL. |
| `V2-CFG-002` | Request has no URL set in Background or scenario. |
| `V2-SEC-001` | Step contains a literal credential or secret. |
| `V2-ASSERT-001` | Request scenario does not assert status. |
| `V2-ASSERT-002` | Successful 2xx scenario lacks a body assertion. |
| `V2-ASSERT-003` | 2xx scenario checks only status and timing, not content (warning). |
| `V2-ASSERT-004` | 2xx scenario's only body assertion is a bare `#object` / `#[]` marker (warning). |
| `V2-ASSERT-005` | 4xx scenario (not 401/403) asserts only the status (warning). |
| `V2-ASSERT-006` | 2xx POST scenario never checks the created resource (warning). |
| `V2-DRAFT-001` | Runnable scenario still contains `TODO`. |
| `V2-DUP-001` | Scenario name is duplicated. |
| `V2-API-001` | `karate.stop(` would hang CI. |
| `V2-API-002` | `karate.toJava(` is discouraged in v2. |
| `V2-NUM-001` | Integer literal exceeds JavaScript safe range. |
| `V2-REF-001` | `read('classpath:...')` target is unknown. |
| `V2-TAG-001` | Category tag differs from configured taxonomy. |
| `V2-REUSE-001` | `callonce` is used for auth/header/setup instead of `call`. |
| `V2-PARSE-001` | Staged v2 dry run reported a parse error. |
| `V2-AI-001` | AI returned empty output. |
| `V2-AI-002` | AI dropped an input scenario. |
| `V2-AI-003` | AI invented contract paths or references. |
| `V2-AI-004` | AI output is not the requested Karate shape. |
| `V2-AI-005` | AI output has an unterminated docstring. |
| `V2-AI-006` | AI made an input `@ignore` Feature or Scenario runnable. |
| `V2-AI-007` | AI enrich-business added a scenario without `# AI-proposed: <reason>` or with gate errors. |

- **AI skill pack and output contracts.** Bundled Karate v2 guidance now lives in `skills/`, selected through `skills/manifest.json`; workspace `.github/skills` remains extra, lower-priority guidance. `PromptBuilder` centralizes task focus and the pure-Karate output contract, sanitizes evidence boundaries, and also supplies a plain-text completion path for non-feature requests. Feature refinement cleans fences/prose, rejects invalid, invented, dropped, shape-invalid, docstring-invalid, or undrafted output, then allows one repair round and reports rejections.
- **Safety and robustness.** Source adapters share secret redaction; raw bodies with credential-like fields are omitted, body scanning is capped at 100k where it cannot be safely scanned, and credential/JWT detection uses bounded regular expressions. Protected writes reject absolute paths, `..` traversal, and unsafe symlink targets. Generated headers carry a SHA-256 body hash; edited files gain `.generated.feature` siblings, including the unique `.generated.generated.feature` chain. Dry-run failures are evaluated before protected writes and become draft siblings.
- Documentation: [docs/generation.md](docs/generation.md).

### Changed
- The supported generation commands now route through the shared pipeline: **Generate Tests from OpenAPI**, **Generate Combined Tests**, **Generate Tests from Confluence**, **Import Postman Collection**, **Import HAR File**, **Stop Recording & Synthesize**, **Generate Tests from GraphQL**, **Generate Tests from Directory**, **Generate Tests from Jira**, and Scout suite save. MCP generation is also pipeline-backed; legacy spec sync remains compatibility-only and side-by-side.
- `V2-GHERKIN-002` now rejects steps after `Examples:` to match Karate v2 parsing. The Settings UI points deprecated generation settings to their `.karate-generator.json` replacements: `structuringStrategy` → `layout.strategy`, `autoTag` → `tags.auto`, `smartTestData` → `data.smart`, `scenarioOutlineThreshold` → `scenarios.outlineThreshold`, `sharedStylePath` → `style`, and `karateDsl.outputPath` → `layout.outputRoot`.

### Fixed
- Plain-text AI completions now use the explicit text output contract rather than a feature-only contract. Prompt construction preserves the requested output shape while treating evidence as data.
- Spec-diff matching is hash-aware; coverage-dashboard append and generated output use the protected writer rather than overwriting edited content.
- Auth coverage checking honors the `# Configures:` contract, and feature parsing/preflight is comment-aware. Bounded scanners and redaction avoid unbounded credential matching and unsafe large-body processing.

### Security
- Generation and captured-session paths redact credential-like content; generated scaffold never persists secrets. Workspace-confined, symlink-safe protected writes reject unsafe paths before writing.

### Removed
- `ResourceLifecycleAnalyzer`, per-resource recorded-session lifecycle scenarios, response-time assertions, commented negative ideas, `ScenarioOutlineBuilder`, the unused `copilotService.ts.bak`, and the unused detailed-template `{{source}}` placeholder were removed.
- No contributed VS Code setting IDs were removed; legacy generation settings remain available for migration.

### Deprecated
- `karateDsl.generation.structuringStrategy`, `karateDsl.generation.autoTag`, `karateDsl.generation.smartTestData`, `karateDsl.generation.scenarioOutlineThreshold`, `karateDsl.generation.sharedStylePath`, and `karateDsl.outputPath` remain read but are deprecated in favor of the project-config replacements listed above.

### Known limitations
- No Karate v2 CLI was available for this release, so generated output was not executed against Karate v2 (not executed: no v2 CLI available). `configure` persistence through `call`, the `##ignore` marker, and the dry-run output format are unverified. See the known-limitations section of docs/generation.md.

### Upgrade notes
- [ ] Run generated suites with Karate 2.x and Java 21+; configure `karateDsl.execution.jarPath` or `karateDsl.execution.karateVersion`.
- [ ] Add `.karate-generator.json` to make project layout, config mode, categories, data, AI, and gate choices explicit.
- [ ] Expect `.generated.feature` review siblings when a generated feature has been edited; repeated edited siblings extend the `.generated` chain.
- [ ] Migrate `@parallel=false` to `@lock=<name>`.
- [ ] Review `common/auth.feature` and add its `# Configures:` header if you maintain auth yourself.

## [2.0.3] - 2026-09-13

### Added
- Karate Scout workspace with Chrome/Edge selection, dedicated application profiles, and an optional authenticated local companion for existing signed-in tabs.
- Action/API journey map, inferred dynamic data links, explicit business expectations, bounded browser variations, failure evidence, and reauthentication checkpoints.
- Readable Karate suites with reusable authentication/reset references and separate browser/API verification outcomes.
- Sanitized journey save/reconnect, scoped HAR fallback, a local sample checkout, and browser/companion regression tests.
- Scout setup guide documenting enterprise-policy and managed-SSO pilot boundaries.

### Changed
- README and GitHub Pages now introduce Scout with browser setup, a sample journey, and separate browser/API verification outcomes.
- HAR import decodes base64 response bodies, restores missing MIME headers, validates malformed entries, and treats unsuccessful network captures as incomplete.

### Fixed
- Browser exploration waits for captured response bodies before assessing assertions.
- Saved journeys preserve business assertions through privacy filtering and reconnect without losing the recorded flow.
- Draft or skipped API scenarios cannot establish complete Karate verification; changed expectations require a fresh export.

## [2.0.2] - 2026-09-01

### Fixed
- Closing and reopening the Test Management webview no longer reads from an already disposed panel, preventing the `Webview is disposed` error and allowing the workspace to open repeatedly.

## [2.0.1] - 2026-08-31

### Changed
- Unified AI provider and model routing across generation, imports, coverage, repair, and MCP workflows, with quota-conscious Copilot model tiers and same-provider fallback.
- Added immediate, accessible progress feedback for long-running generation, import, execution, analysis, repair, Bug Hunter, and export actions.
- Synchronized navigation between the compact sidebar and expanded Test Management workspace, including a subtle full-view cue.

### Fixed
- Restored project-aware execution for simple projects, Maven and Gradle modules, custom runner configurations, and exact CodeLens scenario runs.
- Coverage analysis can run from an OpenAPI specification alone, while optional feature files enable exact scenario mapping.
- Postman, HAR, and other managed imports now honor the UI's AI selection without showing a duplicate prompt.
- Copilot refreshes stale model availability after `model_not_supported` responses and retries only within the selected provider.
- Long-running actions visibly acknowledge user input and prevent accidental duplicate starts.
- Expanded webviews can be closed and reopened safely; existing views are focused instead of duplicated, and late messages no longer target disposed views.

## [2.0.0] - 2026-08-29

### Theme: Karate Test Management Workspace

### Added
- A professional, keyboard-first Test Management workspace with Overview, Test Library, Runs, Quality, Create & Import, and Operations areas.
- A compact Activity Bar view for everyday access plus a dedicated expanded workspace for full test-management workflows.
- Git-friendly, UUID-based workspace state under `.karate-test-management/`, including safe legacy-history migration and per-folder multi-root isolation.
- Indexed test library search, scenario traceability (owner, lifecycle status, Zephyr key), executable run profiles, live run drill-down, and guarded Quality finding transitions.
- Quality work queue inputs from coverage, specification changes, project health, and Bug Hunter results.
- Locally bundled webview assets, strict CSP, application branding, and package checks for webview debug/CDN regressions.
- In-shell coverage analysis, project-health summaries, Bug Hunter outcomes, CI repair queue routing, and safe run replay.
- A user-invoked bug reporter that collects redacted diagnostics and opens a clean public issue without exposing raw logs.
- Unified AI routing for Copilot, VS Code model providers, Claude API, and Ollama, configured through **Karate: Configure AI Routing**.
- Live provider model discovery, exact model selection, task-focused Karate prompt composition, and AI routing contract tests.
- A shared progress experience for long-running workspace actions, with an accessible activity strip, button-level busy feedback, percentage updates where available, and reduced-motion support.

### Changed
- Run history is retained as entity-per-file workspace data and follows `karateDsl.execution.historyLimit`.
- Scenario repair uses exact matching rather than substring replacement; ambiguous repairs are refused.
- Completed executions now return to the Runs area instead of opening a separate report panel; coverage and health summaries persist with workspace state.
- Execution now discovers the nearest runnable project and selects standalone CLI, Maven, Gradle, or a configured custom runner consistently for feature, folder, tag, and CodeLens scenario runs.
- Coverage analysis accepts an OpenAPI specification by itself; feature selection is optional and enables exact scenario mapping when available.
- GitHub Copilot is the default AI provider. Its model list is discovered from VS Code at request time; removed or unavailable models are never fabricated.
- Copilot defaults to quota-conscious Efficient routing. Balanced is optional, while Highest quality is explicit opt-in and never used as an automatic escalation.
- Copilot automatic routing now categorizes live model families by capability and cost: Haiku/Luna-class models handle lightweight analysis, Sonnet/Terra-class models handle production generation, and Opus/Sol-class models remain explicit high-quality choices.
- Model routing is task-aware rather than context-window-driven, and unknown future model families remain manual-only until categorized.
- Provider selection is now strict: unavailable models retry within the selected provider, while unavailable providers never trigger a fallback to a different backend. The legacy `auto` provider value resolves only to Copilot.
- All generation, import, coverage, repair, flakiness, suggestion, and MCP AI calls now pass through the same provider and model layer.
- Bundled Karate skills are selected by task and capped to a focused context budget instead of injecting every skill into every request.
- Process-start actions now use one lifecycle across generation, Postman/HAR/GraphQL imports, test execution, coverage, health and specification analysis, repair, Bug Hunter, exports, and style learning. Other process buttons remain disabled until the active operation finishes to prevent duplicate starts.
- Compact and expanded workspace navigation now stays synchronized. Changing an area in the sidebar provides a subtle full-view cue, and opening the full workspace focuses the existing editor tab when one is already available.
- This is a major UI redesign. Existing command IDs and settings remain available.

### Fixed
- Restored feature and scenario CodeLens execution, including exact scenario line/name targeting.
- Restored simple-project execution and custom Maven/Gradle runner configurations across workspace layouts.
- Restored v1.5.2 functional paths for generation, coverage, project health, Bug Hunter, and execution inside the redesigned workspace.
- The Create & Import AI checkbox now controls the complete OpenAPI, Confluence, combined, Postman, and HAR run instead of being discarded during command routing.
- Postman and HAR imports launched from the management workspace no longer show a second AI-enhancement prompt after the user already made that choice in the UI. Standalone Command Palette and Explorer launches retain their prompt for backward compatibility.
- Coverage analysis and missing-test generation now preserve the configured AI provider rather than silently switching to a Copilot-specific path.
- Explicit provider and model selections are retained across AI-assisted services; unavailable exact models are re-routed through the active cost policy instead of silently escalating to the largest high-quota option.
- Copilot `model_not_supported` responses are treated as stale model availability, causing one live-catalog refresh and a same-provider retry instead of surfacing an immediate provider error.
- Long-running actions no longer appear unresponsive after selection; the workspace now acknowledges the action and keeps its status visible until completion or failure.
- Closing the expanded workspace no longer leaves a disposed webview target behind. The workspace can be reopened reliably, and late asynchronous results are safely ignored when their originating view has already closed.

## [1.5.2] - 2026-06-19

### Theme: Small Karate v2 Migration

### Added
- **Karate v1 to v2 migration**
  - New command: `Karate: Migrate Feature to v2`
  - Available from `.feature` file right-click only
  - Replaces the selected feature file in place; no new file is created
  - Migrates `@parallel=false` to `@lock=<feature-name>` and removes obsolete `scope: 'caller'`
- **Safe Karate CLI selection**
  - Added `karateDsl.execution.jarPath` for an exact local standalone JAR
  - Added `karateDsl.execution.karateVersion` for an opt-in downloaded standalone JAR version
  - Blank settings keep the bundled Karate `1.5.0.RC3` JAR for existing users
  - Karate 2.x runs check for Java 21+

## [1.5.1] - 2026-06-18

### Theme: API Bug Hunter and Release Hardening

### Added
- **Karate API Bug Hunter**
  - New command: `Karate: Hunt API Bugs`
  - Runs bounded OpenAPI-derived live probes against a local or staging API
  - Detects schema drift, 5xx crashes, validation bypasses, missing-auth acceptance, BOLA smoke findings, and injection-smoke findings
  - Exports interesting findings as runnable Karate regression scenarios
  - Shows a findings dashboard with severity, category, request/response summary, curl reproducer, and Karate scenario
  - Adds Probe Trace details for every executed probe, skipped probe reason, response status, and linked finding
  - Adds a Bug Hunt tab in the extension sidebar to launch the same workflow without using Command Palette
  - Reads the target base URL from OpenAPI `servers.url`, with a prompt fallback when it is missing or invalid
- **Bug Hunter Safety Settings**
  - Added safe mode, max request, timeout, concurrency, and destructive-method controls under `karateDsl.bugHunter.*`
  - Authorization header storage uses VS Code SecretStorage and redacts secrets in reports
- **Release Verification Gate**
  - Added clean, typecheck, verify, and package-content audit scripts
  - Added GitHub Actions CI for install and verification

### Changed
- **Packaging Hygiene**
  - VSIX packaging now excludes local agent files, GitHub metadata, compiled tests, debug leftovers, source maps, backup files, and generated VSIX archives
  - Prepublish compile starts from a clean `out/` directory to avoid stale runtime files
- **Lint Gate**
  - Existing lint debt is surfaced as warnings so release verification can run green while preserving visibility

## [1.5.0] - 2026-05-24

### Theme: Reliability and Guidance Pass

### Added
- **In-Extension Help Refresh**
  - New quick-start guidance in the Help tab for first-time users
  - Added usage guidance for AI setup, coverage dashboard, flakiness tiers, shared style path, CI repair, and MCP setup
  - Expanded quick actions coverage for GraphQL and directory flows
- **Targeted Regression Coverage**
  - Added tests for CI pull-mode dedupe / retry behavior
  - Added MCP repair tests for dry-run, apply, `Scenario Outline`, and unmatched-scenario handling
  - Added test coverage for flakiness thresholds and shared-style fallback behavior

### Changed
- **Shared Style Application**
  - `karateDsl.generation.sharedStylePath` is now applied across OpenAPI, Confluence, Combined, Directory, explorer direct, sync, and coverage-generated test flows
- **Execution Visibility**
  - Execution report summaries now include flakiness tier counts
  - User-facing run notifications now surface stability tier breakdowns when available
- **README Release Notes**
  - Added a dedicated v1.5.0 “What’s New” section focused on reliability and adoption improvements
  - Expanded usage guidance for GraphQL, Jira, batch generation, CI repair, MCP setup, and team style workflows
  - Kept v1.4.0 feature highlights as historical context
- **Version Metadata**
  - Bumped extension/package version to `1.5.0`
  - Updated embedded service version strings for MCP host and CI webhook health response

### Fixed
- **CI Pull Repair Dedupe**
  - `GitHubActionsPullIngestor` now marks a workflow run as processed only after a repair payload is successfully extracted and emitted
  - Failed or inconclusive extraction attempts are retried on future poll cycles
- **MCP Repair Accuracy**
  - `repair_test` now matches both `Scenario:` and `Scenario Outline:` blocks
  - `repair_test` now returns a failure instead of a false-positive success when no target scenario is replaced
- **Docs / Packaging Alignment**
  - README command names, setup guidance, and packaged image references now align with the current extension surface
  - In-extension Help & Guide content now matches actual command titles and newly added feature areas

## [1.4.0] - 2026-04-21

### Theme: From Generator to QA Intelligence Platform

### Added
- **Multi-AI Backend**
  - `AIProvider` interface with pluggable provider architecture
  - `AIProviderRegistry` singleton with automatic fallback chain
  - `CopilotProvider` — wraps existing GitHub Copilot integration (zero breaking change)
  - `ClaudeAPIProvider` — direct Anthropic API calls with SecretStorage key management
  - `OllamaProvider` — local inference via Ollama (no API key needed)
  - New setting: `karateDsl.ai.provider` with auto/copilot/claude-api/ollama modes
  - Command: "Karate: Set Claude API Key" for secure key storage

- **AI-native CI Test Repair**
  - `CIFailureIngestor` — localhost webhook server for CI failure payloads (port 47392)
  - `GitHubActionsPullIngestor` — background polling pull model for GitHub Actions failures
  - `GitHubActionsClient` + `CiFailureExtractor` — failed-run filtering, artifact/log extraction, payload mapping
  - `TestRepairService` — AI-powered test repair with stratified prompts
  - Backup-before-repair and auto-apply modes
  - Diff view for manual approval of AI fixes
  - `CIBridgeScripts` — copy-paste integration snippets for GitHub Actions, Jenkins
  - Bundled GitHub Action (`.github/actions/karate-report/action.yml`)
  - Command: `karate-dsl.setGitHubToken` (SecretStorage key: `karateDsl.github.token`)
  - Pull/webhook dual mode settings under `karateDsl.ciRepair.*`

- **Flaky Test Detector**
  - `FlakinessAnalyzer` — parabolic scoring: f(x) = 1 − (2x−1)²
  - Tier labels: `stable`, `watch`, `flaky`, `broken`
  - Per-scenario trend detection (improving/stable/degrading)
  - `FlakinessFixService` — AI-powered stabilisation suggestions
  - Ranked report sorted by flakiness score
  - Tier threshold settings under `karateDsl.flakiness.thresholds.*`

- **Shared Team Style**
  - `SharedStyleService` — loads workspace shared style file from `karateDsl.generation.sharedStylePath`
  - Precedence: shared style → learned local style → generator defaults
  - Applied across generator entrypoints (commands, explorer direct flow, dashboard generation utilities)

- **Extension-Managed MCP Host**
  - `KarateMcpHostService` with HTTP JSON-RPC and SSE compatibility endpoints
  - `KarateMcpToolService` full five-tool suite:
    - `generate_tests`
    - `check_coverage`
    - `repair_test`
    - `list_flaky`
    - `run_feature` (CLI JAR backend)
  - Token auth + connection snippet/rotation command
  - MCP settings under `karateDsl.mcp.*`

- **Smart Test Data Engine**
  - `SmartValueGenerator` — field-name-aware heuristics (email, phone, UUID, dates, etc.)
  - Format-aware generation (uuid, date-time, ipv4, etc.)
  - Respects `minimum`/`maximum` constraints from OpenAPI specs
  - `ScenarioOutlineBuilder` — auto-generates data-driven Scenario Outline tables
  - 3 rows per outline: valid (positive), missing-required (negative/400), boundary (edge)
  - 2 new settings: `karateDsl.generation.smartTestData`, `karateDsl.generation.scenarioOutlineThreshold`

- **GraphQL Support** (Quick Win)
  - `GraphQLParser` — parses SDL files and introspection JSON
  - `GraphQLKarateGenerator` — generates Karate tests with `path('graphql')` pattern
  - Auto-generates positive and negative scenarios per operation
  - File picker for `.graphql`/`.gql` or URL input for live introspection
  - Explorer context menu for GraphQL files
  - New command: "Karate: Generate Tests from GraphQL"

- **Batch Generation** (Quick Win)
  - Recursive folder scan for OpenAPI spec files (.json, .yaml, .yml)
  - Multi-spec validation and generation with progress notification
  - Detailed summary report (success/failure per file)
  - Explorer context menu for folders
  - New command: "Karate: Generate Tests from Directory"

- **Jira Integration** (Quick Win)
  - `JiraClient` — REST API v3 with Cloud and Data Center auth
  - `JiraParser` — ADF (Atlassian Document Format) to text converter
  - Acceptance criteria extraction from description sections and custom fields
  - Optional AI enhancement of generated scenarios
  - 3 new settings: `karateDsl.jira.*`
  - New command: "Karate: Generate Tests from Jira"

### Changed
- **Semantic Coverage Matching** (Quick Win)
  - Upgraded `scenarioMatchesEndpoint()` to 3-tier strategy:
    - Tier 1: operationId match (highest confidence)
    - Tier 2: method + ALL non-parameter path segments
    - Tier 3: AI-assisted binary judgement (cached per session)
  - Eliminates false positives from single-segment matches

- **Input Sanitizer**
  - Added `sanitizeGraphQL()` — strips unsafe directives and prompt injection in SDL
  - Added `sanitizeJiraContent()` — strips @mentions, media refs, ADF markup, colour/panel tags

- **OpenAPI Parser**
  - `getExampleValue()` now delegates to `SmartValueGenerator` for realistic values

### Technical
- 20 new files, 9 modified files
- 17 new VS Code settings under `karateDsl.*`
- 5 new commands registered in extension activation
- All AI features route through `AIProviderRegistry` for provider abstraction

---

## [1.3.5] - 2026-02-14

### Added
- **Agent Skills & Prompt Hardening**
  - 4 bundled skill files (karate-dsl-reference, test-patterns, anti-patterns, reusability)
  - All 5 Copilot prompts rewritten with anti-hallucination guardrails and skill injection
  - Strict scope anchoring: AI only uses data from provided spec/docs

- **Feature Structuring Engine**
  - Domain-based auto-organization of generated tests (via OpenAPI tags or path prefixes)
  - Scenario classification: positive, negative, edge, boundary, security
  - 3 structuring strategies: `domain` (default), `flat`, `method`
  - New settings: `karateDsl.generation.structuringStrategy`, `karateDsl.generation.autoTag`

- **Precision Controls UI**
  - Scenario type checkboxes (Positive, Negative, Edge Case, Security) in OpenAPI & Combined tabs
  - HTTP method filter checkboxes (GET, POST, PUT, DELETE, PATCH)
  - Custom instruction textarea for Copilot-only free-text guidance
  - All controls flow through to both deterministic generator and Copilot prompts

- **Smart Reusability Engine**
  - Deterministic extraction of repeated patterns (auth, setup, headers, data, cleanup)
  - Auto-generates `common/` feature files with `call`/`callonce` injections
  - Hooked into all generation sources: OpenAPI, Combined, Confluence, Postman

### Changed
- Internal code quality improvements, security hardening, and test infrastructure updates.

## [1.3.3] - 2026-02-10

### Added
- **Universal Config Discovery**
  - Workspace-wide search for `karate-config.js` and runner classes using VS Code `findFiles` API
  - Recursive directory scanning as fallback for non-workspace environments
  - Async discovery methods with caching for performance
  - LLM-powered execution parameter suggestions via Copilot

- **Custom Execution Parameters** (3 new settings)
  - `karateDsl.execution.systemProperties` — Pass `-D` system properties (e.g., `karate.env`) to every test run
  - `karateDsl.execution.jvmArgs` — Custom JVM arguments (e.g., `-Xmx1g`)
  - `karateDsl.execution.karateArgs` — Custom Karate CLI arguments (e.g., `--threads 5`)
  - User `systemProperties` always take priority over auto-detected defaults

- **HAR File Import with AI Enhancement**
  - Import `.har` files from browser DevTools or proxy tools
  - AI-enhanced test synthesis from imported requests via Copilot
  - Selective request filtering by domain, method, or status code

- **Debug Logging**
  - Execution entry-point logging shows build tool, settings, and environment values
  - Full command-line logged before execution for troubleshooting

### Fixed
- **Classpath Ordering**: `-cp` argument now correctly precedes `-jar` / main class in CLI executor
- **Environment Override**: User `karate.env` in `systemProperties` now correctly overrides auto-detected environment across CLI, Maven, and Gradle executors
- **Dual Flag Passing**: `karate.env` is passed as both `-D` JVM property and `--env` CLI flag for complete coverage

### Changed
- **README**: Complete professional rewrite with clear feature documentation, settings tables, and organized screenshots
- **Help Tab**: Expanded in-extension help with 11 sections covering test execution, config discovery, custom parameters, HAR import, and Project Health Doctor
- **Version**: Bumped to 1.3.3

---


## [1.3.2] - 2026-02-07
### Added
- **Native Test Executor**
  - **VS Code Testing API**: Full integration with the native Testing sidebar
  - **Granular Execution**: Run specific scenarios independently using the "Run" icon
  - **Auto-Discovery**: Instant detection of all `.feature` files and scenarios
  - **Inline Feedback**: Visual pass/fail indicators in the editor gutter
  - **Smart Linking**: Direct navigation from dashboard failures to code lines

- **Premium Execution Dashboard 2.0**
  - Completely redesigned modern UI
  - **Visual Analytics**: Interactive Donut charts (Status) and Bar charts (Duration)
  - **Sidebar Navigation**: Seamless switching between Dashboard, Features, Failures, and History
  - **Drill-Down Panels**: Slide-out details view for keeping context
  - **Rich Step Details**: Beautifully formatted HTTP requests, responses, and logs
  - **Search & Filtering**: Real-time feature filtering
  - **Dark Mode**: Native VS Code theme support with glassmorphism effects

### Changed
- **UI Polish**: Standardized execution time formatting (e.g., `0.45s`)
- **Branding**: Updated dashboard to use official extension logo

---

## [1.3.0] - 2026-01-21

### Added
- **Agent Skills**: 6 Karate-specific skills for enhanced AI assistance
  - `karate-test-generation` - Core Gherkin syntax and Karate DSL patterns
  - `karate-api-testing` - Advanced HTTP operations, assertions, and authentication
  - `karate-formatting-style` - Formatting and code style conventions
  - `openapi-to-karate` - OpenAPI conversion best practices
  - `postman-to-karate` - Postman collection migration patterns
  - `karate-advanced-patterns` - JavaScript functions, data-driven testing, parallel execution
- **File Content Handling**: Proper file reading and context sharing with Copilot
  - `AgentSkillsService` for skill detection and management
  - `ContextBuilder` utility for file attachments and temp file handling
  - `enhanceTestWithFileContext()` method in CopilotService
  - Smart chunking for large files (>150KB)
- **Generator Fixes**: 7 critical fixes for test executability
  - Fixed URL construction (separate url and path)
  - Fixed path parameters (use def instead of path assignment)
  - Fixed matchers (#notnull instead of #present)
  - Fixed Background setup (added url step)
  - Uppercase HTTP methods
  - Better property coverage
- **Validation Layer**: `KarateValidator` for syntax checking
- **Configuration Settings**:
  - `karateDsl.agentSkills.enabled` - Enable/disable Agent Skills
  - `karateDsl.agentSkills.autoSuggest` - Auto-suggest relevant skills
  - `karateDsl.agentSkills.showInStatusBar` - Show skills in status bar

### Changed
- **Upgraded VS Code Engine**: Updated from 1.104.0 to 1.108.0
- **Updated Copilot Models**: Added latest model support
- **KarateGenerator**: Fixed 7 critical syntax issues for executable tests
  - Proper URL/path separation
  - Correct path parameter handling
  - Valid matchers only
  - Complete Background setup
  - Uppercase HTTP methods
- **File Context**: All commands properly read and send file content to Copilot
  - OpenAPI, Postman, Confluence, Combined, Coverage
  - Smart chunking for large files
  - Proper cleanup for temp files
  - Adjusted error handling mechanisms

### Performance
- **100% Executable Tests**: All generated tests run without modification
- **Smart File Handling**: Multi-part approach for files >150KB
- **Single API Call**: Simplified from chunking to single request for typical files
- **Faster Generation**: Improved generator performance and reliability

### Technical Improvements
- Created comprehensive Agent Skills based on official `docs.karatelabs.io`
- Implemented proper file content reading and sharing
- Added validation layer for syntax checking
- Fixed generator to produce valid Karate DSL
- Enhanced error handling and cleanup mechanisms

### Backward Compatibility
- Fully compatible with VS Code 1.104+
- Agent Skills automatically disabled on VS Code < 1.108
- All existing features work without Agent Skills
- Old methods (sendMultiTurnRequest, enhanceKarateTestComprehensive) still available
- Seamless upgrade path from v1.2.x

### Developer Experience
- Added comprehensive documentation for file-based context integration
- Created integration guides for each command type
- Documented token savings and performance benefits
- Provided testing recommendations and checklists

---

## [1.2.12] - 2026-01 (historical)

### Added
- **Enhanced Coverage Dashboard**: Option to append tests to existing feature files
- **Context-Aware Generation**: Copilot reads existing file's Background and style
- **Dynamic Model Picker**: Command to show all available Copilot models
- **Settings Dropdown**: Choose from 6 predefined models

### Changed
- **Zero Latency**: Cached model object for instant Copilot operations
- **Notification Reliability**: Progress notifications properly auto-dismiss
- **Invalid Spec Handling**: Auto-untrack specs with formatting errors

---

## [1.2.10] - 2026-01 (historical)

### Added
- **Project Health Doctor**: Real-time linter with instant feedback
- **Health Dashboard**: Interactive visualization of project structure
- **Security Scanner**: Detects missing authentication tests and hardcoded secrets
- **Quick Fixes**: Auto-fix formatting issues

---

## [1.2.9] - 2026-01 (historical)

### Added
- **Smart Retries**: Automatically handles "Sorry, I can't assist" responses
- **Context Fidelity**: 100% preservation of large specs/collections
- **Anti-Hallucination**: New guardrails ensure tests match actual API
- **Enhanced Confluence Integration**: Support for both Cloud and Data Center auth
- **Comprehensive Test Generation**: 7-category enhancement for production-ready tests

---

## [1.2.3] - 2026-01 (historical)

### Added
- **Postman Collection Import**: Convert entire collections to Karate DSL
- **Environment Smart**: Automatic variable and environment handling
- **AI-Enhanced Conversion**: Copilot converts Postman scripts to Karate assertions

---

## [1.2.1] - 2026-01 (historical)

### Added
- **Automatic Sync**: Detects changes in OpenAPI specs
- **Smart Updates**: Copilot suggests test updates preserving custom logic
- **Change Analysis**: Review changes before applying AI fixes

---

## [1.0.0] - Initial Release

### Added
- OpenAPI specification parsing and test generation
- Basic Karate DSL test structure generation
- Support for JSON, YAML, and YML formats
- VS Code extension integration

---

[1.5.0]: https://github.com/mov2day/KaratePlugin/compare/v1.4.0...v1.5.0
[1.4.0]: https://github.com/mov2day/KaratePlugin/compare/v1.3.5...v1.4.0
[1.3.5]: https://github.com/mov2day/KaratePlugin/compare/v1.3.3...v1.3.5
[1.3.3]: https://github.com/mov2day/KaratePlugin/compare/v1.3.2...v1.3.3
[1.3.2]: https://github.com/mov2day/KaratePlugin/compare/v1.3.0...v1.3.2
[1.3.0]: https://github.com/mov2day/KaratePlugin/compare/v1.2.12...v1.3.0
[1.2.12]: https://github.com/mov2day/KaratePlugin/compare/v1.2.10...v1.2.12
[1.2.10]: https://github.com/mov2day/KaratePlugin/compare/v1.2.9...v1.2.10
[1.2.9]: https://github.com/mov2day/KaratePlugin/compare/v1.2.3...v1.2.9
[1.2.3]: https://github.com/mov2day/KaratePlugin/compare/v1.2.1...v1.2.3
[1.2.1]: https://github.com/mov2day/KaratePlugin/compare/v1.0.0...v1.2.1
[1.0.0]: https://github.com/mov2day/KaratePlugin/releases/tag/v1.0.0
