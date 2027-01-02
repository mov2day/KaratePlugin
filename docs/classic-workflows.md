# Classic workflows in development

Use the Command Palette in a trusted, local project. No command here needs an AI account.

| Command under Karate Workbench | Input and behavior |
| --- | --- |
| Check Runtime Setup | Check Java on PATH, the selected JAR and build files at the root. Reopen after changing settings. |
| Run Selective Regression | Compare the worktree, index or a merge base. Review whole features, choose an environment and approve the run. A dynamic link expands the scope. Choose All features if Git history is missing. |
| Quality Center | Select a recorded run and open a scenario or failed step. Historical paths can move. Timings describe the scenario's requests and are not comparable operation budgets. |
| Evaluate Quality Gates from JSON | Open the evidence file, run this command and save the selected report from the new editor. |
| Data Studio | Open a JSON schema or factor model and review synthetic output. Use synthetic values only. |
| Mock Studio | Open a synthetic OpenAPI document and start an in-memory loopback server. Reopen for URL, reset, stop or one-shot faults. Each root has one server. State expires after 30 minutes. Use only disposable payloads. |
| Maintenance Studio | Open a saved feature. Trace local variables, preview exact repeated literal setup or JSON, or generate load scripts. Review both changed files before saving. Keep a Git checkpoint. |

Test Explorer labels static examples. Single-row execution requires a successful disposable CLI probe and matching report coordinates.
Mutation replay annotates visible assertions. Editing the feature clears those annotations.

## Gate input

Run `node out/quality.cjs evidence.json json` after building the extension. Accepts json, junit or html.
The existing mutations CLI is separate. Exit codes are 0 pass, 1 failure, 2 incomplete and
3 invalid input or infrastructure error. Use independent expected IDs. Provide one operation
and one comparable cohort per input. The caller must attest freshness and cohort identity.
Samples are milliseconds. p95 requires 20 samples and p99 requires 100.

```json
{
  "version": 1,
  "expected": ["shipment-1"],
  "actual": [{"id":"shipment-1","outcome":"passed"}],
  "coverage": {"current":true,"covered":9,"total":10},
  "limits": {"coverage":90,"p95":250},
  "samples": [100,150]
}
```

This example exits 2 because the sample is too small. Other limits are mutation (minimum percent),
drop (percentage points), p99 and regression (percent increase in p95). Supply mutations as
objects with id and result (killed, survived or inconclusive). Relative rules need a cohort string
and a baseline with matching cohort, samples and, for drop, the same mutation IDs and conclusive set.

## Fixtures

For pair coverage, try `{"factors":{"city":["A","B"],"size":[1,2],"paid":[true,false]},"exclude":[{"city":"B","size":1}],"cap":3}`.
Uncovered pairs are listed. For mocks, use explicit HTTP methods, numeric success responses
and JSON schemas. A POST body with an id populates the corresponding item URL.
PUT replaces it, PATCH shallowly updates it and DELETE removes it. GET can return stored
content in place of generated data. This simulator does not enforce a full OpenAPI contract.

Load export accepts sequences of literal path, optional JSON request, method and expected status.
Capture an ID with `* def orderId = response.id` and reference it in `Given path 'orders', orderId`.
Unsupported expressions omit the entire scenario.
Review the omission list. Save the scripts as smoke.js and KarateSmoke.java in a k6 or
Gatling Java project respectively. Set PORT to the disposable loopback mock port.
Run `k6 run smoke.js` or select KarateSmoke in the Gatling runner. No script runs automatically.

## Investigate an editor or selective run

Choose Regression Evidence to see expected and observed counts, export gate input,
pin a record or investigate grouped failures. New summaries use hashed scenario IDs
and omit raw payloads. Pinned records survive the 30-day retention window. This
window applies to the Classic summary store, independent of legacy execution history.
Trends require matching selected files, indexed feature revisions, execution
settings and environment alias. External environment contents are not fingerprinted.
Treat these signals as leads. No scenario is automatically retried or quarantined.

## Optional execution profiles

Set `karateDsl.classic.profiles` per workspace folder, for example
`[{"name":"Local","environment":"dev","runner":"cli","parallel":1,"timeoutSeconds":600,"requiredVariables":["TEST_LOGIN"]}]`.
Use variable names only. The extension checks their presence in the extension host
before running. The project still owns its environment configuration and bindings.
A fixed karate.env setting takes precedence and conflicts block the run.
Without profiles the editor uses the existing runner settings. Selective execution
defaults to a ten-minute timeout. A queued job rechecks settings and saved source.

