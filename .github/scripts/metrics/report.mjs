// The math and fixed text layout of `gate-log.mjs report`. Pure: records in, numbers and text out.
// A gate is one gated phase of one run; its reviewers share the attempt counter.

import { TOKEN_KEYS } from '../adlc-lib/usage.mjs';

// ci-fix only happens in --auto runs, so the report leaves it out until there is one.
export const PHASES = ['requirements', 'implementation', 'tests', 'ci-fix'];

const percent = (part, whole) => (whole === 0 ? '-' : `${Math.round((100 * part) / whole)}%`);
const mean = (values) => (values.length === 0 ? '-' : (values.reduce((a, b) => a + b, 0) / values.length).toFixed(1));

function groupBy(items, key) {
  const groups = new Map();
  for (const item of items) {
    const k = key(item);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(item);
  }
  return groups;
}

const family = (model) => (model ? (/^(opus|sonnet|haiku|claude)/i.test(model) ? 'Claude' : model.split(/[ -]/)[0]) : null);

function buildGates(records) {
  const escalations = records.filter((r) => r.type === 'escalation');
  const runs = new Map(records.filter((r) => r.type === 'run').map((r) => [r.run, r]));
  return [...groupBy(records.filter((r) => r.type === 'verdict'), (r) => `${r.run}|${r.phase}`).values()].map((verdicts) => {
    const { run, phase } = verdicts[0];
    const attempts = Math.max(...verdicts.map((v) => v.attempt));
    const approvedAt = (attempt) => {
      const at = verdicts.filter((v) => v.attempt === attempt);
      return at.length > 0 && at.every((v) => v.verdict === 'APPROVE');
    };
    const escalated = escalations.filter((e) => e.run === run && e.phase === phase);
    return {
      phase, verdicts, attempts, escalated,
      models: runs.get(run)?.models ?? {},
      firstPass: approvedAt(1),
      open: !approvedAt(attempts) && escalated.length === 0,
    };
  });
}

function rates(gates) {
  return {
    gates: gates.length,
    firstPass: gates.filter((g) => g.firstPass).length,
    retried: gates.filter((g) => g.attempts > 1).length,
    meanAttempts: mean(gates.map((g) => g.attempts)),
    escalated: gates.filter((g) => g.escalated.length > 0).length,
  };
}

// A retry reviews the same tests again, so each run, phase and reviewer counts once: the highest attempt
// with test counts, and of a repeated attempt the record logged last.
function latestTestCounts(verdicts) {
  const counted = verdicts.filter((v) => v.tests !== undefined).sort((a, b) => a.attempt - b.attempt);
  return [...new Map(counted.map((v) => [`${v.run}|${v.phase}|${v.reviewer}`, v])).values()];
}

const tally = (records, key) =>Object.fromEntries([...groupBy(records, key)].map(([k, v]) => [k, v.length]));

/** Token totals per agent and per story over every attempt, or null without any token data. */
function summarizeTokens(records) {
  const used = records.filter((r) => (r.type === 'delegation' || r.type === 'orchestrator') && r.tokens);
  if (used.length === 0) return null;
  const sumBy = (name, key) => [...groupBy(used, key)].map(([value, group]) => ({
    [name]: value,
    ...Object.fromEntries(TOKEN_KEYS.map((k) => [k, group.flatMap((r) => r.tokens).reduce((n, t) => n + t[k], 0)])),
  }));
  const delegations = records.filter((r) => r.type === 'delegation');
  return {
    byAgent: sumBy('agent', (r) => (r.type === 'orchestrator' ? 'orchestrator' : r.agent)),
    byStory: sumBy('story', (r) => r.story),
    delegations: { withTokens: delegations.filter((d) => d.tokens).length, total: delegations.length },
  };
}

