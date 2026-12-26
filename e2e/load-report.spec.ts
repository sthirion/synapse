import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
// Never `live-load.mjs`: importing it starts a run.
import {
  addAnswerErrors,
  buildProblem,
  buildReport,
  checkAnswers,
  classifyLogLine,
  evaluate,
  formatReport,
  outcomeOf,
  percentile,
  RUN_LIMIT_MS,
  runWithTimeLimit,
  setupComplete,
} from './load/load-report.mjs';

const PARTICIPANTS = 500;
const CHANGES = 20;

const CONTEXT = {
  date: '2026-01-02T03:04:05.000Z',
  commit: 'abc1234 plus uncommitted changes',
  machine: { cpu: 'Test CPU', cores: 8, memoryGb: 16, os: 'TestOS 1.0 x64' },
  node: 'v24.0.0',
};

/** 20 change times whose nearest-rank p95 (the 19th) is `p95`. */
function changeTimes(p95: number): number[] {
  return [...new Array<number>(CHANGES - 2).fill(100), p95, p95];
}

/** A finished run that meets every target, with `overrides` applied. */
function measurements(overrides: Record<string, unknown> = {}) {
  return {
    measured: true,
    participants: { joined: PARTICIPANTS, connected: PARTICIPANTS },
    answers: { acknowledged: PARTICIPANTS, stored: PARTICIPANTS },
    answerSpreadMs: 1500,
    ackTimesMs: new Array<number>(PARTICIPANTS).fill(50),
    changeTimesMs: changeTimes(400),
    errors: {} as Record<string, number>,
    ...overrides,
  };
}

/** What 500 participants sent and the rows the server stored for them. */
function answerSet() {
  const sent = Array.from({ length: PARTICIPANTS }, (_, index) => ({
    participantId: `p${index}`,
    option: index % 4,
  }));
  const rows = sent.map((answer, index) => ({ ...answer, submittedAt: 1000 + index }));
  return { sent, rows };
}

test.describe('Load test percentiles @TEST', () => {
  test('nearest rank takes the 10th, 19th and 20th of 20 unsorted values', () => {
    // Given
    const values = Array.from({ length: CHANGES }, (_, index) => CHANGES - index);

    // When
    const ranks = [50, 95, 100].map((percent) => percentile(values, percent));

    // Then
    expect(ranks).toEqual([10, 19, 20]);
    expect(values[0]).toBe(CHANGES);
  });

  test('one value is every percentile and no value is null', () => {
    // Given
    const single = [7];

    // When
    const results = [percentile(single, 50), percentile(single, 95), percentile([], 95)];

    // Then
    expect(results).toEqual([7, 7, null]);
  });
});