## Recovery and job controls

After applying a maintenance proposal, review and save both files. Run **Recover
Maintenance Edit** and choose **Keep current files** to discard the rollback copy,
or **Restore** to reverse the group. The editor stores a single pending group
per root in SecretStorage. Dirty buffers, redirected paths or content that differs
from both versions block restoration. Review conflicts manually. No recovery
runs automatically.

Add `"priority": 10, "resources": ["shared-orders"]` to a profile to prioritize
waiting jobs and serialize a shared dataset across projects. Jobs retain the
project lock until the runner returns. Interrupted jobs are reported on restart.
Acknowledge them and submit a fresh selection to rerun.

**Check Runtime Setup** offers a separate Linux isolation check. It requires the
pinned 2.1.4 JAR, system Java 21 and bubblewrap with network namespaces. The
check only runs a fixed synthetic feature. Failure never retries outside isolation.

## Additional evidence and fixture actions

- In Regression Evidence, choose **Performance trends** for operation-level
  sample counts and p95 deltas. Only matching cohorts with adequate samples
  compare. Loopback and remote targets have separate groups. **Recommendations**
  ranks follow-up checks and lets you dismiss them within the cohort.
- Data Studio can generate a positive example plus boundary and invalid cases.
  Select decimal precision and inspect the validator's actual violations.
- Mock Studio previews a static Karate feature or starts a loopback simulation.
  A busy port offers automatic allocation. Seed a running session from a JSON
  object keyed by route, such as `{"/items/1":{"id":1}}`. Reset restores the
  seed. Snapshot displays the current synthetic data. Use disposable data only.

### Report identity

JSON, JUnit and HTML include matching evidence and decision IDs. Use
`"warnings":["p95"]` alongside a configured p95 ceiling to make that measurement
advisory. Only p95, p99 and regression can be advisory. Scope and test failures
always count. Changing a verdict changes its decision identifier.

## Project index and contract coverage

In Quality Center, choose **Project index** to inspect the root-scoped revision,
scenario rows, assertion lines, direct operation mappings and unresolved links.
**Contract coverage** shows current operations over the full selected contract.
Select an operation and a direct caller to open its source. Unmapped requests
remain unknown. **Run Selective Regression** also accepts a contract operation.
Review the resulting whole-feature list, which can include unresolved callers.

The queued selection captures digests for static dependencies and project
configuration. A detected source change invalidates approval. An index match
does not establish that externally supplied data or credentials are unchanged.
Historical summaries without revision metadata remain viewable but the
editor marks their exported gate inputs incomplete.

### Environment aliases and tag overrides

Set `karateDsl.classic.environments` to an array such as
`[{"alias":"local","environment":"dev","requiredVariables":["TEST_LOGIN"]}]`.
When aliases are configured, set the profile's environment to the alias.
The resolved name is passed to Karate. Duplicate aliases and missing bindings
block the run. Use `"production":true` for production aliases.
Selective runs still require explicit review.

Profiles may include `"tags":["smoke","regression"]`. The one-run prompt
accepts comma-separated alternatives. Clearing it selects all scenarios
without changing the saved profile. Static selection uses feature and
scenario tags. Dynamic or unverified execution counts remain incomplete.

### Operation budgets

Set `warmupRequests` on a selective profile to exclude the first N requests per
operation. Parallel runs need recorder timestamps to distinguish warm-up from measured traffic. Open **Regression evidence → Open gate input** and copy the
service and optional operation digests from `operations` into `budgets`.
For example, replace the placeholder below with the service digest.

```json
{"service":"<service digest>","metric":"p95","ceiling":250,"minimum":30,"warning":false}
```

Use milliseconds for p95 and p99 or percent for p95 regression (`regression`).
An operation rule replaces its service default for that metric. Every observed
operation gets a separate check. Name required operations explicitly to catch
a missing route. Minimum counts are 20 for p95 and regression and 100 for p99.
A missing baseline, zero denominator or insufficient sample count blocks a
mandatory comparison. Advisory rules retain their measurements. The gate
input includes successful timed calls with a known origin and a matching
historical baseline when available. Run the same JSON in the editor and CLI.

