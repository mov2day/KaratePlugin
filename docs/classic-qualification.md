# Classic 2.6.0 qualification ledger

See the [38-ticket implementation map](classic-implementation.md) for individual checks and limits.

Release decision is **hold**. The baseline and implementation are under review.
The following table lists remaining work before ticket acceptance. No ticket
has been independently signed off. See [workflows](classic-workflows.md) for
the supported subset and [baseline](classic-baseline.md) for provenance.

| Tickets | Current evidence | Remaining work |
| --- | --- | --- |
| FN01, FN03 | Pure scenario, planning, quality and evidence functions with Node tests | Extend versioned validators and exercise project-index parity in installed editors |
| FN09 | Java, runner and on-demand host capability inspection | Verify supported editors, provider consent and capability fallbacks |
| FN02, FN04, FN07 | One-use approvals for regression, mock start, maintenance and MCP effects, minimized history and shared executor capacity | Audit remaining legacy entry points and verify redaction and accounting during concurrent installed runs |
| FN08 | Pinned summaries, 30-day filtering, staged edits and SecretStorage journal | Review migrated history navigation and failure recovery beyond the verified Linux upgrade and rollback |
| FN05 | Positive Linux Docker execution and negative policy fixtures | Verify additional hosts and resource cleanup under cancellation |
| TM02, TM03, TD03 | Runtime inspector, profile targets, alias validation and CLI SecretStorage bindings | Additional credential providers and multi-project environment integration |
| TM01, TM04 | Manifest integration, disposable CLI row probe, resource locks, priority ordering, shared subscribers and interrupted job detection | Verify dependency UI and cancellation on additional platforms beyond the Linux CLI checks |
| MA01, MA05 | Reverse traversal, immutable Git object indexing, staged and merge-base selections | Verify Git history and multi-module dispatch in installed editors |
| MA02, MA03, MA04 | Literal and parameterized setup, nested literal XML, static Examples, preview and guarded edits | Verify conflict diff and caller comparison on edited projects |
| TD01, TD02, TD04 | Seeded dataset preview, validated nested schema variants, pair coverage, decimal boundaries, negative cases and cross-feature output trace | Exercise nested variant prompts, dynamic argument diagnostics and cleanup in installed editors |
| SV01, SV02, SV03, SV04 | Loopback CRUD, reset, precedence, snapshot, collision, multiple one-shot faults, selectable JSON media and response examples and Karate preview | Verify full request and response conformance beyond the literal, templated and unmatched routes exercised in the Linux worker |
| PF01, PF02, PF03 | Recorder-ordered warm-ups with uncertain parallel samples excluded, scoped overrides, regression and advisory budgets | Verify parallel runner ordering and setup separation in installed editors |
| QI01, QI02, QI03 | Editor and selective run ledger, scoped filters, history navigation, trend charts and assertion hints | Decoration lifecycle and verified remapping |
| PF04 | Static Examples, literal query parameters, JSON bodies, response.id correlation, omissions and one-user CI harness | Qualify both targets with the packaged exporter and broader datasets |
| FI01, FI02, FI03 | Exact scenario sets, complete baseline checks, transitions, manual group edits and recorder/CI attempt comparisons | Verify runtime path matching, changed configuration and cause ranking in installed editors |
| QI04, QI05 | Shared evaluator, matching report IDs and cohort-scoped recommendations | Verify external evidence and root-specific mutation history joins in installed editors |
| FN12 | Local ledger validator, package digest check, CLI parity, manifest benchmark and installed Test Explorer row checks | C01–C07, performance baseline, upgrade and rollback, platform matrix and final digest |

Re-run the Classic fixtures after compilation. The static package inventory alone
cannot establish that the exact VSIX activates or executes in each supported editor.
The 2.6.0 candidate is for verification only. Hold publication until qualification.

## Review regressions K01–K07

With the pinned Karate 2.1.4 JAR, `scripts/test-review-runtime.cjs` checks parallel
duplicate rows, multiple tagged tables, escaped cells, a damaged native index,
missing final assertions, empty reports and mixed step states. The loopback
fixture checks 25 expected 404 responses on distinct shipment IDs, one contracted
operation, a p95 threshold and the decision when evidence is removed.
Set `KW_TEST_BUILD_RUNNERS=mvn,gradle` for the JUnit builds included on Linux CI.
The installed fixture separately observes VS Code TestRun events for both rows
and a normal scenario, then reruns only the selected row. These checks do not
establish every interactive decision in C01–C07.

## Installed workflow checks

The editor matrix checks the installed bundle against fixed inputs. C02 uses
a synthetic dependency graph with a renamed helper, data and operation changes.
C03 runs queued loopback tenants with state, a 429 and a timeout. C04 checks
a changed source and recovery planning. C05 checks both scores and invalidates
a changed denominator. C06 checks grouped failures and A/B/A baseline scope.
C07 compares incomplete and failed outcomes across three reports. The Linux
1.108.2 job also exercises C01 by switching between the prior release and the
candidate, then runs k6 and Gatling with output from the installed extension.

These probes call the bundled services directly. Manual review still needs to
cover the approval and recovery dialogs, cancellation during a live run,
navigation to migrated records, and parity with the displayed gate decision.

## Candidate evidence review

Run `node scripts/classic-release.cjs --template > ledger.json` in the checkout
to create an empty review ledger. Keep private evidence outside version control.
For each record, provide the exact VSIX SHA-256, reviewer, pass decision and a
proof object such as `{"file":"proof/summary.json","sha256":"<hex digest>"}`.
Paths are relative to the ledger directory. The same object shape applies to
implementation, positive test, negative test and help references. Include distinct
positive and negative proofs. For each journey supply its fixture revision,
expected and executed IDs, expected and actual process exit, parsed result
and diagnostic list. Use the fixed performance limits from the template.

Run `node scripts/classic-release.cjs candidate.vsix ledger.json` against the
candidate being considered. Exit 3 indicates a package or ledger error, 2 missing
evidence, 1 a failed check or blocker, and 0 a consistent inventory. This checks
local file digests and recorded decisions. It cannot authenticate reviewers,
prove the contents of a report or authorize publishing. Never use synthetic
test records as acceptance evidence.

The local completion suite covers changed files during MCP approval, denied
consent, private repair markers, minimized history, dependency failure, alias
validation, Git objects after deletion, request validation before one-shot
faults, seeded datasets, load export and negative ledger controls. Desktop
Docker transport and installed editor interactions require separate host checks.


## Editor evidence and isolation checks

With `KARATE_TEST_JAR` set, the Classic adapter test launches the CLI through the production executor in a temporary project. It checks an outline with a passing example and a failing sibling in a filename containing spaces, then selects the passing example alone. It also checks the shipping fixture with a called helper and an ordinary scenario. This test substitutes VS Code APIs. The separate installed fixture checks actual TestRun updates and persisted gate identities in the shipping root, and verifies that the returns root receives no records.

Additional controls cover concurrent history writes and pinning, changed fixtures, read-only legacy profile discovery, stale rerun approvals, cross-root and cross-revision filtering, per-job mock teardown, rollback identities and cohort parity. The installed tests and release review remain independent of these local results.