/** Every number the report prints, from all records (`since` filters by each record's date). */
export function summarize(records, { since } = {}) {
  const inRange = since ? records.filter((r) => r.ts.slice(0, 10) >= since) : records;
  // Runs are kept whole for their models, even when they started before `since`.
  const all = buildGates([...inRange.filter((r) => r.type !== 'run'), ...records.filter((r) => r.type === 'run')]);
  const gates = all.filter((g) => !g.open);
  const verdicts = gates.flatMap((g) => g.verdicts);

  const byReviewer = [...groupBy(verdicts.filter((v) => v.attempt === 1), (v) => v.reviewer)]
    .map(([reviewer, v]) => ({ reviewer, approved: v.filter((x) => x.verdict === 'APPROVE').length, total: v.length }));

  const byModel = [];
  const families = { same: [], cross: [] };
  for (const gate of gates) {
    const first = gate.verdicts.filter((v) => v.attempt === 1);
    const producers = [...new Set(first.flatMap((v) => v.producer))];
    const model = gate.models[producers[0]];
    if (model) byModel.push({ phase: gate.phase, model, firstPass: gate.firstPass });
    const produced = producers.map((p) => family(gate.models[p])).filter(Boolean);
    const reviewing = first.map((v) => family(gate.models[v.reviewer])).filter(Boolean);
    if (produced.length === 0 || reviewing.length === 0) continue;
    families[reviewing.every((r) => !produced.includes(r)) ? 'cross' : 'same'].push(gate);
  }

  const checkpoints = inRange.filter((r) => r.type === 'checkpoint');
  const prompts = checkpoints.filter((c) => c.number === 1 && c.decision !== 'not-needed');
  const reviewedStories = new Set(checkpoints.filter((c) => c.number === 1).map((c) => c.story));
  const tested = latestTestCounts(verdicts);
  const tokens = summarizeTokens(inRange);

  return {
    ...(tokens && { tokens }),
    since: since ?? null,
    runs: new Set(all.flatMap((g) => g.verdicts.map((v) => v.run))).size,
    open: all.length - gates.length,
    phases: Object.fromEntries([...PHASES.map((p) => [p, rates(gates.filter((g) => g.phase === p))]), ['all', rates(gates)]]),
    byReviewer,
    byModel: [...groupBy(byModel, (m) => `${m.model} (${m.phase})`)]
      .map(([name, v]) => ({ name, firstPass: v.filter((x) => x.firstPass).length, total: v.length })),
    families: Object.fromEntries(Object.entries(families).map(([k, v]) => [k, {
      firstPass: v.filter((g) => g.firstPass).length, total: v.length, phases: [...new Set(v.map((g) => g.phase))],
    }])),
    escalations: {
      reasons: tally(gates.flatMap((g) => g.escalated), (e) => e.reason),
      decisions: tally(gates.flatMap((g) => g.escalated), (e) => e.decision),
    },
    highConfidence: Object.fromEntries(PHASES.map((p) => {
      const first = verdicts.filter((v) => v.phase === p && v.attempt === 1);
      return [p, { high: first.filter((v) => v.confidence === 'HIGH').length, total: first.length }];
    })),
    tests: Object.fromEntries(['implementation', 'tests'].map((p) => {
      const rows = tested.filter((v) => v.phase === p);
      return [p, { reviewed: rows.reduce((n, v) => n + v.tests, 0), trivial: rows.reduce((n, v) => n + v.trivial, 0) }];
    })),
    human: {
      prompts: prompts.length,
      changed: prompts.filter((c) => c.decision === 'changed' || c.decision === 'refine').length,
      reworded: inRange.filter((r) => r.type === 'event' && r.kind === 'ac-reworded').length,
      scopeAsked: checkpoints.filter((c) => c.number === 2).length,
      stories: reviewedStories.size,
      refinementNeeded: new Set(prompts.map((c) => c.story)).size,
    },
    events: tally(inRange.filter((r) => r.type === 'event' && r.kind !== 'ac-reworded'),
      (e) => [e.kind, e.agent ?? e.suite ?? e.script ?? e.reason, e.exit === undefined ? null : `exit ${e.exit}`].filter(Boolean).join(' ')),
    delegations: [...groupBy(inRange.filter((r) => r.type === 'delegation'), (d) => d.agent)]
      .map(([agent, d]) => ({
        agent, count: d.length, meanMinutes: mean(d.map((x) => x.minutes)),
      })),
  };
}

const list = (object) => Object.entries(object).map(([k, v]) => `${k} ${v}`).join(', ');