### Follow data between features

Choose **Trace data dependencies** in Maintenance Studio with a saved feature
open. The manifest includes source lines for local bindings, Examples headers,
helper outputs and their consumers. Cycles, computed reads and ambiguous calls
need review. The inventory of possibly unused files covers indexed JSON, XML
and CSV paths in the selected root. A file can still be read dynamically or
outside the index. Never use this list as an automatic cleanup instruction.
The trace omits expression values. Review filenames and binding names before
sharing a manifest.

### Duplicate requests

Identical selective requests waiting for a slot share a single execution and
one history record. Each subscriber receives progress and can cancel separately.
The final cancellation removes the queued request or signals the running adapter.
A request submitted after execution has started gets its own run. Timeouts
mark the resulting evidence incomplete even if the runner returned some results.

### Test Explorer

Expand the workspace folder, feature and outline to select an example by source
line. A complete feature uses one feature run. Selecting an outline or excluding
a child uses individual targets and requires runner support for exact rows.
Select a complete feature for **Debug Feature**. Debugging a partial selection
is unavailable. Saved edits, renames and deletions update the tree.

### Setup extraction and mock inputs

Maintenance Studio distinguishes identical and parameterized pairs of adjacent
scalar definitions at scenario entry. The latter pass literal arguments to
a separate helper for each call. Check the preview and retain a checkpoint.
XML extraction supports repeated literal elements without attributes,
substitutions or entities. Existing target files block apply.

Mock Studio accepts one explicit success status and one inline JSON response
example per operation. If a schema is supplied, the example must validate.
Use only synthetic examples. Mock Studio prompts for success status, supported
JSON media type, named example and response schema variant when needed. A route
accepts one selected JSON request type, including vendor types ending in `+json`.
The live response and the Karate preview both use the selected response type.
Cancel a choice to leave the mock stopped.
Schedule multiple faults by counting matching requests from the moment each
fault is added. Reopen Mock Studio to see remaining counts. Reset clears them.

### Load export qualification

The independent CI job builds a fixed synthetic two-request feature and checks
the omission line for an unsupported Java call. It runs one user with k6 and
Gatling and compares the methods, JSON types and correlated lookup path at a
disposable loopback listener. To repeat on a Linux development host with Docker,
Maven, Java 21 and Node 22, run `npm ci`, `npm run compile` and
`node scripts/test-classic-load.cjs`. The first run downloads build dependencies
and the k6 image. The test only mounts the generated script into the container.

### Compare failure evidence

Choose **Investigate** in Regression Evidence to see the run and cohort IDs,
affected scenario IDs and any matching Flight Recorder outcomes. The join uses
the recorded file and line within the same execution. Unmatched runtime rows
leave the comparison incomplete. Called helpers are excluded from scenario
counts. Repeated recorder entries require distinct step start times. If the
attempt order is ambiguous, the comparison stays incomplete. CI attempt numbers
must start at one with no gaps. **Edit failure groups** changes only the grouping
for this run.

When a matching earlier pass exists, the comparison ranks explicit missing
environment bindings above unrelated feature edits. A passing retry reduces
confidence. Only the diagnostic category is stored, without the binding name
or the exception text.

To compare a CI observation, open an equivalent summary in the editor and
select **Compare CI summary** for the same run. Replace the three placeholders
with the exact IDs. Use one-based attempt numbers and one entry per attempt.

```json
{
  "version": 1,
  "run": "<run ID>",
  "cohort": "<cohort ID>",
  "complete": false,
  "observations": [
    {"scenario": "<scenario ID>", "attempt": 1, "outcome": "failed"}
  ]
}
```

Duplicate identical observations count once. A passing retry weakens a failure
hypothesis. Contradictory results for the same CI attempt are rejected. Only
scenario IDs, attempts and outcomes enter the comparison. CI input stays in
memory and cannot override the gate or create an additional history run.

### Restricted runtime check

On a trusted Linux workstation, select **Check Runtime Setup → Check local Docker
worker** to run a synthetic feature explicitly. The local daemon must already
have the eclipse-temurin:21-jre-jammy image and the configured JAR must match
the pinned Karate 2.1.4 digest. The worker selects the cached image by ID and
does not pull an image. It runs without a network or project mount, as a
non-root user with a read-only snapshot and disposable output. A failed
check never switches to unrestricted execution.