test.describe('Load test pass or fail @TEST', () => {
  test('a change p95 of 1000 ms passes', () => {
    // Given
    const run = measurements({ changeTimesMs: changeTimes(1000) });

    // When
    const outcome = evaluate(run);

    // Then
    expect(outcome.passed).toBe(true);
    expect(outcome.results.changeP95).toBe('met');
  });

  test('a change p95 of 1001 ms fails', () => {
    // Given
    const run = measurements({ changeTimesMs: changeTimes(1001) });

    // When
    const outcome = evaluate(run);

    // Then
    expect(outcome.passed).toBe(false);
    expect(outcome.results).toMatchObject({ changeP95: 'missed', overall: 'failed' });
  });

  test('one slow change out of 20 is allowed by the p95', () => {
    // Given
    const run = measurements({
      changeTimesMs: [...new Array<number>(CHANGES - 1).fill(100), 5000],
    });

    // When
    const outcome = evaluate(run);

    // Then
    expect(outcome.passed).toBe(true);
  });

  test('an answer spread of 2000 ms passes', () => {
    // Given
    const run = measurements({ answerSpreadMs: 2000 });

    // When
    const outcome = evaluate(run);

    // Then
    expect(outcome.passed).toBe(true);
    expect(outcome.results.answerSpread).toBe('met');
  });

  test('an answer spread of 2001 ms fails as load too slow', () => {
    // Given
    const run = measurements({ answerSpreadMs: 2001 });

    // When
    const outcome = evaluate(run);

    // Then
    expect(outcome.passed).toBe(false);
    expect(outcome.results).toMatchObject({
      answerSpread: 'load too slow: 2001 ms',
      answers: 'met',
    });
  });

  for (const answers of [
    { acknowledged: PARTICIPANTS - 1, stored: PARTICIPANTS },
    { acknowledged: PARTICIPANTS, stored: PARTICIPANTS - 1 },
  ]) {
    test(`${answers.acknowledged} acked and ${answers.stored} stored answers fail`, () => {
      // Given
      const run = measurements({ answers });

      // When
      const outcome = evaluate(run);

      // Then
      expect(outcome.passed).toBe(false);
      expect(outcome.results.answers).toBe('missed');
    });
  }

  test('an ack p95 of 300 ms meets the design target', () => {
    // Given
    const run = measurements({ ackTimesMs: new Array<number>(PARTICIPANTS).fill(300) });

    // When
    const outcome = evaluate(run);

    // Then
    expect(outcome.results.ackP95).toBe('met');
  });

  test('a missed ack target is shown but does not fail the run', () => {
    // Given
    const run = measurements({
      ackTimesMs: new Array<number>(PARTICIPANTS).fill(301),
      changeTimesMs: changeTimes(1000),
    });

    // When
    const outcome = outcomeOf(CONTEXT, run);

    // Then
    expect(outcome.exitCode).toBe(0);
    expect(outcome.report.results).toMatchObject({ ackP95: 'missed', overall: 'passed' });
  });

  test('a counted error fails the run although every time target is met', () => {
    // Given
    const run = measurements({ errors: { connection_lost: 1 } });

    // When
    const outcome = outcomeOf(CONTEXT, run);

    // Then
    expect(outcome.exitCode).toBe(1);
    expect(outcome.report.results).toMatchObject({ errors: 'missed', changeP95: 'met' });
  });

  test('a missed state fails the run and is named with its change', () => {
    // Given
    const run = measurements({ errors: { 'state_missed (change 7)': 1 } });

    // When
    const { report, exitCode } = outcomeOf(CONTEXT, run);
    const lines = formatReport(report).split('\n');

    // Then
    expect(exitCode).toBe(1);
    expect(report.results).toMatchObject({ changeP95: 'met', errors: 'missed' });
    expect(lines).toContain('  state_missed (change 7): 1');
  });

  test('a run that exceeded the time limit exits non-zero', () => {
    // Given
    const run = measurements({ errors: { time_limit_exceeded: 1 } });

    // When
    const { report, exitCode } = outcomeOf(CONTEXT, run);

    // Then
    expect(exitCode).toBe(1);
    expect(report.results).toMatchObject({ errors: 'missed', overall: 'failed' });
  });

  test('a run without any change time does not pass', () => {
    // Given
    const run = measurements({ changeTimesMs: [], answerSpreadMs: null });

    // When
    const outcome = evaluate(run);

    // Then
    expect(outcome.passed).toBe(false);
    expect(outcome.results).toMatchObject({ changeP95: 'missed', answerSpread: 'not measured' });
  });
});

test.describe('Load test answer check @TEST', () => {
  test('500 matching rows have nothing wrong and give the stored spread', () => {
    // Given
    const { sent, rows } = answerSet();
    const errors: Record<string, number> = {};

    // When
    const checked = checkAnswers(sent, rows);
    addAnswerErrors(errors, checked);

    // Then
    expect(checked).toEqual({
      stored: PARTICIPANTS,
      notStored: 0,
      wrongOption: 0,
      unexpected: 0,
      spreadMs: PARTICIPANTS - 1,
    });
    expect(errors).toEqual({});
  });

  test('missing, changed and unexpected rows are each counted as their own error', () => {
    // Given
    const { sent, rows } = answerSet();
    const first = rows[0]!;
    const stored = [
      { ...first, option: (first.option + 1) % 4 },
      // The second and third participants have no row.
      ...rows.slice(3),
      { participantId: 'stranger', option: 0, submittedAt: first.submittedAt },
    ];
    const errors: Record<string, number> = {};

    // When
    addAnswerErrors(errors, checkAnswers(sent, stored));

    // Then
    expect(errors).toEqual({
      answer_not_stored: 2,
      answer_wrong_option: 1,
      answer_unexpected: 1,
    });
  });

  test('an empty database counts every answer as not stored and has no spread', () => {
    // Given
    const { sent } = answerSet();

    // When
    const checked = checkAnswers(sent, []);

    // Then
    expect(checked).toMatchObject({ stored: 0, notStored: PARTICIPANTS, spreadMs: null });
  });

  test('refused, missing and wrong-option answers are reported by kind and number', () => {
    // Given
    const errors: Record<string, number> = { ack_refused: 3 };

    // When
    addAnswerErrors(errors, { notStored: 1, wrongOption: 2, unexpected: 0 });
    const text = formatReport(buildReport(CONTEXT, measurements({ errors })));

    // Then
    expect(text).toContain('ack_refused: 3');
    expect(text).toContain('answer_not_stored: 1');
    expect(text).toContain('answer_wrong_option: 2');
    expect(text).not.toContain('answer_unexpected');
  });
});

