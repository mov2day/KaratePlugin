# Run recording and the Run Inspector

Run recording is **opt-in**: nothing is recorded until you turn it on. A recorded run keeps what happened: each step, each request and response, and your variables at the step that
failed, including inside called features and `callSingle`.

## Requirements

- Karate **2.1 or newer** and **Java 21 or newer**.
- To opt in, run **Karate: Set Up Run Recording**, or accept the offer after a failed run. It turns on
  `karateDsl.execution.recordRuns` for that folder. If the folder uses the default Karate 1.5.0.RC3 jar, which cannot be
  recorded, it first asks to switch to Karate 2.1.4 (`karateDsl.execution.karateVersion`). Clear the settings to go
  back. Some Karate 1.x features need changes. Setting `recordRuns` to `false` also stops the offer.
- A standalone jar is identified by the version stored inside it, whatever its file name. If recording is on and the
  jar is older than 2.1, or its version cannot be determined, the run says so.
- Works with the standalone CLI and Gradle runs. Maven is wired through `maven.test.additionalClasspath` but has not yet
  been verified against a real Maven build.
- Gradle and Maven recording uses Karate's `karate-boot.js`. If your project has its own, add
  `boot.ext('flightrecorder');` to it; otherwise the run is not recorded (the log says why). A POM that sets
  `additionalClasspathElements` itself also prevents recording.

## Gradle results

For runs started from VS Code, the extension passes `karate.options`, `karate.output.dir`, the selected `karate.env`
and your `karateDsl.execution.systemProperties` to your Gradle test tasks with a temporary init script, so
`build.gradle` needs no changes. The script holds property names only. Values your build sets itself are kept. Test tasks
always rerun (no up-to-date or build cache skip). If a run still leaves no readable report, or any report file is
damaged or missing, the extension says the results could not be read, shows no totals and links the recording if there
is one. A missing file is found by comparing the report with `karate-summary.html` and the recording; a run that has
neither cannot be checked.

## Using it

- **Karate: Inspect Last Run**, **Inspect run** on the failure notification, or the link on a Test Explorer failure.
- The Inspector opens on the innermost failing step: error, `file:line`, call chain, request, response, variables.
- **Compared with the last passing run** lists what differs from the newest earlier recording in which the scenario
  passed. Fields that usually change (ids, dates, tokens) are marked. Masked, truncated or binary values are reported as
  not compared. A difference is not proof of the cause.
- **Run to this step in Workbench** and **Debug to this step** run the scenario again. The requests are sent again;
  recorded values are not injected. Workbench does not support Scenario Outlines.

## More commands

| Command | What it does |
|---|---|
| Karate: Browse Recorded Runs | Pick an earlier recording |
| Karate: Open Run Recording File | Open a `run-bundle.json` from anywhere |
| Karate: Compare Two Recorded Runs | Markdown report: newly failing, still failing, fixed, changed (needs review), no change observed, inconclusive. It covers only the recorded scenarios |
| Karate: Create Mock from Recorded Run | A Karate mock feature that replays the recorded responses. Review it before use |
| Karate: Export Recorder for CI | Copies the recorder into `.karate-recorder/` with CI steps |
| Karate: Open Recording from GitHub Actions | Finds recordings in the artifacts of failed runs (uses the CI repair GitHub settings and token) |

Agents connected to the extension's MCP server can call `get_run_evidence` to read the failures of the newest recording.

## Settings

| Setting | Default | Meaning |
|---|---|---|
| `karateDsl.execution.recordRuns` | `false` | Record Karate 2.1+ runs |
| `karateDsl.execution.keepRecordings` | `20` | Recordings kept per project |

## What is stored

Recordings are `target/karate-plugin-runs/<run>/run-bundle.json`. See [Privacy](PRIVACY.md#run-recordings).

Masked before writing: authorization, cookie, token, password, API key and similar headers, query parameters, JSON,
form and XML fields and variables; Bearer and JWT values; and any repeat of those values elsewhere in the recording, including error
messages. Masking works by name and pattern: **a secret under an innocent name, in a URL path or in free text can be recorded.**

Limits: bodies are cut at 64 KB (and no more are stored after 48 MB in one run), error text at 8 KB, binary bodies are not stored. Paths in a recording are those of
the machine that ran it.