### Scope and target review

Use **One scenario or example** in Selective Regression with a standard CLI
profile. The selected line is shown before launch. A static example requires
a successful disposable probe. For a selection spanning build modules, review
the module paths and select one or more modules. They run in sequence under a single approval.

Use **Compare environments** in Quality Center to review variable names and
availability without values. In an environment entry, use `baseUrlVariable`
for a credential-free URL from the local process or `mock: true` for the
running Mock Studio session. Read the selected URL in project configuration
through `karate.properties['classic.baseUrl']`. Required secret inputs remain
environment variable names in `requiredVariables`. Neither option automatically
rewrites existing feature URLs.

### Quality trends

In Quality Center select **Quality trends**. Expand a run group to view pass
rates, coverage at the time of each run and p95 timings per operation. Review
the table below each chart for timestamps and exact measurements. The view
reads passing mutation baselines from the selected root's local
`.karate-mutations/history.json` and separates them by scope. It does not infer
a gate improvement from a changed set of mutations.

### Data variants and Examples

Data Studio prompts for each `oneOf`, `anyOf` or multi-type choice it encounters.
A path like `$/items/*/address` means that all items use the selected address
variant. Dataset previews include those selections and the seed. Local references
and nested `allOf` constraints are resolved before generation. Validation uses
the original schema, so overlapping `oneOf` branches can prevent generation.
Boundary previews exercise nested objects and the first item of populated arrays,
including absent and null values, and list validation failures by path.
A field path uses JSON Pointer escaping for slashes and tildes.
A pairwise factor report can also open a typed Examples table. Review values
before copying it to your feature.

Maintenance Studio can extract repeated literal Examples tables to JSON.
Use simple string columns with unique names. Computed cells and typed headers
are left alone. External tables are dynamic and no longer have individually
selectable static rows. Nested XML supports balanced literal elements without
attributes, expressions or entities.

### Interrupted selective runs

Cancellation stops the local process before the queue releases its execution slot.
For selective runs, the extension retains completed Cucumber observations from
the run’s own output directory. Truncated files and unfinished steps do not count.
The run remains interrupted even when all observed scenarios passed. An exact
example that stops before its identity can be checked contributes no result.
A runner that writes reports only on normal exit can leave no observations.

### Runtime and queue checks

Runtime Setup reports the editor, platform, available test and model APIs, Java
major version, selected JAR and local build descriptors. It flags incompatible
Java versions, conflicting settings and missing offline files. Correct the path
in Execution Settings and reopen Runtime Setup, or choose Recheck after an
external change. This inspection does not download the runtime, run a build
wrapper or request model access.

Each extension host admits two test executions and one maintenance group
at a time, with up to 32 affected paths per group. Waiting jobs reserve nothing.
Changing an alias, replacing a bound mock or changing a required variable while
the job waits invalidates its approval. Required values are compared in memory.
The execution service suppresses raw process logging, including exception stacks
and multipart chunks. Native build reports and opt-in recordings are separate
local files and can contain sensitive project data.

### Module selection and evidence

Selective regression groups files by their nearest project. Select one or more
modules and review the runners, paths and dependencies. A changed input stops
dispatch before the next module. The combined result keeps completed scenarios
and marks an interrupted batch as an error. When comparing a branch without a
common ancestor, choose full review or cancel. Untracked files are optional.

Quality Center → Mutation evidence lists the last 50 workspace replays within
30 days. Open the decision, review the gate input, or inspect surviving changes.
Only matching workloads and complete, passing baselines qualify for the drop
comparison. Missing baselines or changed conclusive sets leave it incomplete.
Evidence stores hashed identities and outcomes. Historical CLI summaries remain
separate because they lack individual mutant identities.

In Mock Studio, Health check verifies the current session on its own loopback
port. Scalar path, query, header and cookie parameters are checked before
consuming a fault. Ambiguous templates are rejected. In-flight writes from an
older session generation cannot repopulate state after reset.

### Outline and HTTP evidence in Karate 2

Use the default HTML and Cucumber JSON report pair. The native example index,
Examples header and matching execution details bind static rows to reviewed
source lines. Missing or ambiguous identities cannot complete a full manifest.
Empty steps, skipped assertions and truncated reviewed step sequences cannot
establish a pass. Confirmed failures are retained.

