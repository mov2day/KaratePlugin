# Karate Workbench

![Karate Workbench: run to a step, click response fields to add assertions, send the next request](karate-workbench-demo.gif)

Run a Karate scenario one step at a time from the editor, see the real response beside your code, and click a field to write the assertion. Everything Workbench writes is ordinary Karate in your own `.feature` file.

Workbench needs **Karate 2.1 or newer** and **Java 21 or newer**. It runs your project's real `karate-config.js`, so `baseUrl`, headers, `callSingle` authentication, Java helpers and environments behave exactly as they do in a normal run.

## Try it

1. Open a `.feature` file with a `Scenario`.
2. Click **Send** above a `method` step, or put the cursor on any step and run **Karate Workbench: Run to Cursor** from the Command Palette or the editor context menu.
3. The first run prepares the project: it downloads the Karate jar once (after your confirmation), resolves the test classpath with Gradle or Maven when the project uses them, and starts a Karate session. Later runs reuse the session.
4. The Workbench view opens beside the editor with the status, timing, headers, body and your variables.
5. Hover a field in the response and choose:
   - **type** to add `match response.id == '#number'`
   - **value** to add an exact match
   - **def** to save the field as a variable (for example `userId`) that later steps can use
   - **schema** (on an object or array) to add a schema match, and **status** or **schema match** in the response header for the status code or the whole body
   - **more...** for advanced options that fit the field's type (see below)

New lines go right after the last step that has run, so the file order always matches the order things ran and the next **Run to Cursor** reuses the session instead of sending the request again. Steps further down that you have not run yet (such as an existing `Then status 201`) stay below. A line that already exists for that response is not added twice. New lines are highlighted briefly and are undoable with the editor's normal undo. Each new line also runs in the session immediately, so a `def` is available to the next step.

## Advanced assertions

**more...** on any field, object, array, or the response bar opens a list of options for that value's data type. Options that need a value (a substring, a range, a size) ask for it, prefilled with a value that passes against the response you are looking at. Everything is plain Karate.

| Data type | Options |
|---|---|
| Any value | is present, is not null, optional with this type (`'##string'`), is not equal to... |
| Text | is not empty, contains, starts with, ends with, matches a regular expression, has length, has length between, equals ignoring case, is one of |
| Number | is positive, is zero or more, is a whole number, greater than, at least, less than, at most, between, close to (with a tolerance) |
| Boolean | the any-value options, plus **value** for `true` or `false` |
| Null | is present, is null |
| Array | is not empty, has exactly, at least or at most N items, every item is a type, contains an item, contains only these items in any order, contains at least one of, does not contain |
| Object | is not empty, has these fields (any values), has exactly these fields, equals this while ignoring changing fields |
| Array item | also "the array contains this value" |
| Whole response | responds within N ms, status is in a class (for example 2xx), plus the body options above |
| Response headers | equals, contains (the media type, so `application/json; charset=utf-8` becomes `application/json`), present |

Some choices keep the result from breaking on the next run:
- Fields that change on every response (ids, dates, timestamps, tokens) only get options that stay true, such as a type, a pattern, "greater than 0" or "not empty". "Equals this, ignoring changing fields" replaces them with `'#ignore'`.
- Secret-looking fields only get options that do not copy the value (present, not null, optional, not empty). Masked header values cannot be asserted on.
- A line that already exists for the same response is not added twice, and invalid input (for example a non-number for a limit) shows a message and changes nothing.

## How running works

| Command | What it runs |
|---|---|
| **Run to Cursor** (Send) | The Background and every step up to the cursor. Steps that already ran in the session are skipped when they are unchanged; if you edited a step that already ran, the session restarts and runs them again. |
| **Run This Step Only** | Just the step under the cursor, using the variables already in the session. In a new session nothing has run yet, so it runs the Background and the steps before it first (a lone step would fail with no `url`). After a single step the next Run to Cursor starts a fresh session. |
| **Restart Session** | Stops the session, re-reads the project classpath and starts clean. |
| **Stop Session** | Stops the Java process. Sessions also stop when the file is closed and after 30 idle minutes. |
| **Select Environment** | Sets `karate.env` for the session. The names come from `karate-config-<env>.js` files and the environments compared in `karate-config.js`. |

Workbench runs the text in your editor, saved or not, so what you see is what runs. Cancel stops the session (a request in flight cannot be interrupted safely), so run to here again afterwards.

