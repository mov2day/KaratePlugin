# Classic implementation and acceptance by ticket

Each entry identifies an implementation and a check or inspection target. The last column identifies the boundary of the evidence or a remaining check. No row grants release approval.

Run `npm run compile` and `npm run test:classic` with the pinned JAR in `KARATE_TEST_JAR`. The [workflow tests](../scripts/test-classic-workflows.cjs), [adapter controls](../scripts/test-classic-completion.cjs) and [runtime checks](../scripts/test-review-runtime.cjs) exercise source behavior. The [installed suite](../scripts/vscode-tests/classic.cjs), [worker](../scripts/test-classic-worker.cjs) and [load smoke](../scripts/test-classic-load.cjs) require separate environments.

| Ticket | Implementation | Check | Remaining check or limit |
| --- | --- | --- | --- |
| FN01 | [Host-neutral core](../src/core/ProjectIndex.ts) | Installed two-root Explorer and index comparison | Check remaining adapters against the same manifests |
| FN03 | [Evidence schemas](../src/core/ProjectIndex.ts) | Caller identity, scope, revision and orphan controls | Rebuild pre-envelope snapshots with a full run |
| FN09 | [Host capability matrix](../src/services/Classic.ts) | Host capability inspector and installed activation | Exercise provider consent and unavailable hosts |
| FN02 | [Tool registry](../src/services/ReviewedInputs.ts) | Nested folder edits and unregistered MCP actions | Audit each legacy dispatch path |
| FN04 | [Redaction and data minimisation](../src/services/workbench/Redaction.ts) | Synthetic markers through history and MCP serialization | Repeat through provider and diagnostic sinks |
| FN07 | [Resource accounting](../src/core/ActionPolicy.ts) | Reservation limits, failure release and cancellation | Verify host-specific process tree cleanup |
| FN08 | [Evidence retention and migration](../src/services/Recovery.ts) | Retention, preimages, interrupted writes and recovery | Exercise conflicting edits across host restarts |
| FN05 | [Restricted worker](../src/services/ContainerWorker.ts) | Linux worker acceptance and denial fixtures | Verify cancellation on each claimed host |
| TM02 | [Guided runtime setup](../src/core/RuntimeDoctor.ts) | Missing Java, corrected version and offline wrapper declarations | Exercise local caches and conflicting installations |
| TM03 | [Execution profiles](../src/core/Profile.ts) | Tag overrides, invalid profiles and module targets | Reopen saved profiles in each host |
| TD03 | [Environment manager](../src/core/Profile.ts) | Alias collision, missing variables and stale plan checks | Switch credentials during a queued run |
| TM01 | [Native Test Explorer](../src/services/execution/KarateTestController.ts) | Full outline, selected row and failing sibling | Verify native deletion and cancellation interaction |
| TM04 | [Advanced execution queues](../src/core/Planner.ts) | Priority, mutable locks, independent barriers and cancellation | Inspect blocked dependants in the editor |
| MA01 | [Selective regression](../src/core/Planner.ts) | Transitive callers and conservative fallback | Run across module boundaries |
| MA05 | [Git impact analysis](../src/services/GitHistoryIndex.ts) | Historical rename and deleted input fixtures | Exercise missing merge bases in installed UI |
| MA02 | [Duplication detection](../src/core/DuplicateScanner.ts) | Exact and approximate groups by scope with status controls | Only supported contiguous expressions participate |
| MA03 | [Reusable-feature extraction](../src/core/Maintenance.ts) | Real GET count and two returned bindings | Verify conflict and fresh preview in the editor |
| MA04 | [Test-data extraction](../src/core/Maintenance.ts) | Literal JSON, static tables and restricted XML | Check Unicode round trips and conflicting edits |
| TD01 | [Schema-driven data generation](../src/core/Data.ts) | Seeded generation, nested variants and contradictions | Check additional recursive schemas |
| TD02 | [Pairwise and boundary data](../src/core/Data.ts) | Pair coverage, constrained combinations and decimal boundaries | Check large constrained sets independently |
| TD04 | [Data dependency extraction](../src/core/DataFlow.ts) | Call inputs, Examples, cycles and shadowing | Dynamic references require manual review |
| SV01 | [Mock server manager](../src/services/LocalMock.ts) | Loopback isolation, collisions and lifecycle | Exercise installed shutdown and port reuse |
| SV02 | [OpenAPI mock generation](../src/services/LocalMock.ts) | Response variants, named examples and invalid requests | Only supported contract shapes are simulated |
| SV03 | [Stateful mocks](../src/services/LocalMock.ts) | Generated identity, CRUD and isolated session state | Check reset during interactive sessions |
| SV04 | [Fault simulation](../src/services/LocalMock.ts) | Independent one-shot faults and invalid requests | Exercise simultaneous timeout and rate limits |
| PF01 | [Latency profiling](../src/core/HttpEvidence.ts) | Real loopback requests and expected negative responses | Check additional recorder and build paths |
| QI01 | [Unified Quality Center](../src/core/QualitySelection.ts) | Project identity, stale evidence and operation filters | Exercise navigation between identical project names |
| QI02 | [Historical quality trends](../src/core/Performance.ts) | Comparable cohorts and retained history | Check persisted trend navigation after restart |
| QI03 | [Inline mutation intelligence](../src/services/Classic.ts) | Inline hint verdicts and stale evidence guards | Exercise edits during replay |
| PF02 | [Performance regression](../src/core/Performance.ts) | Comparable service identity, warm-up order and deltas | Verify parallel timing on supported runners |
| PF03 | [Performance budgets](../src/core/Quality.ts) | Required missing data and advisory thresholds | Compare installed decisions with CLI output |
| PF04 | [k6 and Gatling export](../src/core/Maintenance.ts) | Literal requests, correlation, omissions and load smoke | Compare both exported datasets on the release artifact |
| FI01 | [Failure clustering](../src/core/Corroboration.ts) | Common setup and independent evidence | Repeat with live unrelated server failures |
| FI02 | [Flaky-test intelligence](../src/core/RunEvidence.ts) | Retry ordering and cohort isolation | Verify repeated runs in installed history |
| FI03 | [Root-cause suggestions](../src/core/Corroboration.ts) | Contradictory attempts and missing bindings | Verify navigation to supporting baselines |
| QI04 | [Quality gates and evidence export](../src/core/ClassicEvidence.ts) | Exact capture ownership, unknown gates and format parity | Exercise installed mutation history across roots |
| QI05 | [Improvement recommendations](../src/core/Performance.ts) | Caller ranking, comparable survivors and dismissal expiry | Reopen the workspace and change contracts |
| FN12 | [Release qualification](../scripts/classic-release.cjs) | Missing evidence and digest rejection | Complete independent C01–C07 and artifact review |