test.describe('Load test setup @TEST', () => {
  const ready = {
    hostConnected: true,
    participants: { joined: PARTICIPANTS, connected: PARTICIPANTS },
    errors: {},
  };

  for (const [name, state, expected] of [
    ['everybody connected', ready, true],
    ['an error count of zero', { ...ready, errors: { join_refused: 0 } }, true],
    ['no host', { ...ready, hostConnected: false }, false],
    ['499 joined', { ...ready, participants: { joined: 499, connected: 500 } }, false],
    ['499 connected', { ...ready, participants: { joined: 500, connected: 499 } }, false],
    ['a counted error', { ...ready, errors: { join_refused: 1 } }, false],
  ] as const) {
    test(`setup with ${name} is ${expected ? 'complete' : 'incomplete'}`, () => {
      // Given
      const input = state;

      // When
      const complete = setupComplete(input);

      // Then
      expect(complete).toBe(expected);
    });
  }

  test('499 of 500 joined fails with the counts and codes and no measurements', () => {
    // Given
    const run = measurements({
      measured: false,
      participants: { joined: 499, connected: 499 },
      errors: { 'join:rate_limited': 1 },
    });

    // When
    const { report, exitCode } = outcomeOf(CONTEXT, run);
    const text = formatReport(report);

    // Then
    expect(exitCode).toBe(1);
    expect(report).toEqual({
      ...CONTEXT,
      participants: { joined: 499, connected: 499 },
      errors: { 'join:rate_limited': 1 },
      results: { setup: 'failed', overall: 'failed' },
    });
    expect(text).toContain('Participants joined: 499, connected: 499 (of 500)');
    expect(text).toContain('join:rate_limited: 1');
    expect(text).not.toMatch(/Slide change|Ack time|Answers acknowledged/);
  });
});

test.describe('Load test report @TEST', () => {
  const PRIVATE = 'private-value';
  const leakyContext = {
    ...CONTEXT,
    hostname: PRIVATE,
    machine: { ...CONTEXT.machine, userName: PRIVATE },
  };
  const leakyRun = () =>
    measurements({
      cookie: PRIVATE,
      participants: { joined: PARTICIPANTS, connected: PARTICIPANTS, token: PRIVATE },
      answers: { acknowledged: PARTICIPANTS, stored: PARTICIPANTS, email: PRIVATE },
    });

  test('a finished run reports only the fields of the story', () => {
    // Given
    const run = leakyRun();

    // When
    const { report } = outcomeOf(leakyContext, run);

    // Then
    expect(report).toEqual({
      ...CONTEXT,
      participants: { joined: PARTICIPANTS, connected: PARTICIPANTS },
      answers: { acknowledged: PARTICIPANTS, stored: PARTICIPANTS },
      answerSpreadMs: 1500,
      ackMs: { p50: 50, p95: 50 },
      changeMs: { p50: 100, p95: 400, max: 400 },
      errors: {},
      results: {
        answers: 'met',
        answerSpread: 'met',
        ackP95: 'met',
        changeP95: 'met',
        errors: 'met',
        overall: 'passed',
      },
    });
  });

  test('the printed report shows every field and nothing else from its input', () => {
    // Given
    const run = leakyRun();

    // When
    const text = formatReport(outcomeOf(leakyContext, run).report);

    // Then
    expect(text.split('\n')).toEqual([
      'Load test report',
      `Date: ${CONTEXT.date}`,
      `Commit: ${CONTEXT.commit}`,
      'Machine: Test CPU, 8 cores, 16 GB, TestOS 1.0 x64',
      'Node: v24.0.0',
      'Participants joined: 500, connected: 500 (of 500)',
      'Answers acknowledged: 500, stored: 500',
      'Answer spread: 1500 ms',
      'Ack time: p50 50.0 ms, p95 50.0 ms (target 300 ms)',
      'Slide change: p50 100.0 ms, p95 400.0 ms, max 400.0 ms',
      'Errors: none',
      'Results:',
      '  500 answers acknowledged and stored: met',
      '  Answer spread at most 2000 ms: met',
      '  Ack p95 at most 300 ms (does not fail the run): met',
      '  Slide change p95 at most 1000 ms: met',
      '  No errors: met',
      '  Overall: passed',
      '',
    ]);
  });
});

