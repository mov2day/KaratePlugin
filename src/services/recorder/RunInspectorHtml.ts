/**
 * HTML for the Run Inspector. Recorded bodies, headers and variables come from the servers under test, so data is only
 * ever inserted with textContent. No vscode dependency.
 */
export function renderInspectorHtml(nonce: string, cspSource: string): string {
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${cspSource} 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Karate Run Inspector</title>
<style nonce="${nonce}">
  * { box-sizing: border-box; }
  body { font: var(--vscode-font-size) var(--vscode-font-family); color: var(--vscode-foreground); margin: 0; padding: 0; height: 100vh; display: flex; flex-direction: column; }
  header { display: flex; gap: 12px; align-items: baseline; flex-wrap: wrap; padding: 10px 14px; border-bottom: 1px solid var(--vscode-panel-border, rgba(127,127,127,.3)); }
  h1 { font-size: 1.15em; margin: 0; font-weight: 600; }
  h2 { font-size: 1em; margin: 14px 0 6px; font-weight: 600; }
  .muted { color: var(--vscode-descriptionForeground); }
  .pass { color: var(--vscode-testing-iconPassed); }
  .fail { color: var(--vscode-testing-iconFailed); }
  .notice { margin: 8px 14px 0; padding: 6px 10px; border-radius: 3px; background: var(--vscode-inputValidation-warningBackground); border: 1px solid var(--vscode-inputValidation-warningBorder); }
  main { flex: 1; min-height: 0; display: grid; grid-template-columns: minmax(180px, 22%) minmax(260px, 34%) 1fr; }
  .pane { overflow: auto; min-width: 0; padding: 6px 0; border-right: 1px solid var(--vscode-panel-border, rgba(127,127,127,.3)); }
  .detail { padding: 4px 14px 20px; border-right: 0; }
  @media (max-width: 800px) {
    body { height: auto; }
    main { display: block; }
    .pane { border-right: 0; border-bottom: 1px solid var(--vscode-panel-border, rgba(127,127,127,.3)); max-height: 40vh; }
    .detail { max-height: none; }
  }
  button { font: inherit; color: inherit; background: none; border: 0; padding: 0; cursor: pointer; text-align: left; }
  button:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
  .item { display: flex; gap: 8px; align-items: baseline; width: 100%; padding: 4px 12px; }
  .item:hover { background: var(--vscode-list-hoverBackground); }
  .item[aria-current="true"] { background: var(--vscode-list-activeSelectionBackground); color: var(--vscode-list-activeSelectionForeground); }
  .item[aria-current="true"] .muted, .item[aria-current="true"] .mark { color: inherit; }
  .mark { width: 1.1em; flex: none; text-align: center; font-weight: 700; }
  .grow { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .step .grow { font-family: var(--vscode-editor-font-family); font-size: var(--vscode-editor-font-size); }
  .call { font-style: italic; }
  .link { color: var(--vscode-textLink-foreground); text-decoration: underline; }
  pre { font-family: var(--vscode-editor-font-family); font-size: var(--vscode-editor-font-size); white-space: pre-wrap; overflow-wrap: anywhere; background: var(--vscode-textCodeBlock-background); padding: 8px 10px; border-radius: 3px; margin: 4px 0; max-height: 360px; overflow: auto; }
  pre.error { background: var(--vscode-inputValidation-errorBackground); border: 1px solid var(--vscode-inputValidation-errorBorder); }
  table { border-collapse: collapse; width: 100%; margin: 4px 0; }
  td { vertical-align: top; padding: 1px 8px 1px 0; font-family: var(--vscode-editor-font-family); font-size: var(--vscode-editor-font-size); overflow-wrap: anywhere; }
  td:first-child { color: var(--vscode-descriptionForeground); white-space: nowrap; }
  .request-line { font-family: var(--vscode-editor-font-family); overflow-wrap: anywhere; }
  .status { font-weight: 700; }
  details { margin: 4px 0; }
  summary { cursor: pointer; }
  .empty { padding: 16px 14px; }
  .actions { display: flex; gap: 8px; flex-wrap: wrap; margin: 8px 0; }
  .action { color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); padding: 3px 10px; border-radius: 3px; }
  .action:hover { background: var(--vscode-button-secondaryHoverBackground); }
  th { text-align: left; font-weight: 600; padding: 1px 8px 1px 0; }
  .diff td:first-child { white-space: normal; }
</style>
</head>
<body>
<header>
  <h1>Run Inspector</h1>
  <span id="counts"></span>
  <span id="meta" class="muted"></span>
</header>
<div id="notice" class="notice" hidden></div>
<main>
  <nav class="pane" id="scenarios" aria-label="Scenarios"></nav>
  <nav class="pane" id="steps" aria-label="Steps"></nav>
  <section class="pane detail" id="detail" aria-live="polite"><p class="empty muted">Waiting for a recorded run.</p></section>
</main>
<script nonce="${nonce}">
(function () {
  var vscode = acquireVsCodeApi();
  var model = null, scenario = null, selected = null;
  var $ = function (id) { return document.getElementById(id); };
  function el(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined && text !== null) n.textContent = String(text); return n; }
  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }
  function mark(status) { return status === 'passed' ? ['\\u2713', 'pass', 'passed'] : status === 'failed' ? ['\\u2717', 'fail', 'failed'] : status === 'skipped' ? ['\\u2013', 'muted', 'skipped'] : ['?', 'muted', status]; }
  function markEl(status) { var m = mark(status); var n = el('span', 'mark ' + m[1], m[0]); n.setAttribute('aria-label', m[2]); n.title = m[2]; return n; }
  function ms(value) { if (value === undefined || value === null) return ''; return value >= 1000 ? (value / 1000).toFixed(2) + ' s' : Math.round(value) + ' ms'; }
  function base(file) { var parts = String(file).split(/[\\\\/]/); return parts[parts.length - 1]; }
  function openLink(file, line) {
    var b = el('button', 'link', base(file) + (line ? ':' + line : ''));
    b.type = 'button'; b.title = 'Open ' + file;
    b.onclick = function () { vscode.postMessage({ type: 'open', file: file, line: line }); };
    return b;
  }

  function item(cls, current, onClick) {
    var b = el('button', 'item ' + cls); b.type = 'button';
    if (current) b.setAttribute('aria-current', 'true');
    b.onclick = onClick; return b;
  }

  function renderHeader() {
    var s = model.summary, counts = $('counts');
    clear(counts);
    counts.appendChild(el('span', 'pass', s.passed + ' passed'));
    counts.appendChild(document.createTextNode(' \\u00b7 '));
    counts.appendChild(el('span', s.failed ? 'fail' : 'muted', s.failed + ' failed'));
    counts.appendChild(document.createTextNode(' \\u00b7 ' + s.passRate));
    var meta = [ms(s.durationMs)];
    if (s.env) meta.push('env ' + s.env);
    if (s.karateVersion) meta.push('Karate ' + s.karateVersion);
    if (s.startedAt) meta.push(new Date(s.startedAt).toLocaleString());
    $('meta').textContent = meta.join(' \\u00b7 ');
    var warnings = [];
    if (!s.complete) warnings.push('This recording is incomplete: the run stopped before the suite finished.');
    if (s.runError) warnings.push('The run reported an error: ' + s.runError);
    $('notice').hidden = !warnings.length;
    $('notice').textContent = warnings.join(' ');
  }

  function renderScenarios() {
    var pane = $('scenarios'); clear(pane);
    model.scenarios.forEach(function (s) {
      var b = item('', s === scenario, function () { select(s); });
      b.appendChild(markEl(s.status));
      var name = el('span', 'grow', s.title); name.title = s.title + ' \\u2013 ' + s.file;
      b.appendChild(name);
      b.appendChild(el('span', 'muted', ms(s.durationMs)));
      pane.appendChild(b);
    });
  }

  function select(next, key) {
    scenario = next;
    var wanted = key || next.failureKey;
    selected = next.rows.filter(function (r) { return r.key === wanted; })[0] || next.rows.filter(function (r) { return r.kind === 'step'; })[0] || null;
    renderScenarios(); renderSteps(); renderDetail();
  }

  function renderSteps() {
    var pane = $('steps'); clear(pane);
    var current;
    scenario.rows.forEach(function (row) {
      var b = item(row.kind === 'call' ? 'step call' : 'step', row === selected, function () { selected = row; renderSteps(); renderDetail(); });
      b.style.paddingLeft = (12 + row.depth * 16) + 'px';
      b.appendChild(markEl(row.status));
      var label = el('span', 'grow', row.label); label.title = row.label;
      b.appendChild(label);
      if (row.requests) b.appendChild(el('span', 'muted', row.requests > 1 ? row.requests + ' calls' : 'HTTP'));
      pane.appendChild(b);
      if (row === selected) current = b;
    });
    if (scenario.truncated) pane.appendChild(el('p', 'empty muted', 'Some steps were not recorded.'));
    if (current) { current.scrollIntoView({ block: 'nearest' }); }
  }

  function table(entries) {
    var t = el('table');
    entries.forEach(function (e) {
      var tr = el('tr'); tr.appendChild(el('td', '', e[0])); tr.appendChild(el('td', '', e[1])); t.appendChild(tr);
    });
    return t;
  }

  function pretty(text) { try { return JSON.stringify(JSON.parse(text), null, 2); } catch (e) { return text; } }

  function bodyBlock(message) {
    var state = message.bodyState;
    var size = message.bodyBytes ? ' (' + message.bodyBytes + ' bytes)' : '';
    if (state === 'empty') return el('p', 'muted', 'Empty body.');
    if (state === 'binary') return el('p', 'muted', 'Binary body' + size + '; not recorded.');
    if (message.body === undefined || message.body === null) return el('p', 'muted', state === 'unavailable' ? 'Body unavailable.' : 'No body recorded.');
    var wrap = el('div');
    wrap.appendChild(el('pre', '', pretty(message.body)));
    if (state === 'truncated') wrap.appendChild(el('p', 'muted', 'Truncated: only the first part of this body' + size + ' was recorded.'));
    return wrap;
  }

  function headersBlock(headers) {
    var names = Object.keys(headers || {});
    var d = el('details'); d.appendChild(el('summary', 'muted', 'Headers (' + names.length + ')'));
    d.appendChild(table(names.map(function (n) { return [n, headers[n]]; })));
    return d;
  }

  function exchangeBlock(exchange, index, total) {
    var wrap = el('div'), q = exchange.request, r = exchange.response;
    wrap.appendChild(el('h2', '', total > 1 ? 'Request ' + (index + 1) + ' of ' + total : 'Request'));
    wrap.appendChild(el('div', 'request-line', q.method + ' ' + q.url));
    if (q.params) wrap.appendChild(table(Object.keys(q.params).map(function (n) { return [n, q.params[n]]; })));
    wrap.appendChild(headersBlock(q.headers));
    if (q.bodyState && q.bodyState !== 'empty') wrap.appendChild(bodyBlock(q));
    wrap.appendChild(el('h2', '', 'Response'));
    if (!r) { wrap.appendChild(el('p', 'muted', 'No response was recorded.')); return wrap; }
    var line = el('div', 'request-line');
    line.appendChild(el('span', 'status ' + (r.status >= 400 ? 'fail' : 'pass'), r.status));
    line.appendChild(document.createTextNode('  ' + ms(r.timeMs)));
    wrap.appendChild(line);
    wrap.appendChild(headersBlock(r.headers));
    wrap.appendChild(bodyBlock(r));
    return wrap;
  }

  /** A failed assertion usually follows the request it checks, so show the latest earlier exchange of the same feature. */
  function previousExchange(row) {
    var index = scenario.rows.indexOf(row);
    for (var i = index - 1; i >= 0; i--) {
      var other = scenario.rows[i];
      if (other.depth === row.depth && other.kind === 'call') return null;
      if (other.depth === row.depth && other.exchanges) return other;
      if (other.depth < row.depth) return null;
    }
    return null;
  }

  function comparisonBlock() {
    var wrap = el('div'), c = scenario.comparison;
    wrap.appendChild(el('h2', '', 'Compared with the last passing run'));
    if (!c) { wrap.appendChild(el('p', 'muted', 'No earlier recording of this scenario passing was found.')); return wrap; }
    wrap.appendChild(el('p', 'muted', 'Passed ' + new Date(c.baselineAt).toLocaleString() + '. A difference is not proof of the cause.'));
    if (!c.exchanges.length) wrap.appendChild(el('p', 'muted', 'Requests and responses match.'));
    c.exchanges.forEach(function (x) {
      var line = el('div', 'request-line'); line.appendChild(openLink(x.file, x.line)); line.appendChild(document.createTextNode('  ' + x.request));
      wrap.appendChild(line);
      if (x.only) wrap.appendChild(el('p', '', x.only === 'after' ? 'This request was not made in the passing run.' : 'The passing run made this request; this run did not.'));
      if (x.differences.length) {
        var t = el('table', 'diff'), head = el('tr');
        ['Field', 'Passing run', 'This run'].forEach(function (h) { head.appendChild(el('th', '', h)); });
        t.appendChild(head);
        x.differences.forEach(function (d) {
          var tr = el('tr', d.volatile ? 'muted' : '');
          tr.appendChild(el('td', '', d.path + (d.volatile ? ' (usually changes)' : '')));
          tr.appendChild(el('td', '', d.before === undefined ? '\u2013' : d.before));
          tr.appendChild(el('td', '', d.after === undefined ? '\u2013' : d.after));
          t.appendChild(tr);
        });
        wrap.appendChild(t);
      }
      x.notComparable.forEach(function (n) { wrap.appendChild(el('p', 'muted', 'Not compared: ' + n + '.')); });
    });
    return wrap;
  }

  function renderDetail() {
    var pane = $('detail'); clear(pane); pane.scrollTop = 0;
    if (scenario.failureMessage) pane.appendChild(el('pre', 'error', scenario.failureMessage));
    if (!selected) { pane.appendChild(el('p', 'empty muted', 'No steps were recorded for this scenario.')); return; }
    var title = el('h2', '', selected.label); title.style.overflowWrap = 'anywhere';
    pane.appendChild(title);
    var where = el('div', 'muted');
    where.appendChild(openLink(selected.file, selected.line));
    where.appendChild(document.createTextNode('  ' + [selected.status, ms(selected.durationMs)].filter(Boolean).join(' \\u00b7 ')));
    pane.appendChild(where);
    if (selected.status === 'failed' && selected.kind === 'step') {
      var actions = el('div', 'actions');
      [['workbench', 'Run to this step in Workbench'], ['debug', 'Debug to this step']].forEach(function (a) {
        var b = el('button', 'action', a[1]); b.type = 'button'; b.title = 'Runs the requests again against your environment';
        b.onclick = function () { vscode.postMessage({ type: 'replay', mode: a[0], scenario: scenario.id, key: selected.key }); };
        actions.appendChild(b);
      });
      pane.appendChild(actions);
    }
    (selected.callChain || []).forEach(function (frame) {
      var line = el('div', 'muted'); line.appendChild(document.createTextNode('called from '));
      line.appendChild(openLink(frame.file, frame.line));
      if (frame.scenario) line.appendChild(document.createTextNode('  ' + frame.scenario));
      pane.appendChild(line);
    });
    if (selected.error) pane.appendChild(el('pre', 'error', selected.error));
    var exchanges = selected.exchanges;
    if (!exchanges && selected.status === 'failed') {
      var earlier = previousExchange(selected);
      if (earlier) {
        var note = el('p', 'muted'); note.appendChild(document.createTextNode('Latest request before this step, from '));
        note.appendChild(openLink(earlier.file, earlier.line));
        pane.appendChild(note); exchanges = earlier.exchanges;
      }
    }
    (exchanges || []).forEach(function (x, i) { pane.appendChild(exchangeBlock(x, i, exchanges.length)); });
    if (selected.exchangesTruncated) pane.appendChild(el('p', 'muted', 'Some requests of this step were not recorded.'));
    if (selected.variables) {
      pane.appendChild(el('h2', '', 'Variables at the failure'));
      var names = Object.keys(selected.variables);
      if (!names.length) pane.appendChild(el('p', 'muted', 'No variables were defined.'));
      names.forEach(function (name) {
        var d = el('details'); var value = selected.variables[name];
        var preview = JSON.stringify(value); if (preview === undefined) preview = String(value);
        d.appendChild(el('summary', '', name + '  ' + (preview.length > 60 ? preview.slice(0, 60) + '\\u2026' : preview)));
        d.appendChild(el('pre', '', JSON.stringify(value, null, 2)));
        pane.appendChild(d);
      });
    }
    if (selected.status === 'failed') pane.appendChild(comparisonBlock());
    pane.appendChild(el('p', 'muted', 'Secret-looking values are masked in recordings.'));
  }

  window.addEventListener('message', function (event) {
    if (!event.data || event.data.type !== 'run') return;
    model = event.data.model;
    renderHeader();
    if (model.scenarios.length) { select(model.scenarios.filter(function (x) { return x.id === event.data.focus; })[0] || model.scenarios[0]); }
    else { scenario = null; clear($('scenarios')); clear($('steps')); clear($('detail')); $('detail').appendChild(el('p', 'empty muted', 'No scenarios were recorded.')); }
  });
  vscode.postMessage({ type: 'ready' });
}());
</script>
</body>
</html>`;
}