function tokenLines({ byAgent, byStory, delegations }) {
  const table = (title, name, rows) => [
    `${title.padEnd(20)}${['input', 'output', 'cache read', 'cache write'].map((h) => h.padStart(13)).join('')}`,
    ...rows.map((r) => `${String(r[name]).padEnd(20)}${TOKEN_KEYS.map((k) => String(r[k]).padStart(13)).join('')}`),
  ];
  return ['', `Tokens (${delegations.withTokens} of ${delegations.total} delegations have token data)`,
    ...table('agent', 'agent', byAgent), '', ...table('story', 'story', byStory)];
}

export function renderReport(s) {
  const { all } = s.phases;
  const lines = [`Gate metrics - ${s.runs} runs, ${all.gates} gates (${s.open} open)${s.since ? `, since ${s.since}` : ''}`];
  if (all.gates === 0 && s.delegations.length === 0 && Object.keys(s.events).length === 0 && !s.tokens) return lines.join('\n');

  const row = (name, cells) => `${name.padEnd(16)}${cells.map((c, i) => String(c).padStart([5, 12, 7, 11, 11][i])).join('')}`;
  lines.push('', row('', ['gates', 'first-pass', 'retry', 'mean att.', 'escalated']));
  for (const [name, r] of Object.entries(s.phases)) {
    if (name === 'ci-fix' && r.gates === 0) continue;
    lines.push(row(name, [r.gates, percent(r.firstPass, r.gates), percent(r.retried, r.gates), r.meanAttempts, percent(r.escalated, r.gates)]));
  }
  lines.push('');
  if (s.byReviewer.length) lines.push(`By reviewer (first-pass): ${s.byReviewer.map((r) => `${r.reviewer} ${percent(r.approved, r.total)}`).join(' | ')}`);
  if (s.byModel.length) lines.push(`By author model (first-pass): ${s.byModel.map((m) => `${m.name} ${percent(m.firstPass, m.total)} (${m.total})`).join(' | ')}`);
  const { same, cross } = s.families;
  if (same.total + cross.total > 0) {
    lines.push(`By family (author -> reviewer, first-pass): same family ${percent(same.firstPass, same.total)} (${same.total}) | cross family ${percent(cross.firstPass, cross.total)} (${cross.total})`);
    for (const [name, f] of [['same', same], ['cross', cross]]) {
      if (f.phases.length === 1 && same.total && cross.total) lines.push(`  note: all ${name}-family gates are ${f.phases[0]}, so this also compares phases`);
    }
  }
  if (Object.keys(s.escalations.reasons).length) lines.push(`Escalations: ${list(s.escalations.reasons)} | decisions: ${list(s.escalations.decisions)}`);
  lines.push(`Confidence HIGH at attempt 1: ${PHASES.filter((p) => p !== 'ci-fix' || s.highConfidence[p].total > 0)
    .map((p) => `${p} ${percent(s.highConfidence[p].high, s.highConfidence[p].total)}`).join(' | ')}`);
  const tests = Object.entries(s.tests).filter(([, t]) => t.reviewed > 0)
    .map(([p, t]) => `${p === 'tests' ? 'integration/E2E' : 'unit'} ${percent(t.reviewed - t.trivial, t.reviewed)} of ${t.reviewed}`);
  if (tests.length) lines.push(`Tests with a business-logic assertion: ${tests.join(' | ')}`);
  lines.push('', `Requirements: human changed AC at Checkpoint 1 ${s.human.changed}/${s.human.prompts} | AC reworded after the gate ${s.human.reworded} | scope asked ${s.human.scopeAsked}`);
  lines.push(`Incoming stories: refinement needed ${s.human.refinementNeeded}/${s.human.stories}`);
  if (s.delegations.length) {
    lines.push('', `Delegations (mean minutes): ${s.delegations.map((d) => `${d.agent} ${d.meanMinutes}m x${d.count}`).join(' | ')}`);
  }
  if (Object.keys(s.events).length) lines.push(`@story events: ${list(s.events)}`);
  if (s.tokens) lines.push(...tokenLines(s.tokens));
  return lines.join('\n');
}