test.describe('Load test server log lines @TEST', () => {
  const line = (entry: Record<string, unknown>) => JSON.stringify(entry);

  for (const [name, input, expected] of [
    ['the start line', line({ level: 'info', msg: 'server_started' }), { started: true }],
    ['a warning', line({ level: 'warn', msg: 'slow_request' }), { started: false }],
    ['text that is not JSON', 'listening on port 1', { started: false }],
    [
      'an error line',
      line({ level: 'error', msg: 'response_write_failed' }),
      { started: false, errorKind: 'server_error:response_write_failed' },
    ],
    [
      'an error line without a message',
      line({ level: 'error' }),
      { started: false, errorKind: 'server_error:unknown' },
    ],
    [
      'an error whose message holds a path',
      line({ level: 'error', msg: 'Cannot open C:\\Users\\someone\\synapse.db' }),
      { started: false, errorKind: 'server_error:unknown' },
    ],
  ] as const) {
    test(`classifies ${name}`, () => {
      // Given
      const logLine = input;

      // When
      const classified = classifyLogLine(logLine);

      // Then
      expect(classified).toEqual(expected);
    });
  }
});

test.describe('Load test build check and time limit @TEST', () => {
  const BUILD_OUTPUT = ['apps/server/dist/server.js', 'packages/shared/dist/index.js'];

  function write(root: string, file: string): void {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), '');
  }

  test('a folder without the server build is told to run npm run build', () => {
    // Given
    const root = test.info().outputPath('repository');
    write(root, BUILD_OUTPUT[1]!);

    // When
    const problem = buildProblem(root);

    // Then
    expect(problem).toContain('npm run build');
  });

  test('a folder with both build outputs has no problem', () => {
    // Given
    const root = test.info().outputPath('repository');
    for (const file of BUILD_OUTPUT) write(root, file);

    // When
    const problem = buildProblem(root);

    // Then
    expect(problem).toBeUndefined();
  });

  test('a hanging run is stopped at the limit and exits non-zero', async () => {
    // Given
    let stops = 0;
    const hang = () => new Promise<number>(() => {});

    // When
    const result = await runWithTimeLimit({
      run: hang,
      stop: async () => void (stops += 1),
      limitMs: 20,
    });

    // Then
    expect(result).toEqual({ timedOut: true, exitCode: 1 });
    expect(stops).toBe(1);
  });

  test('a run that finishes in time keeps its exit code and is not stopped', async () => {
    // Given
    let stops = 0;

    // When
    const result = await runWithTimeLimit({
      run: async () => 0,
      stop: async () => void (stops += 1),
    });

    // Then
    expect(result).toEqual({ timedOut: false, exitCode: 0 });
    expect(stops).toBe(0);
  });

  test('the default limit is 5 minutes', () => {
    // Given
    const fiveMinutes = 5 * 60 * 1000;

    // When
    const limit = RUN_LIMIT_MS;

    // Then
    expect(limit).toBe(fiveMinutes);
  });
});