A matching Karate HTTP request, response and timing summary supplies the latency.
Disabling the report attachments can leave timing unavailable. No step duration
is substituted. The selective record stores hashed service and operation keys,
status, transport outcome, scenario verdict, source and milliseconds. A passed
scenario with an asserted negative response contributes to the distribution.
Timeouts and unsuccessful HTTP steps do not. Exact contract paths take precedence
over templates. A unique matching template groups IDs within one origin and verb.
Unresolved routes stay separate by literal path. Missing required measurements
return unknown. For recorded runs with a complete set of step start times, warm-up exclusion
uses those timestamps. Sequential runs fall back to report order. In parallel
runs, missing timestamps or a tie across the cutoff produce an unknown warm-up
order. Those samples remain visible but contribute no latency to the budget.
Comparisons require the same root, revision, inputs, contract and cohort.
A pinned passing baseline takes precedence over the newest earlier pass.
Background and nested helper calls are listed separately and excluded from
budgets. The latest run in each trend group shows up to 500 HTTP samples.
An opted-in complete recording can supply missing timings for an unambiguous
top-level method step. Duplicate or incomplete recordings cannot supply them.

### Jobs, bindings and approval

In **Quality Center → Execution queue**, select a subscription to cancel it.
A shared run continues for other subscribers. When scheduling a second run
in the same project, select active jobs that must pass first. A cancelled
dependency, failed execution, or blocking gate prevents the dependent launch.
An optional profile `targets` array restricts selection to root-relative
files or directories. A selection outside it stops before launch.

For a local CLI profile with recording disabled, add a name such as
`"secretVariables": ["KARATE_SECRET_TEST_KEY"]` to an environment alias.
Open **Quality Center → Manage local secrets** and store the value for that
alias. Only the binding name belongs in settings. The approved Java process
can read the value. Treat project code as trusted and avoid printing it in
Karate reports. Remove the binding from the menu before deleting the alias.
Maven, Gradle and recorded runs reject these bindings.

Use **Check Runtime Setup → Review host capabilities** to inspect chat access
without sending a prompt. Docker checks use the local Linux daemon or the
standard Docker Desktop Linux engine on macOS and Windows. A missing image,
unsupported mount or inaccessible socket stops the check. No image is pulled.
Cancel through the progress notification.

MCP runs, generation, provider calls and applying a repair require separate
local approvals. Generated file contents stay local. The repair provider
receives a structural template for a single scenario. Only method and status
changes are eligible for restoration. Other lines use position-checked
markers. Review the local diff and save the editor change, or use **Recover
Maintenance Edit**. Review any later edits in the conflict diff before restoring.

### Reviewing results

Set `karateDsl.classic.gates` per folder, for example
`{"limits":{"coverage":80,"p95":200}}`. A global percentile requires one
operation. For multiple operations use service or operation budgets.
Select a run in **Quality Center → Review decision and export** for its saved
rules, JSON, HTML, JUnit or evaluator input. Missing required data blocks
approval. A workspace replay must match the root and source revision.
**Investigate** compares input fingerprints against the last passing selection.
Changes are leads to check, not a diagnosis.

**Data Studio → Plan a dataset** accepts a bounded request such as
`Generate 12 valid rows with seed 42`. Review the count and starting seed
before generating. Values can repeat. The preview does not write files.
**Mock Studio → Request history** shows the last 100 matched route completions
and disconnects without raw request paths or bodies. Invalid inputs do not
consume scheduled faults. Local OpenAPI references are resolved in memory.
External references are unsupported. Load exports expand supported static
Examples and literal query parameters. Review omissions before running either script.


### From Test Explorer to a decision

Run a saved feature, folder or example from the editor. Open **Quality Center → Filter quality evidence** and choose an operation, environment and gate outcome. The scenario counts reflect the selected operation. The gate outcome always covers the entire original run. An old revision stays in **All operations** and cannot be attributed to a current operation. Missing or partial results cannot pass the scope rule.

Select **Review a rerun** to choose one saved scenario or example. Verify the profile, environment and line before running. **Propose maintenance** opens the matching saved source and previews changes. Both actions stop if the source revision no longer matches. Open **Recommendations** to inspect the supporting failures, mutation or request count before dismissing a finding for 30 days. The JSON, HTML and JUnit reports include the same opaque cohort identifier.