## Safety

- Nothing runs in an untrusted workspace.
- Before the first `POST`, `PUT`, `PATCH` or `DELETE` in an environment whose name or base URL host matches `karateDsl.workbench.productionPattern` (default `prod`), Workbench asks for confirmation.
- Secret-looking values (authorization and cookie headers, keys named like `token`, `password` or `secret`, bearer tokens, JWTs) are masked in the view. Masked values can not be written into your test as an exact value or saved as a variable.
- Response bodies and variable values are not written to the log, to disk or to telemetry. The Workbench output channel contains only Karate's own warnings.

## Settings

| Setting | Default | Purpose |
|---|---|---|
| `karateDsl.workbench.codeLens` | `true` | Show **Send** above method steps. |
| `karateDsl.workbench.karateVersion` | `2.1.4` | Karate 2 version Workbench uses when your execution settings do not select a Karate 2 jar. Your `karateDsl.execution.jarPath` or a 2.x `karateDsl.execution.karateVersion` is used when set. |
| `karateDsl.workbench.javaPath` | `java` | Java 21+ executable that runs Karate. |
| `karateDsl.workbench.requestTimeoutSeconds` | `120` | How long a step may take before the session is stopped. |
| `karateDsl.workbench.productionPattern` | `prod` | Regular expression for the production check. Blank disables it. |
| `karateDsl.workbench.buildArgs` | `[]` | Extra Gradle or Maven arguments, for example `--offline`. |

## How the project is found

- The project is the nearest `pom.xml` or Gradle build above the feature, inside the workspace folder. Without one, Workbench uses the standard folders (`src/test/java`, `src/test/resources`, `target/test-classes`, `build/classes/java/test` and similar) plus `karateDsl.execution.additionalClasspath`.
- **Gradle:** an init script (never added to your build) compiles the tests and prints `sourceSets.test.runtimeClasspath`. **Maven:** `test-compile` plus `dependency:build-classpath`. The wrapper (`gradlew` or `mvnw`) is used when present.
- `src/test/java` and `src/test/resources` are put first on the classpath, so edits to features, config and data are seen without rebuilding.
- `karate-config.js` is the nearest one above the feature, then the conventional folders, or the directory in `karateDsl.execution.configPath`.
- If the project already depends on a Karate jar, that jar is used; otherwise the downloaded one is added.

## Limits

- Scenario Outlines are not supported; copy the steps into a Scenario.
- Browser (UI) steps, mocks and performance runs are not part of Workbench.
- Karate 1.x is not supported.
- The session API Workbench uses is public in Karate 2.1.4 but is not documented as a stable interface. A Karate version without it is reported as unsupported.
- If your build compiles Java helpers for a newer Java than the one running Karate, Workbench explains the mismatch and points to `karateDsl.workbench.javaPath`.
- Maven support follows the same approach as Gradle but has not been run against a real Maven build yet.
- Windows wrapper scripts are launched through the shell and have not been tested.

## For maintainers

- `workbench-host/KarateWorkbenchHost.java` is compiled to plain `.class` files in `resources/workbench/host/` by `npm run build:host` (needs a JDK 21+). It reaches Karate through reflection, so no Karate jar is needed to build it. The package audit forbids `.jar` files, which is why classes ship loose.
- Protocol: one JSON object per line on stdin and stdout (`start`, `step`, `vars`, `replay`, `config`, `stop`). stdout is reserved for the protocol; Karate's logging is redirected to stderr.
- The extension activates when the workspace contains a `.feature` file (`workspaceContains:**/*.feature`), so the **Send** lenses appear without opening the sidebar first.
- End-to-end test in a real VS Code extension host (uses the installed VS Code, downloads nothing): `KARATE_TEST_JAR=/path/to/karate-2.1.4.jar npm run test:workbench:vscode`. It checks CodeLens, run to cursor, click-to-assert edits, session reuse, restart after an edit, and the lifecycle commands. The extension's exports carry a test-only handle; they are not a supported API.
- Tests: `KARATE_TEST_JAR=/path/to/karate-2.1.4.jar npm run test:workbench`. Without the jar the integration suites are skipped and the unit tests still run. CI downloads the pinned jar and verifies its SHA-256.

## Response mutation testing

Click **Send** above a method in a scenario. After the real response arrives, choose one of the three actions in the response toolbar. Edit assertions and repeat the analysis on the same capture. If you edit earlier request steps, run to the method again.

