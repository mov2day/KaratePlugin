# From one copied request to evidence in a pull request

Product proposal based on main at ade4f9d, version 2.2.0. Release labels are suggestions.

## 2.3 candidate • Import cURL from Clipboard

A developer with a browser reproduction or a request from API documentation can start without a collection, contract, AI provider or recording session. [Postman](https://learning.postman.com/v11/docs/getting-started/importing-and-exporting/importing-curl-commands) and [Karate Xplorer](https://docs.karatelabs.io/xplorer/curl-import/) already support importing cURL. The reason to try this extension is the direct path to an editable Karate scenario and Workbench assertions.

The branch implements a local parser and a Command Palette entry. The draft stays ignored until reviewed. Use the README example for a first demo. For the second demo, copy a JSON POST, set 201, replace samples, save to a test project, run in Workbench and add a response assertion. Show the review step explicitly. Value replacement deliberately trades fidelity for less accidental disclosure.

Before release, test the packaged extension in VS Code and Cursor with a browser GET, a Bug Hunter reproduction and a JSON POST. Check clipboard denial, cancel, save as .feature, syntax highlighting and Workbench execution. Ask five first-time users to create and run a test without coaching. Target four successes within five minutes and record which options blocked import. Use synthetic data. Track weekly Marketplace and Open VSX install changes separately around a short demo, alongside the prior four weeks. Downloads alone cannot establish activation.

## Larger initiative • OpenAPI change evidence for pull requests

A reviewer asks which changed operations were exercised by tests on this commit, what status came back, and where the test lives. [Specmatic](https://docs.specmatic.io/spec_driven_api_development/contract_testing) and [Karate Labs](https://karatelabs.io/api-coverage) already offer coverage. Focus the first release on a free, local report for existing Karate suites and a short CI summary. Start with a read-only pilot. Reserve a 3.0 label for a breaking change.

### Delivery sequence

1. Extract a pure comparison module from the spec diff workflow. Compare base and candidate OpenAPI documents. Accept a configured service origin and base path. Start with single-file REST contracts. Flag unsupported references and ambiguous matches as unknown.
2. Join changed operations to the candidate run bundle using method, service and path template, preferring literal routes. Capture the spec SHA-256 and commit at run time. Reject stale hashes, wrong commits, partial runs and truncated evidence for a passing decision. Preserve scenario file and line. Keep static matches from CoverageAnalyzer as suggestions only.
3. Produce a versioned JSON artifact and Markdown job summary from the same model. Keep raw URLs, query values, headers, variables and payloads out of both. Link to evidence in Run Inspector. No automatic PR comments or uploads. Pilot on three repositories before offering opt-in CI enforcement.

### Example review output using synthetic data

| Changed operation | Evidence | Reviewer action |
| --- | --- | --- |
| POST /orders | 201 observed in passing orders.feature line 27 | Check response assertions |
| GET /orders/{id} | 404 observed in a failed scenario | Inspect failure |
| PATCH /orders/{id} | No call in complete run | Add or run a test |
| DELETE /orders/{id} | Spec hash mismatch | Rerun against current contract |

An observed status does not prove an assertion ran. A recorded 404 may be the expected result. Report outcome and observation separately. Removed operations belong in a separate compatibility warning. An unavailable recording must never be shown as zero coverage or a successful check.

### Pilot decision

Use fixtures for static-only matches, path collisions, wrong hosts, nested calls, expected negative responses, ignored tests, failures, stale inputs, truncation and secret leakage. Require zero false passes in these fixtures. Measure whether at least two of three pilot teams keep the summary enabled for four weeks, and count reviews where the report prompted a test change. Interview reviewers before adding blocking thresholds.
