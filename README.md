# Karate Runner & Workbench: Free Karate for Cursor and VS Code

Write, run and debug Karate tests in your editor. Trace API changes to the scenarios they affect and test your assertions against modified responses.

[![Version](https://img.shields.io/badge/version-2.6.0-1688c9.svg)](https://marketplace.visualstudio.com/items?itemName=MuthuKumarKoodalingam.karate-test-generator)
[![VS Code](https://img.shields.io/badge/VS%20Code-1.108.0+-2c9b69.svg)](https://code.visualstudio.com/)
[![License](https://img.shields.io/badge/license-MIT-5c6370.svg)](LICENSE)

[Install for VS Code](https://marketplace.visualstudio.com/items?itemName=MuthuKumarKoodalingam.karate-test-generator) · [Install from Open VSX](https://open-vsx.org/extension/MuthuKumarKoodalingam/karate-test-generator) · [Explore the demos](https://mov2day.github.io/KaratePlugin/)

## What’s new in 2.6.0 Classic

Run just the tests affected by a change, compare quality trends and investigate failures in your editor. Use local mocks, synthetic datasets and reviewed refactorings without an AI account.

| Command Palette | First step |
| --- | --- |
| Check Runtime Setup | Review Java, your Karate JAR and detected build files. |
| Run Selective Regression | Choose Git changes, a contract operation or one scenario. Review the module and environment before starting. |
| Quality Center | Filter run evidence by operation, environment and gate outcome. Review a failure or rerun one example. |
| Mock Studio | Open a synthetic OpenAPI document and start a loopback service. |
| Data Studio | Open a JSON schema or a factor model to preview reproducible fixtures. |
| Maintenance Studio | Open a saved feature to review repeated setup, trace dependencies or generate a one-user load script. |

[Classic workflows, input examples and limitations](https://github.com/mov2day/KaratePlugin/blob/main/docs/classic-workflows.md)

## Editor tools introduced in 2.5.0

| In the Karate editor | What you can do |
| --- | --- |
| Formatting | Format a feature, a selection or the file on save. Align tables and control blank lines. |
| Navigation and rename | Jump to definitions with **F12**, find references with **Shift+F12** and use **F2** to rename scenario-local variables or unique scenario tags. |
| Live diagnostics | Spot missing files and contract mismatches as you type. Review suggested Quick Fixes in the editor. |
| OpenAPI assistance | Complete paths and response fields from a local contract, use field suggestions from evaluated recordings and preview response assertions before adding them. |
| Dependency explorer | Follow calls between features, open linked resources and spot circular dependencies. |
| Contract impact | See which scenarios and callers a changed operation affects and whether earlier coverage evidence is still current. |

[Set up the editor and review your first contract change](#navigate-features-and-review-contract-changes)

This release also improves test generation, mutation comparisons, reporting and credential masking.

## Version 2.4.0 highlights

**Would your test pass if the delivery city disappeared?** A status check still passes on HTTP 200. Workbench can remove the field from a captured response and show which assertion, if any, detects the change.

1. Choose **Send** above a method in a trusted, disposable scenario. This sends a real request.
2. Select **Mutation Test**. Workbench replays native Karate checks against up to 100 changes without resending the request. Review caught, surviving and inconclusive changes by assertion line.
3. Expand a survivor to compare values. If the city is required, review the suggested `* match response.delivery.city == '#present'` and choose **Insert & retest**. Presence alone still permits a null value.

| What to test | How |
| --- | --- |
| Response body and HTTP metadata | Remove fields, flip booleans, change numbers, strings and arrays, alter status or headers and simulate a delay. |
| Contract and business rules | Choose **With OpenAPI** for schema violations. Configure business rules for relationships between fields. |
| Multi-request scenarios | Choose **Test dependencies** to change an earlier response while keeping later captures fixed. |
| Workspace and CI | Run **Karate Workbench: Mutation Test Workspace** or the CLI. Export JSON, HTML and JUnit XML. The score-drop gate compares matching workloads and sampled mutation sets. |

Use saved fixtures for offline replay. Live baselines send requests. Review executable expressions first because custom code retains local process permissions.

[Try the saved example](docs/workbench.md#run-the-included-example) · [Replay limits](docs/workbench.md#replay-scope-and-trust) · [CI setup](docs/workbench.md#reports-and-pipelines)

## Roadmap

- **Next** — JSON conversion, advanced refactoring and deeper inline diagnostics for `match` and embedded JavaScript.
- **Later** — breakpoints inside embedded JavaScript and debugging across Karate and Java in both directions.

[Explore the roadmap](https://mov2day.github.io/KaratePlugin/#roadmap) · [Suggest a feature](https://github.com/mov2day/KaratePlugin/issues/new)

## Version 2.3.0 highlights

Open the Command Palette and choose a starting point. All three commands run locally without an AI provider.

| Start with | Command | What you get |
| --- | --- | --- |
| [A request from Chrome or Postman](#start-with-a-copied-curl-request) | **Karate: Import cURL from Clipboard** | An unsaved `@ignore` draft with sample values and an optional status check. |
| [A JSON response](#turn-a-sample-response-into-assertions) | **Karate: Insert Assertions from JSON Clipboard** | Selectable type checks and optional `match each` checks for uniform arrays. |
| [A recorded run and an OpenAPI file](#find-api-calls-and-gaps-in-a-recording) | **Karate: Check OpenAPI Coverage from Recorded Run** | A report of observed operations, unexpected statuses and gaps you can turn into draft scenarios. |

**Before sharing a draft**, review the host, path and field names. The importer keeps them and replaces query values, credentials and JSON values. Recording is optional and requires Karate 2.1+ and Java 21+. Only the coverage command needs a recording.

This release also improves Gradle runs and reports unreadable or incomplete results instead of showing a misleading pass. [Read the changelog](CHANGELOG.md).

## Editor features

The extension is free under the MIT license. No account or license key is required.

- **Syntax highlighting** for Karate steps, `match` operators, fuzzy markers, `#(...)` expressions and embedded JSON, XML and JavaScript.
- **Smart suggestions, built in (no AI, nothing sent anywhere):** ghost text for the next step, learned from how your own project writes requests (the same `path` and method followed by the same `status` and `match`), plus workflow rules (`method put` after a body that was created and then changed, `method post` after form fields), plus completion for your own variables, `response.` fields seen in the file, the `karate.*` API, HTTP methods, status codes, headers, `configure` keys, tags, `path` values used elsewhere in the project, `match` operators, `#` markers and `read('...')` paths.
- **Folding** for Feature, Rule, Background, Scenario, Scenario Outline, Examples and doc-strings.
- **Run and Test Explorer** for features and scenarios, with CodeLens above each one.
- **Run Inspector** (Karate 2.1+, opt-in): record runs locally and open a failure with the exact request, response and variables.
- **Step debugger**: set breakpoints on Karate steps, step over, in and out, pause a running feature, and inspect variables or evaluate expressions. Run **Karate: Debug Feature** or use the `karate-dsl` debug type.
- **[Response mutation testing](docs/workbench.md#response-mutation-testing)** — use **Send**, then **Mutation Test**, **With OpenAPI** or **Test dependencies** to see which changes each assertion catches. Expand a change to compare values and insert a suggested check. Run **Karate Workbench: Mutation Test Workspace** or use the [CLI and CI examples](docs/workbench.md#workspace-and-ci).
- **Karate Workbench**: run a scenario one step at a time and click response fields to write assertions.
- **Test generation** from OpenAPI, Postman, HAR, GraphQL, Confluence and Jira.

Works in VS Code, Cursor, Windsurf and VSCodium.

![Karate syntax highlighting and completion](images/karate-language.png)

![Karate Workbench in VS Code: click Send to run to a step, add a status check and a variable from the response, choose a starts-with assertion from the more... list, then run the next request with the saved variable](images/karate-workbench-demo.gif)

*Click **Send**, click response fields to add `status`, `def` and advanced assertions, then send the next request.*

**Formatting.** In Karate mode (`karate-dsl`), use **Format Document** or **Format Selection**. To enable formatting when saving, add `"[karate-dsl]": { "editor.formatOnSave": true }` to VS Code settings. Indentation follows the editor’s tab and space settings. Set `karateDsl.format.blankLines` to `preserve` to keep blank lines, or `karateDsl.format.alignTables` to `false` to keep cell spacing.

Selections affect complete lines only. Select an entire table to align it. By default the formatter leaves fenced content and inline expressions intact. Enable `karateDsl.format.embedded` to indent strict JSON and normalize simple single-line XML attributes in data blocks. Text nodes and string values keep their whitespace. It skips documents with mixed line endings, unclosed fences or ambiguous continuations. It does not validate Karate syntax.

**Works alongside the official Karate extension.** If it is installed, this extension leaves the language mode to it and keeps providing running, Workbench and generation. The **Karate: Use Karate Language Mode** command switches a file to this extension's mode on request, and `karateDsl.language.autoDetect` turns automatic detection off.

### Navigate features and review contract changes

In Karate mode, use **Go to Definition** (F12), **Find All References** (Shift+F12), hover or the symbol picker. Run **Karate: Explore Test Dependencies** to see callers, resources, cycles, configuration and API operations. F2 supports unambiguous scenario-local variables and unique scenario tags. Review cross-file edits and check external scripts and tag filters manually.

1. Run **Karate: Select OpenAPI Contract for Editor** and choose a local JSON or YAML file. Each workspace folder has its own selection. The first selection establishes a baseline for an untracked contract.
2. Write a literal path and HTTP method. Type `response.` after a request to see fields shared by successful responses. F12 on the method opens the operation. Dynamic paths and ambiguous matches can limit results.
3. Place the cursor on a matching `method`, `status` or `match` step and run **Karate: Preview Response Assertions from OpenAPI**. Review the proposed checks in a separate editor and copy the ones you need.
4. Check a Flight Recorder run against the same contract to add locally derived field names and types. VS Code stores the latest evaluation, fingerprints and timestamps in workspace state. This feature omits response values. Avoid recordings with sensitive field names.
5. Save the edited spec and run **Karate: Review Contract Impact** to see affected scenarios and their callers. Choose **Accept baseline** after review to use this version for future comparisons.

A changed operation makes earlier evidence stale. Older or incomplete evidence is unknown. Current evidence matches the evaluated contract but cannot establish which API version ran or whether assertions were correct.

Set `karateDsl.language.diagnostics` to false to turn off semantic review. Existing lint rules remain configurable separately. Configuration discovery reads simple assignments without executing JavaScript. External schema references are not fetched. The index covers local files in the workspace, excluding build outputs, dependencies and closed feature files over 5 MB.

## Version 2.2.0 highlights

2.2.0 adds **run recording** and the **Run Inspector**: open a failed run and see what was sent, what came back and what your variables were.

- **Opens on the cause.** The innermost failing step, with its error, `file:line`, request, response, variables and call chain, including inside called features and `callSingle`.
- **What changed.** A failure is compared with the last passing run, and you can re-run to that step in Workbench or the debugger (the requests are sent again).
- **Reuse a recording.** Compare two runs, create a Karate mock from one, bring recordings back from GitHub Actions, or let an agent read the failures through the `get_run_evidence` MCP tool.
- **Opt-in and local.** Nothing is recorded until you turn it on. Recordings stay under `target/karate-plugin-runs/`. Secret-looking values are masked by name and pattern, so a secret under an ordinary name can still be recorded.

Recording needs Karate 2.1+ and Java 21+. Run **Karate: Set Up Run Recording** to turn it on for a folder; it offers to switch from the default Karate 1.5.0.RC3 jar. It works with the standalone CLI and Gradle; Maven support has not been verified against a real build, and the GitHub Actions download has not been run against GitHub. See the [recording guide](docs/recorder.md).

## Version 2.1.0 highlights

2.1.0 adds free Karate language support: syntax highlighting, folding and smart suggestions in a `karate-dsl` language mode, applied to Karate `.feature` files when the official extension is not installed (plain Cucumber projects are left alone). It also adds a free **step debugger** (breakpoints before Gherkin steps, step over/in/out, Pause, variables and an evaluate box; JavaScript statements inside a step are not stop points), a one-time offer to set up Karate for running tests and an occasional, optional review request. Nothing is sent anywhere. See the [changelog](CHANGELOG.md).

![Karate debugger paused at a breakpoint with variables](images/karate-debugger.png)

## Version 2.0.6 highlights


2.0.6 adds **Karate Workbench**: write Karate against real responses instead of guessing. Run a scenario one step at a time, see what the API returned beside your code, and turn any field into an assertion with a click. Everything it writes is plain Karate in your own `.feature` file.



### Karate Workbench at a glance

- **Run one step at a time.** Click **Send** above a `method` step, or run **Karate Workbench: Run to Cursor**. A Karate 2 session keeps your variables between steps, like a notebook, and runs your project's real `karate-config.js`, `karate.env`, `callSingle` authentication, Java helpers and Gradle or Maven dependency jars.
- **See the real response.** Status, timing, headers, the body as a tree, and your variables appear beside the editor. A failed step shows Karate's own message, including the `match` diff.
- **Click a field, get an assertion.** Hover any field for **type**, **value**, **def** (save it as a variable such as `userId`), or **schema** on an object or array. New lines go right after the last step that ran, are highlighted briefly, and undo like any edit.
- **Advanced assertions for every data type.** **more...** offers options that fit the value: contains, starts or ends with, regular expression, length, ranges, whole number, close to, optional, array size, every item, contains only, object fields, exact match ignoring changing fields, response time, status class, and response header checks. Fields that change on every response (ids, dates, tokens) only get options that stay true on the next run.
- **Safe by default.** Secret-looking values are masked and never written into your test. Write requests to an environment that looks like production ask first, and nothing runs in an untrusted workspace.
- **Edits are seen immediately.** Workbench runs the text in your editor, saved or not. Editing a step that already ran restarts the session, so you never debug a stale one.

Needs Karate 2.1+ and Java 21+. Workbench works with standalone projects, Gradle and Maven; Maven and Windows wrapper scripts have not been run against a real build yet. Scenario Outlines and browser steps are not supported in Workbench. The [Workbench guide](docs/workbench.md) covers settings, how the project and classpath are found, and the full option list.

## Version 2.0.5 highlights

2.0.5 builds on 2.0.4, which moves OpenAPI, requirements, imports, Scout, and MCP generation onto the same Karate 2.x-focused path. It creates a reviewable project layout, uses contract evidence for runnable scenarios, makes uncertain work explicit `@ignore` drafts, and preserves edited output during regeneration. The detailed behavior, configuration reference, and limitations are in the [generation guide](docs/generation.md).

### Generation quality at a glance

- **OpenAPI and combined OpenAPI + Confluence** create contract-derived features with positive, negative, edge, boundary, and security categories (plus opt-in exploratory scenarios), declared-status assertions, schemas/data where planned, and CRUD chaining when enabled. Combined generation appends traceable requirements drafts where the requirements cannot be mapped honestly to a contract operation.
- **Confluence and Jira** turn acceptance criteria into traceable Karate scenarios when they can be mapped to a contract; otherwise they produce `@ignore` drafts rather than invent an API request.
- **Postman, HAR/session, and GraphQL** preserve the supplied request flow or schema evidence in Karate features. HAR/session output is `<slug>/<slug>.feature` with the `domain` layout; `flat` and `method` layouts emit `<slug>.feature`. GraphQL scenarios use the supplied operations, variables, schema, and data/errors assertions.
- **Directory batch** namespaces each specification’s output to avoid collisions. **Scout** saves its journey suite through the gate and protected writer. **MCP `generate_tests`** uses the same scaffold and writer, returns the generated files, and always emits the safe Background.
- **Spec-diff/sync, coverage-dashboard append, and AI enhance/repair** are protected too: legacy sync gates its compatibility output and writes a review sibling; coverage append rejects new gate errors and uses a sibling when the target is not a consistent generated file; AI keeps deterministic output when refinement is rejected.

Every pipeline-backed mode follows: adapter → normalized model → planner → renderer → scaffolder → optional AI refiner → quality gate → protected writer → optional staged Karate v2 dry run.

### Sample generated project (default `domain` layout)

```text
src/test/java/
  karate-config.js
  karate-config-dev.js
  karate-config-staging.js
  common/
    auth.feature                 # only when the spec declares security schemes
    utils.feature
  data/
    pets.json
  schemas/
    pets.json
src/test/karate/
  pets/
    pets.feature
    pets-security.feature
```

Existing `karate-config*.js` files are adopted, not overwritten. `common/auth.feature` and `common/utils.feature`, plus data and schema files, are user-owned after creation. Credentials are read through `karate.sysenv(...)` or system properties; they are not generated into files.

### Project configuration

Workspace `.karate-generator.json` values override VS Code settings, which override built-in defaults. This is a valid compact configuration using only supported schema fields:

```json
{
  "layout": { "outputRoot": "src/test/karate", "strategy": "domain", "classpathRoot": "src/test/java" },
  "config": { "mode": "standard", "urlVariable": "baseUrl", "envs": ["dev", "staging"] },
  "tags": { "auto": true },
  "scenarios": { "categories": ["positive", "negative", "security"], "exploratory": false, "crud": true },
  "data": { "smart": true, "externalize": true },
  "ai": { "refine": true, "maxRetries": 1, "chunk": "feature" },
  "gate": { "dryRun": "auto", "failOn": "error" }
}
```

Legacy generation settings are still read when the config file does not override them. In particular, `testTemplate: detailed` maps to opt-in exploratory scenarios, while `minimal` maps to positive and negative categories only.

### Quality gate and rule IDs

Before output is written, the gate checks Karate v2 structure, URLs/configuration, secrets, assertions, drafts, duplicate names, unsafe APIs/numbers, classpath references, tag taxonomy, and auth-helper reuse. The same findings appear in the editor as **Karate Gate** diagnostics. `V2-LOCK-001` also offers the `@parallel=false` → `@lock=<name>` quick fix. A Karate v2 dry run is staged when a v2 CLI is found; otherwise it is reported as skipped, not passed.

See [the full rule table and dry-run semantics](docs/generation.md#quality-gate), including `V2-AI-*` refinement checks.

### Regeneration and your edits

Generated features contain a body hash in their header. An unchanged generated file is updated; an edited file is kept and new output is written beside it as `<name>.generated.feature`. If that sibling is also edited, the writer continues the chain (`.generated.generated.feature`). Absolute paths, `..` traversal, and unsafe symlink writes are rejected. A failed dry run never replaces the existing feature; it produces a draft sibling for review.

If you maintain `common/auth.feature`, declare the supported OpenAPI security-scheme names in `# Configures: schemeName, otherScheme`. The generator uses that contract to draft secured operations it cannot verify.

### Upgrading to 2.0.4

- Use Karate 2.x with Java 21 or later. Set `karateDsl.execution.jarPath` or `karateDsl.execution.karateVersion`; the bundled 1.5.0.RC3 jar cannot run generated v2 suites.
- Add `.karate-generator.json` for project-level layout, configuration, scenario, AI, and gate choices.
- Expect edited generated features to receive `.generated.feature` review siblings.
- Replace `@parallel=false` with `@lock=<name>` (the migration/quick fix can help).
- Treat the current real-v2-run limitations in [the generation guide](docs/generation.md#known-limitations-and-manual-acceptance) as open verification work.

## Version 2.0.3 highlights

- **Karate Scout** — sign in normally in Chrome or Edge, teach a journey, explore confirmed variations, and generate linked API tests. An optional browser companion connects existing signed-in tabs. Browser verification and independent Karate verification are separate. [Scout setup and sample checkout](docs/scout.md).
- **One management workspace** — Overview, Test Library, Runs, Quality, Create & Import, and Operations share one consistent interface.
- **Compact and expanded views** — stay productive in the sidebar or move into a full editor tab for data-dense workflows. **Open** always creates or focuses the full workspace, while area changes in the sidebar keep both views synchronized.
- **Reliable project-aware execution** — automatically discovers simple projects, Maven modules, Gradle modules, and configured custom runners.
- **Exact scenario runs** — CodeLens and editor actions target the selected scenario by source line and exact name.
- **Actionable quality queue** — organize coverage gaps, specification changes, health issues, flaky tests, and failures from New through Verified.
- **Searchable test library** — browse scenarios with tags, ownership, lifecycle status, stability, and Zephyr traceability.
- **Flexible coverage analysis** — analyze an OpenAPI specification on its own, or add feature files for exact scenario-to-endpoint mapping.
- **Safer shared state** — workspace metadata uses Git-friendly UUID entity files with multi-root isolation and retained run history.
- **Local, theme-aware UI** — bundled assets, strict content security, keyboard navigation, and native VS Code light/dark theme support.
- **Unified AI routing** — every AI-assisted workflow uses one selected provider, focused Karate instructions, and the same validation guardrails.
- **Quota-conscious Copilot** — live model discovery replaces stale model lists; efficient routing is the default and highest-quality models require explicit selection.
- **One AI choice per workflow** — the Create & Import checkbox is carried through the complete run, so Postman and HAR imports no longer ask the same AI question again after file selection.
- **Visible progress for every long-running action** — generation, imports, execution, analysis, repair, Bug Hunter, and exports acknowledge the click immediately, show ongoing activity, and prevent accidental duplicate starts.

All existing command IDs remain available. Several generation settings are deprecated in favor of `.karate-generator.json`; they still work.

## What you can do

| Workflow | Capabilities |
|---|---|
| Write step by step | **Karate Workbench**: run steps in a persistent session, see the real response, and click a field to insert `match`, `def`, schema, or advanced assertions |
| Teach with Scout | Chrome/Edge journeys, existing signed-in tabs, live action/API maps, confirmed variations, and linked Karate suites |
| Create and import | OpenAPI, OpenAPI + Confluence, Confluence, Postman, HAR, GraphQL, Jira, and recorded sessions |
| Execute | Feature, exact scenario, folder, tags, saved profiles, environments, and parallel workers |
| Manage | Indexed scenario library, run history, failure drill-down, rerun, repair review, ownership, and Zephyr links |
| Improve quality | OpenAPI coverage, missing-test generation, project health, flakiness, specification change impact, and Bug Hunter |
| Automate | GitHub Actions repair intake, Zephyr Scale result publishing, MCP tools, and shared generation styles |

## Meet Karate Scout

**Sign in normally, show Scout how your app works, and watch it build and test the journey.**

Choose **Karate Scout: Teach a Browser Journey** in the Command Palette, or open **Scout** in Test Management. Select Chrome or Edge, sign in, then start teaching after you reach your application. The optional companion connects an existing signed-in tab where browser policy permits it.

1. Demonstrate one REST/JSON journey and watch its actions and API calls appear together.
2. Confirm expected behavior and dynamic data links. Provide a reset procedure or fresh data before state-changing exploration.
3. Review the proposed variations, execute the ones you confirm, and inspect evidence when an assertion fails.
4. Save the linked Karate suite, configure the application's supported API authentication fixture, and verify it independently.

**Verified in browser** and **Verified in Karate** are separate outcomes. Browser sign-in is not copied into generated files. HAR imports are inferred API sequences, and company-managed SSO/passkey compatibility still requires a pilot.

Select **Try the sample shop** to find a seeded duplicate-checkout defect. [Setup and companion installation](docs/scout.md) · [Validation results and release boundaries](docs/scout-validation.md) · [Product site](https://mov2day.github.io/KaratePlugin/).

## Quick start

### Install

Install **Karate Test Management** from the [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=MuthuKumarKoodalingam.karate-test-generator), then open a folder containing Karate `.feature` files or an API specification.

### Start with a copied cURL request

Copy a single Bash-style request, for example

```bash
curl 'https://example.org/orders?limit=5' -H 'Accept: application/json'
```

Run **Karate: Import cURL from Clipboard** in the Command Palette. Enter the expected HTTP status or leave it blank.
The command opens an unsaved `@ignore` draft locally. It never runs cURL or sends the request.
Review the URL, replace the sample values, add assertions, remove `@ignore` and save as a `.feature` file before running.
For this example, change `limit` to `5`. Use project configuration for credentials.

The importer accepts a single HTTP(S) URL (including `--url`), methods such as `-XPOST` or `-sXPOST`, headers and inline cookies.
Use `-d`, `--data`, `--data-raw`, `--data-binary` or `--json` with an inline JSON object or array.
The importer handles Postman's multiline JSON and Chrome's Bash `$'…'` quoting in bodies, headers and cookies,
with escapes such as `\u0021` and `\u000a`. It ignores options such as `--location`, `--fail`, `-k`, `-v` and combinations like
`-sL` and `-fsSL`. Review redirect, TLS and expected status settings separately.

The draft keeps **host, path and field names**, which may contain sensitive data. It masks all query values
(even numbers), cookies and credentials, including `-u user:password`. JSON values become samples
(`REPLACE_ME`, `0`, `false`, `null`). It skips browser transport headers, Origin, Referer, Accept-Language,
Priority, and wildcard or multi-type Accept headers such as the axios default. For Accept and Content-Type it keeps single
JSON media types (including `application/vnd.github+json`), `application/xml` and `text/plain`, stripping optional
UTF-8 charset parameters. Other header values are masked. `--json` adds `application/json` only for headers
you did not specify.
Files, multipart bodies, placeholder paths such as `/users/{id}`, repeated query keys and unsupported options are rejected. This is a starting point for a test.

### Turn a sample response into assertions

Copy a JSON object or array and put the cursor on the status or method line in your feature.
Run **Karate: Insert Assertions from JSON Clipboard**. Select the checks to insert below the line.
For example, `{"user":{"id":42},"active":true}` offers

```gherkin
And match response.user.id == '#number'
And match response.active == '#boolean'
```

The command uses field names and types locally. It leaves out values and offers an optional
`match each` for short, uniform arrays of flat objects. Review that check if empty arrays are allowed.
Samples are limited to 256 KiB, simple field names, 20 levels and up to 500 fields.

### Find API calls and gaps in a recording

1. Enable run recording and execute the suite with Karate 2.1+.
2. Run **Karate: Check OpenAPI Coverage from Recorded Run**. Select a recording and an OpenAPI 3.0 or 3.1 JSON or YAML file.
3. Enter the service base used by the run, including any prefix before the contract paths.
   For a call to `https://api.example.org/v1/users/7` and path `/users/{id}`, enter `https://api.example.org/v1`.
4. Review the Markdown report. Undocumented statuses appear even for passing scenarios.
   Exact codes, ranges such as `4XX` and `default` are recognized. The table shows observed calls, scenario results and source locations.
5. Choose **Draft missing scenarios** and select operations. Review the ignored skeletons, supply test data,
   authentication, a test base URL and assertions. Only a single explicit success code is suggested automatically.

The report compares one recording with the selected file. The SHA-256 identifies the file selected now.
It cannot establish which contract was used at execution time or which fields were asserted.
Unseen calls may reflect a filtered run. Incomplete or entirely unmatched evidence suppresses draft suggestions.
A call that matches colliding path templates marks only those operations as unknown, and they are not drafted.
Use inline path items with literal segments or whole `{parameters}`. The command does not resolve path references,
infer service URLs from servers, or draft TRACE requests. Review template paths and source file names before sharing.

### Open the workspace

1. Select the Karate application icon in the Activity Bar.
2. Use the compact sidebar for search, status, generation, and run actions.
3. Select **Open** to launch the expanded Test Management workspace. If it is already open, the same action brings it back into focus from any editor tab.

When you change areas in the compact sidebar, **Open** receives a brief, subtle highlight as a reminder that the current area is also available in the full workspace.

### Create tests

Open **Create & Import** and choose a source. The guided flow keeps source selection, scenario intent, templates, and optional AI enhancement together.

You can also right-click a supported file and choose the relevant Karate command:

- OpenAPI: `.json`, `.yaml`, `.yml`
- Postman: collection JSON
- HAR: `.har`
- GraphQL: `.graphql`, `.gql`, or introspection JSON

### Run tests

- Select **Run Feature** above a `Feature:` declaration.
- Select **Run Scenario** above a `Scenario:` or `Scenario Outline:` declaration.
- Run a folder or tag selection from the command palette or the Runs area.
- Save repeatable run profiles with an environment and worker count.
- Select **Send** above a `method` step to run the scenario up to that step in [Karate Workbench](docs/workbench.md) and inspect the response before writing assertions.

The executor inspects the target feature and surrounding project before choosing a strategy:

1. A configured runner class and method, when provided.
2. The nearest Maven or Gradle module and discovered runner.
3. The standalone Karate CLI for simple projects.

### Analyze coverage

Open **Quality** and select **Analyze coverage**.

- Choose an OpenAPI specification to measure contract coverage.
- Feature files are optional. Add them when you want exact scenario mapping and evidence.
- Review covered and uncovered endpoints, then generate missing tests from the gaps.

## Test management workspace

### Overview

See the latest pass rate, failed runs, discovered features, open findings, and a prioritized work queue.

### Test Library

Search the indexed scenario inventory and manage tags, ownership, lifecycle status, flakiness, source location, and Zephyr keys.

### Runs

Create run profiles, select environments, follow active execution, inspect history and trends, compare runs, open failed scenarios, and review AI-assisted repairs before applying them.

### Quality

Keep coverage, project health, flakiness, and specification changes in a managed workflow:

`New → Investigating → Fixed → Verified`

Invalid transitions are blocked so findings cannot skip required review stages.

### Create & Import

Generate deterministic Karate 2.x tests and optionally refine them through a configured AI provider. Output follows one project layout and is checked by a quality gate before it is written; configure it in `.karate-generator.json` (see [docs/generation.md](docs/generation.md)).

When generation or import starts, the selected action changes to a busy state and the workspace displays a compact progress strip. Workflows with measurable stages also report their current percentage.

### Operations

Access Bug Hunter, CI repair, Zephyr publishing, credentials, settings, learned styles, generation history, and the user-invoked bug reporter.

## Execution configuration

Automatic discovery works for most projects. Use these settings only when your repository needs explicit control.

| Setting | Purpose |
|---|---|
| `karateDsl.execution.buildTool` | Select `auto`, `maven`, `gradle`, or `cli` |
| `karateDsl.execution.runnerClass` | Fully qualified Maven/Gradle runner class |
| `karateDsl.execution.runnerMethod` | Optional JUnit runner method |
| `karateDsl.execution.mavenGoal` | Maven goal used for execution |
| `karateDsl.execution.gradleTask` | Gradle task used for execution |
| `karateDsl.execution.configPath` | Custom `karate-config.js` file or containing directory |
| `karateDsl.execution.parallelism` | Parallel worker count |
| `karateDsl.execution.systemProperties` | JVM `-D` properties such as `karate.env` |
| `karateDsl.execution.jvmArgs` | Additional JVM arguments |
| `karateDsl.execution.karateArgs` | Additional Karate CLI arguments |
| `karateDsl.execution.jarPath` | Exact local standalone Karate JAR |
| `karateDsl.execution.karateVersion` | Download and cache a selected standalone Karate version |
| `karateDsl.execution.historyLimit` | Number of v2 run-history entries retained per workspace folder |

Gradle runs need no `build.gradle` changes for results to be read; see [Gradle results](docs/recorder.md#gradle-results).

Karate 2.x standalone execution requires Java 21 or later. Leaving `jarPath` and `karateVersion` blank uses Karate `1.5.0.RC3` for compatibility; the extension no longer ships a jar and, with your consent, downloads it from GitHub Releases on first run (SHA-256 verified, cached in VS Code's global storage). The generation quality gate's dry-run uses only a Karate v2 CLI (`karate` on `PATH`, or a v2 jar set in `jarPath`) and is skipped when none is found; the downloaded v1 jar is never used for it.

## AI providers

AI enhancement is optional. The extension supports:

- GitHub Copilot as the default provider, with live model discovery and efficient, balanced, or explicit highest-quality routing
- Other language-model providers registered with VS Code
- Claude API credentials stored in VS Code SecretStorage
- Installed local Ollama models discovered from the running Ollama service

Run **Karate: Configure AI Routing** to choose one provider for generation, imports, coverage guidance, repair, flakiness analysis, and suggestions. Copilot's default **Efficient** mode routes lightweight analysis to fast families such as Haiku or Luna while reserving balanced families such as Sonnet or Terra for production Karate generation. Select an exact live model or **Highest quality** only when the additional quota use is intentional.

Provider selection is strict. If a selected model becomes unavailable, routing refreshes the live model list and retries with another eligible model from that same provider. It never moves a Copilot request to Claude or Ollama, or changes any other selected provider implicitly. The legacy provider value `auto` is retained as a Copilot alias for existing settings.

| Copilot policy | Selection behavior | Recommended use |
|---|---|---|
| Efficient (default) | Uses fast/low-cost families for lightweight work and balanced/medium-cost families for generation and repair | Routine generation, conversion, coverage, and suggestions |
| Balanced | Uses balanced-capability families for every AI task | Consistent production generation without automatic premium escalation |
| Highest quality | Uses deep-reasoning families such as Opus or Sol | Explicit, occasional use when quality matters more than quota |
| Exact model | Prefers the selected live model, then falls back within the active cost policy if it is unavailable or cannot fit | Reproducible team or troubleshooting workflows |

The available Copilot model list comes from the current VS Code Language Model API at selection and request time. Automatic routing recognizes stable family names rather than hardcoding complete versioned IDs, so new Sonnet, Opus, Luna, Terra, and Sol releases inherit the appropriate tier. Unknown future families remain available for exact manual selection but are not assigned an automatic cost tier. If an explicitly selected model is no longer available or cannot fit the request, selection is recalculated under the active policy. Efficient and Balanced routing never escalate automatically to a deep/high-cost family.

Within **Create & Import**, **Enhance this run with AI** is the source of truth for that run. Its value is forwarded to supported OpenAPI, Confluence, combined, Postman, and HAR flows. Command Palette and Explorer launches still ask when no inline choice was available, preserving the existing standalone workflow.

AI prompts are composed for the active Karate task. Contract generation, Postman conversion, coverage analysis, scenario repair, flakiness investigation, and reusability review each receive focused instructions instead of one oversized generic knowledge block.

Deterministic generation, execution, coverage, and management workflows remain available without an AI provider.

## Safety and privacy

- Credentials are stored through VS Code SecretStorage.
- Sensitive values are redacted from extension logs and AI activity records.
- Bug Hunter permits localhost by default; other hosts require an explicit allowlist.
- Destructive Bug Hunter methods remain disabled unless you explicitly enable them.
- AI-suggested repairs require review unless you deliberately enable auto-apply.
- **Karate: Report a Bug** is user-invoked. Its public GitHub issue excludes raw diagnostic logs.

## Support

- Run **Karate: Report a Bug** from the command palette.
- Open an issue in the [GitHub repository](https://github.com/mov2day/KaratePlugin/issues).
- Include the extension version, execution strategy, and a minimal reproducible project structure when reporting run issues.

## License

[MIT](LICENSE)