| Action | What it checks |
| --- | --- |
| **Mutation Test** | Changes the latest captured response and checks the following assertions through the next method boundary. |
| **With OpenAPI** | Opens a local JSON or YAML specification. Select the matching operation to add mutations based on its response schema. |
| **Test dependencies** | Run to a later method first. Select an earlier response to change and replay checks through the latest capture. |

### Interpret a result

~~~gherkin
When method get
Then status 200
And match response contains { id: '#number', total: '#number? _ >= 0' }
And assert response.total == response.subtotal + response.tax
And match each response.items == { id: '#number', name: '#string' }
And match header Content-Type contains 'application/json'
And assert responseTime < 2000
~~~

Changing a positive total to another positive number can pass the numeric predicate and fail the sum check. Expand **Assertion coverage** to see how many changes each assertion caught and how often it errored. A check with zero catches may still protect behaviour outside the sample.

The original response must pass the replayed checks. **Killed** means at least one assertion failed. **Survived** means every replayed check passed. A runtime error without an assertion failure is **inconclusive**. The report lists skipped lines and shows killed divided by killed plus survived separately for each category.

- **Exploratory** changes include HTTP status, synthetic delays, missing or changed headers including Content-Type, removed or added fields, nulls, type changes, numbers, booleans, string length, invalid dates and UUIDs. Arrays can be emptied, reordered, duplicated or shortened. Valid changes can survive.
- **Contract** changes target declared requirements such as required properties, types, nullability, closed objects, enum membership, numeric limits, string lengths, formats and collection limits. Workbench selects the status, status range or default response. Ajv validates the original JSON body and every changed body against the selected schema. An invalid original stops scoring. Local references, allOf, oneOf, anyOf, patterns and standard formats are supported. Candidate generation samples constraints. Custom vocabularies, external references and every OpenAPI dialect feature are outside this scope.
- **Business** changes alter one scalar in a check referencing multiple response paths, such as a total and its components. Express the rule in the feature. Workbench infers candidate paths from simple dot and indexed references.
- **Dependency** changes target a field saved with a direct binding such as `* def savedId = response.id` and used in a later check such as `* match response.parentId == savedId`. Workbench replays derived variables against fixed downstream captures. It does not predict what a server would return for a changed request.

### Replay scope and trust

Workbench starts a separate Java process and a fresh Karate runtime per sample. Replay does not execute method steps, resend the original request, rerun project configuration or edit files. It supplies JSON-compatible variables, status, headers, response body and time. Supported steps include `status`, `match` (including contains, each, schemas, docstrings and predicates), `assert`, simple derived definitions and inline JavaScript validators. External calls, setup and other steps can be skipped. Java objects, configuration closures and side effects may not replay faithfully.

**Only approve trusted, side-effect-free expressions.** The replay HTTP client is disabled, but custom JavaScript and Java interop still have local process permissions. The dialog identifies expression lines before repeated execution. A run can evaluate each expression up to 101 times.

Workbench keeps up to ten method captures in memory per active session. Replay limits are 100 checks, 150 steps, 100 mutations in traversal order, 100,000 serialized characters in the selected JSON object or array and 1,000,000 characters of combined context. Saved reports contain paths, operator names and line numbers. Interactive previews also show masked field values. Secret-looking keys and values are excluded from direct mutation. **Stop** ends the session.

### Review and improve a surviving change

Expand a row to compare the original and changed field. Review the recommendation against the intended behaviour. **Insert & retest** inserts a supported check into the active feature, then recomputes the report using the same response and selected contract. Review prompts still apply to executable expressions. Use editor Undo to revert. Cross-request results and changes requiring a domain decision show guidance only. The preview masks recognised secrets, but can still contain personal or confidential data.

## Workspace and CI

Use **Karate Workbench: Mutation Test Workspace** in a trusted folder. Choose **Saved responses** or **Live baseline**. Both use the saved feature files. Save your changes first. **Live baseline sends real requests**, including writes. Use only a disposable test environment. Use saved, sanitized fixtures on pull requests. The extension may run a project build to resolve the classpath even in saved mode.

### Run the included example

From a checkout with Node 22, JDK 21 and Karate 2.1.4 available locally, run the following commands.

~~~sh
npm ci
npm run build:mutations
node out/mutations.cjs --root scripts/fixtures/mutations --jar /path/to/karate-2.1.4.jar
~~~