Editor evidence and selective evidence have separate baseline groups. Editor runs capture their expected IDs before execution. A successful child process cannot turn an incomplete manifest into a pass. If the index, runtime configuration or an input changes during execution, review the run as incomplete. Missing permissions or unavailable inputs can prevent evidence capture. The execution result still appears in the original editor workflow.

### Existing profiles and private mocks

Profiles saved in **Test Management** appear alongside settings profiles in **Run Selective Regression**. The picker reads the project store without rewriting it. A saved environment must resolve unambiguously when using aliases. A management rerun asks you to review the runner, workspace target, tags and environment. If the reviewed file changes, start again.

To start each selected job with a private copy of the active mock seed and pending faults, configure a folder environment like the following.

```json
{
  "karateDsl.classic.environments": [
    { "alias": "local", "environment": "test", "mock": true, "isolateMock": true }
  ]
}
```

Choose that alias after starting and seeding Mock Studio. Use `karate.properties['classic.baseUrl']` in the project. Each job receives its own loopback port and server. Completed writes and consumed faults stay in that child. Completion, cancellation and parent shutdown dispose of the child. Requests to hard-coded URLs are outside this binding.

### Reviewing extraction scope

A maintenance preview binds the source revision, root-relative paths, before and after digests, affected callers and rollback reference. The approval dialog shows the affected scenario count. Saving a different input while the diff is open invalidates the approval. Dynamic calls expand the impact estimate. The count describes potentially affected scenarios and does not imply they were re-executed.

**Trace data dependencies** follows quoted argument names and simple property paths. Multiple Examples blocks can contribute separate producers. Expressions that require evaluation stay unresolved. The exported graph contains references and source coordinates, without the input values.

### Bindings and reruns

Data flow follows direct expressions such as `'#(items[0].id)'` into a helper
and fixed lookups like `result['tracking']` back to a producer. Computed keys
and executable arguments remain unresolved. The exported graph contains
locations and identifiers. It omits argument values and response bodies.

The editor run commands check the workspace root, runner and selection.
A saved folder run checks nested feature, fixture and build inputs again
after approval. Save dirty inputs first and review again if an input changed.
Generated build and report folders are excluded from this scan.

Mutation hints show survivors and inconclusive changes at the first captured
request, per-assertion catches and errors, and skipped checks at their source
lines. Editing or closing the source clears the hints and invalidates its draft.

### Capture ownership and recovery

Mutation floors on a test run require matching project, revision, scenario IDs
and HTTP capture sites (method line and verb). A replay from a sibling feature,
an overlapping subset or an older record without this information cannot
supply the score. Run the same selection again to collect matching evidence.

Mock Studio uses the response ID for a create operation, falling back to the
submitted ID. Submitted fields override response defaults in the stored
resource. A duplicate create returns 409. An item route without a usable
identity returns 422 on create.

Maintenance Studio can extract a repeated GET with a literal path, optional
path argument, status and two direct response bindings. Each caller makes its
own request. Review the helper and caller changes together. If the preview
expires, save any edits and choose **Rebuild preview** to select a fresh proposal.

## Reviewing a project before execution

Check Runtime Setup asks before invoking the resolved Java executable. Declining leaves the Java version unverified. Maven and Gradle wrapper versions come from local distribution declarations. No wrapper runs or downloads during this inspection. Check the local cache before attempting an offline build.

MCP run approvals include the contents of supported project inputs in selected folders. Save dirty files and repeat the review after changes. Queued runs share work only when their prerequisites also match. If an earlier saved impact graph cannot be validated, review the broader selection. A completed, current run refreshes the saved graph.

In Maintenance Studio, choose **Find repeated setup** to inspect exact and approximate matches across the current root. Each match includes file, scope and line range. Approximate groups permit different scalar definitions or path arguments while keeping route, method, status and response bindings fixed. Unsupported expressions split blocks. Extraction requires a separate proposal and preview.

In Regression Evidence, choose **Recommendations**. Blocking findings appear first. Within a severity, the list favors more affected scenarios, stronger direct evidence and lower estimated effort. The effort label is a rule of thumb. Surviving mutations count only matching earlier runs. Dismissals last 30 days within the root, cohort and contract.
