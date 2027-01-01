# Classic 2.6.0 qualification ledger

Release decision is **hold**. The baseline and implementation are under review.
The following table lists remaining work before ticket acceptance. No ticket
has been independently signed off. See [workflows](classic-workflows.md) for
the supported subset and [baseline](classic-baseline.md) for provenance.

| Tickets | Current evidence | Remaining work |
| --- | --- | --- |
| FN01, FN03 | Pure scenario, planning, quality and evidence functions with Node tests | Extend versioned validators and exercise project-index parity in installed editors |
| FN09 | Java and runner inspection | Verify supported editors, provider consent and capability fallbacks |
| FN02, FN04, FN07 | One-use approvals for regression, mock start and maintenance, minimized selective records | Extend enforcement to legacy adapters, all-surface redaction tests and mutation replay accounting |
| FN08 | Pinned summaries, 30-day filtering, staged edits and SecretStorage journal | Review migrated history navigation and failure recovery beyond the verified Linux upgrade and rollback |
| FN05 | Positive Linux Docker execution and negative policy fixtures | Verify additional hosts and resource cleanup under cancellation |
| TM02, TM03, TD03 | Runtime inspector, profiles, alias and variable validation | Additional credential providers and multi-project environment integration |
| TM01, TM04 | Manifest integration, disposable CLI row probe, resource locks, priority ordering, shared subscribers and interrupted job detection | Dependency UI and cancellation on additional platforms beyond the Linux CLI checks |
| MA01, MA05 | Reverse traversal, previous index, staged and merge-base selections | Expanded Git history coverage and automated multi-module dispatch |
| MA02, MA03, MA04 | Literal and parameterized setup, nested literal XML, static Examples, preview and guarded edits | Conflict recovery and broader caller comparison |
| TD01, TD02, TD04 | Validated synthetic subset, pair coverage, decimal boundaries, negative cases and cross-feature output trace | Dynamic argument mapping, broader schema support and cleanup |
| SV01, SV02, SV03, SV04 | Loopback CRUD, reset, precedence, snapshot, collision, multiple one-shot faults, validated JSON examples and Karate preview | Verify full request and response conformance beyond the literal, templated and unmatched routes exercised in the Linux worker |
| PF01, PF02, PF03 | Report-order warm-ups, scoped overrides, regression and advisory budgets | Verify parallel runner ordering and setup separation in installed editors |
| QI01, QI02, QI03 | History navigation, scope-separated trend charts and assertion hints | Decoration lifecycle and verified remapping |
| PF04 | Literal JSON bodies, response.id correlation, omissions and one-user CI harness | Qualify both targets with the packaged exporter and broader datasets |
| FI01, FI02, FI03 | Exact scenario sets, complete baseline checks, transitions, manual group edits and recorder/CI attempt comparisons | Broader runtime path matching, linked configuration changes and cause ranking |
| QI04, QI05 | Shared evaluator, matching report IDs and cohort-scoped recommendations | External evidence validation and mutation history joins |
| FN12 | Package digest check, CLI parity, manifest benchmark and installed Test Explorer row checks | C01–C07, performance baseline, upgrade and rollback, platform matrix and final digest |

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