[The fixture](../scripts/fixtures/mutations) includes a feature, a synthetic saved response, an OpenAPI file and configuration. It runs without contacting the example server. A packaged extension includes the same CLI under `out/mutations.cjs`. Keep its `resources/workbench/host` directory alongside `out` at the extension root.

For your own suite, put `karate-mutation.json` in the folder passed to `--root`. Paths are relative to that folder. Each include entry is a feature file or a directory searched recursively. Omit include in saved mode to discover the whole folder. Use a separate root per project when classpaths differ.

~~~json
{
  "include": ["features/orders"],
  "spec": "openapi.yaml",
  "operations": { "features/orders/read.feature:8": "GET /orders/{id} · 200" },
  "dependencies": false,
  "rules": [
    { "path": "response.state", "set": "CANCELLED" },
    { "path": "response.total", "from": "response.subtotal", "multiply": 1.19, "add": 1,
      "when": { "path": "response.currency", "equals": "EUR" } }
  ],
  "gates": {
    "minimum": 40,
    "categories": { "Contract": 80 },
    "maxDrop": 5,
    "maxInconclusive": 0,
    "failOnPartial": false
  }
}
~~~

- **Rules** apply to matching scalar paths in the workspace and in interactive runs. They use literal values or a source path, optional multiplication then addition, and an optional equality condition. No rule scripts are evaluated. Missing targets and unchanged replacements produce no mutation.
- **Schema selection** uses the method and response status. Where more than one operation matches, supply the exact operation name keyed by feature path and one-based method line. Omit the spec for suites without a contract. The spec validates the response body. A change that violates the schema counts toward Contract.
- **Saved mode** expects a JSON file beside each feature, named for example `read.feature.captures.json`. Key each response by its one-based method line. Include `status`, `headers`, `timeMs`, `body` and optional JSON-compatible `variables`. Update the keys after moving steps. Keep sensitive captures out of source control. The synthetic example is intentionally tracked.
- **Trust** is required for executable expressions. Supply `--trust` only after reviewing the suite. For live runs add `--live --trust` and specify include paths. The CLI accepts `--env`, `--config-dir`, and `--classpath` with platform-separated paths. Live runs execute the background and scenario once, then replay each method capture separately. Set dependencies to true for downstream checks on fixed captures.
- **Scope** is plain scenarios with HTTP method steps. Outlines, missing evidence, unsupported baselines and failed replays are reported as execution errors. A failure can stop the affected scenario. Other scenarios continue. The CLI uses the standalone Workbench host and does not reproduce an entire Maven or Gradle test lifecycle.
- **Gates** compare the unrounded percentage across conclusive changes and optional category thresholds. A required category without evidence fails. The maximum drop is measured in percentage points against the latest passing run with the same scope in retained history.
- **History matching** uses a SHA-256 scope ID covering the effective files, scenarios, method positions and request setup, live or saved mode, live environment, selected contracts, dependency mode, rule settings and sampling limit. Each target also includes the sampled mutation paths, operations and categories, including duplicates. Changing an empty array to two items can generate new mutations and start a separate baseline. Reordering the same mutations or changing values, thresholds or assertions while keeping the same mutation set preserves the comparison. Raw capture values and replay outcomes are excluded. If there is no match, including after upgrading from older history without mutation identities, the report shows **No comparable baseline**. Only the drop check is skipped. Other gates still apply and a passing run establishes the baseline.
- **Partial analysis** includes capped samples and unsupported or unaccounted steps. Request construction such as URL, path, headers and request bodies appears separately under request setup. Those lines do not trigger failOnPartial. A response without any replayable checks still produces an execution error.

### Reports and pipelines

The CLI returns **0** for a pass, **1** for a rejected quality gate and **2** for execution errors or no conclusive evidence. The `.karate-mutations` directory contains `index.html`, `mutations.json`, `mutations.xml` and up to 50 successful summaries in `history.json`. Preserve history across builds for regression comparisons. Reports omit raw response values but include field paths, filenames and operation names.

[GitHub Actions example](ci/mutations.yml) and [Jenkins pipeline](ci/Jenkinsfile) run the saved fixture from this repository. Copy the Actions template to your workflows directory or point Jenkins at the example pipeline, then change SUITE. Jenkins requires Node, JDK 21 and a local KARATE_TEST_JAR. The repository verification command also runs CLI tests with the pinned Karate jar in CI.
