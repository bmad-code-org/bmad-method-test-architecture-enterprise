/**
 * How an agent command starts on Windows when it is an npm `.cmd` shim (issue #550).
 *
 * `spawn` without a shell starts only `.com` and `.exe` files on Windows and refuses `.cmd`/`.bat` with EINVAL, so an agent
 * CLI installed with `npm install --global` could not start. `windowsLaunch` starts the program an npm `cmd-shim` shim
 * wraps instead, and refuses any other batch file with AGENT_NOT_FOUND, so no argument is parsed by cmd.exe. The guardian
 * reports a synchronous spawn refusal as a spawn error rather than ending without a report.
 *
 * The shim texts below are what npm's `cmd-shim` writes for a bin with a `node` shebang and for a bin with none.
 * The cases that need Windows file lookup run on Windows only; the quality workflow's Windows job runs this file.
 *
 * Usage: node test/test-windows-command.js
 */

'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { windowsLaunch } = require('../cli/lib/windows-command');
const { runAgent } = require('../cli/lib/run-agent');

const WINDOWS = process.platform === 'win32';
const windowsOnly = { skip: WINDOWS ? false : 'needs Windows file lookup' };

const NODE_SHIM = (relative) =>
  [
    '@ECHO off',
    'GOTO start',
    ':find_dp0',
    'SET dp0=%~dp0',
    'EXIT /b',
    ':start',
    'SETLOCAL',
    'CALL :find_dp0',
    '',
    String.raw`IF EXIST "%dp0%\node.exe" (`,
    String.raw`  SET "_prog=%dp0%\node.exe"`,
    ') ELSE (',
    '  SET "_prog=node"',
    '  SET PATHEXT=%PATHEXT:;.JS;=;%',
    ')',
    '',
    `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${relative}" %*`,
    '',
  ].join('\r\n');

const NATIVE_SHIM = (relative) =>
  [
    '@ECHO off',
    'GOTO start',
    ':find_dp0',
    'SET dp0=%~dp0',
    'EXIT /b',
    ':start',
    'SETLOCAL',
    'CALL :find_dp0',
    `"%dp0%\\${relative}"   %*`,
    '',
  ].join('\r\n');

/** What cmd-shim 9 (npm 12) writes for a `node` shebang: PATHEXT is trimmed on the last line, not in the ELSE branch. */
const NODE_SHIM_V9 = (relative) =>
  [
    '@ECHO off',
    'GOTO start',
    ':find_dp0',
    'SET dp0=%~dp0',
    'EXIT /b',
    ':start',
    'SETLOCAL',
    'CALL :find_dp0',
    '',
    String.raw`IF EXIST "%dp0%\node.exe" (`,
    String.raw`  SET "_prog=%dp0%\node.exe"`,
    ') ELSE (',
    '  SET "_prog=node"',
    ')',
    '',
    `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & set PATHEXT=%PATHEXT:;.JS;=;% & "%_prog%"  "%dp0%\\${relative}" %*`,
    '',
  ].join('\r\n');

/** A fresh directory with `bin/` (the shims) and `pkg/` (what they run), removed after the test. */
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tea-windows-command-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bin = path.join(root, 'bin');
  const pkg = path.join(root, 'pkg');
  fs.mkdirSync(bin);
  fs.mkdirSync(pkg);
  const script = path.join(pkg, 'cli.js');
  fs.writeFileSync(script, 'process.stdout.write(JSON.stringify(process.argv.slice(2)));\n');
  return { root, bin, pkg, script };
}

test('off Windows the command and arguments are returned unchanged', () => {
  assert.deepEqual(windowsLaunch('codex', ['exec'], { platform: 'linux', searchPath: '/nowhere' }), { command: 'codex', args: ['exec'] });
});

test('an npm node shim found by its bare name starts node on the script it wraps', windowsOnly, (t) => {
  const { bin, script } = fixture(t);
  fs.writeFileSync(path.join(bin, 'agent.cmd'), NODE_SHIM(String.raw`..\pkg\cli.js`));
  const launch = windowsLaunch('agent', ['exec', '-'], { searchPath: bin, cwd: os.tmpdir(), execPath: String.raw`C:\node\node.exe` });
  assert.deepEqual(launch, { command: String.raw`C:\node\node.exe`, args: [script, 'exec', '-'] });
});

test('an npm node shim named with its extension or by path resolves the same way', windowsOnly, (t) => {
  const { bin, script } = fixture(t);
  const shim = path.join(bin, 'agent.cmd');
  fs.writeFileSync(shim, NODE_SHIM(String.raw`..\pkg\cli.js`));
  for (const command of ['agent.cmd', shim]) {
    assert.deepEqual(windowsLaunch(command, [], { searchPath: bin, cwd: os.tmpdir(), execPath: 'node.exe' }), {
      command: 'node.exe',
      args: [script],
    });
  }
});

test('the node.exe beside an npm node shim is preferred, as the shim itself does', windowsOnly, (t) => {
  const { bin } = fixture(t);
  fs.writeFileSync(path.join(bin, 'agent.cmd'), NODE_SHIM(String.raw`..\pkg\cli.js`));
  fs.writeFileSync(path.join(bin, 'node.exe'), '');
  assert.equal(windowsLaunch('agent', [], { searchPath: bin, cwd: os.tmpdir() }).command, path.join(bin, 'node.exe'));
});

test('an npm shim for a native bin starts the executable directly', windowsOnly, (t) => {
  const { bin, pkg } = fixture(t);
  const program = path.join(pkg, 'tool.exe');
  fs.writeFileSync(program, '');
  fs.writeFileSync(path.join(bin, 'tool.cmd'), NATIVE_SHIM(String.raw`..\pkg\tool.exe`));
  assert.deepEqual(windowsLaunch('tool', ['--version'], { searchPath: bin, cwd: os.tmpdir() }), { command: program, args: ['--version'] });
});

test('a command spawn can already start is left alone, even beside a shim of the same name', windowsOnly, (t) => {
  const { bin } = fixture(t);
  fs.writeFileSync(path.join(bin, 'agent.exe'), '');
  fs.writeFileSync(path.join(bin, 'agent.cmd'), NODE_SHIM(String.raw`..\pkg\cli.js`));
  assert.deepEqual(windowsLaunch('agent', ['x'], { searchPath: bin, cwd: os.tmpdir() }), { command: 'agent', args: ['x'] });
  assert.deepEqual(windowsLaunch('missing', ['x'], { searchPath: bin, cwd: os.tmpdir() }), { command: 'missing', args: ['x'] });
});

test('a batch file npm did not write, or whose target is gone, is refused before anything starts', windowsOnly, (t) => {
  const { bin } = fixture(t);
  fs.writeFileSync(path.join(bin, 'hand.cmd'), '@echo off\r\nnode "%~dp0\\..\\pkg\\cli.js" %*\r\n');
  fs.writeFileSync(path.join(bin, 'gone.cmd'), NODE_SHIM(String.raw`..\pkg\missing.js`));
  fs.writeFileSync(path.join(bin, 'flagged.cmd'), NODE_SHIM(String.raw`..\pkg\cli.js`).replace('"%_prog%"  "', '"%_prog%" --inspect "'));
  for (const [command, reason] of [
    ['hand', /that npm did not generate/],
    ['hand.cmd', /that npm did not generate/],
    ['gone', /whose script .*missing\.js does not exist/],
    ['flagged', /not one npm writes/],
  ]) {
    assert.throws(
      () => windowsLaunch(command, [], { searchPath: bin, cwd: os.tmpdir() }),
      (error) => error.code === 'AGENT_NOT_FOUND' && reason.test(error.message) && /without cmd\.exe/.test(error.message),
      command,
    );
  }
});

test('an agent behind an npm shim runs, and arguments cmd.exe would parse arrive verbatim', windowsOnly, (t) => {
  const { bin } = fixture(t);
  fs.writeFileSync(path.join(bin, 'agent.cmd'), NODE_SHIM(String.raw`..\pkg\cli.js`));
  const tricky = ['a b', '%PATH%', 'x&echo injected', '"quoted"', '^|<>', ''];
  const result = runAgent('prompt', {
    agent: 'custom',
    agentCommand: 'agent',
    agentArgs: tricky,
    cwd: os.tmpdir(),
    sourceEnv: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` },
    timeout: 60_000,
  });
  assert.deepEqual(JSON.parse(result.stdout ?? result), tricky);
});

test('the guardian reports a batch file spawn refuses as a spawn error, not a silent end', windowsOnly, (t) => {
  const { bin } = fixture(t);
  const batch = path.join(bin, 'plain.bat');
  fs.writeFileSync(batch, '@echo off\r\n');
  const supervisor = path.join(__dirname, '..', 'cli', 'lib', 'agent-supervisor.js');
  const result = spawnSync(process.execPath, [supervisor, String(process.pid), '60000', batch], {
    stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
    encoding: 'utf8',
    timeout: 120_000,
  });
  const report = JSON.parse(result.output[3]);
  assert.equal(report.spawnError?.code, 'EINVAL', JSON.stringify(report));
});

test('a cmd-shim 9 node shim, which trims PATHEXT on its last line, resolves like the older format', windowsOnly, (t) => {
  const { bin, script } = fixture(t);
  fs.writeFileSync(path.join(bin, 'agent.cmd'), NODE_SHIM_V9(String.raw`..\pkg\cli.js`));
  assert.deepEqual(windowsLaunch('agent', ['exec'], { searchPath: bin, cwd: os.tmpdir(), execPath: 'node.exe' }), {
    command: 'node.exe',
    args: [script, 'exec'],
  });
});

test('a node shim with no node.exe beside it runs the first node.exe on PATH, never one in the working directory', windowsOnly, (t) => {
  const { root, bin } = fixture(t);
  const onPath = path.join(root, 'node-on-path');
  const checkout = path.join(root, 'checkout');
  fs.mkdirSync(onPath);
  fs.mkdirSync(checkout);
  fs.writeFileSync(path.join(onPath, 'node.exe'), '');
  fs.writeFileSync(path.join(checkout, 'node.exe'), '');
  fs.writeFileSync(path.join(bin, 'agent.cmd'), NODE_SHIM_V9(String.raw`..\pkg\cli.js`));
  const searchPath = [bin, onPath].join(path.delimiter);
  assert.equal(windowsLaunch('agent', [], { searchPath, cwd: checkout, execPath: 'tea-node.exe' }).command, path.join(onPath, 'node.exe'));
  assert.equal(windowsLaunch('agent', [], { searchPath: bin, cwd: checkout, execPath: 'tea-node.exe' }).command, 'tea-node.exe');
});

test('a shim that sets variables for its program is refused, since starting the program directly would drop them', windowsOnly, (t) => {
  const { bin } = fixture(t);
  fs.writeFileSync(
    path.join(bin, 'agent.cmd'),
    NODE_SHIM_V9(String.raw`..\pkg\cli.js`).replace(
      'CALL :find_dp0\r\n',
      'CALL :find_dp0\r\n@SET NODE_OPTIONS=--max-old-space-size=4096\r\n',
    ),
  );
  assert.throws(
    () => windowsLaunch('agent', [], { searchPath: bin, cwd: os.tmpdir() }),
    (error) => error.code === 'AGENT_NOT_FOUND' && /sets environment variables/.test(error.message),
  );
});

test("a framework probe that is a refused batch file is recorded as that probe's fault, as a failed spawn was", windowsOnly, async (t) => {
  const { root } = fixture(t);
  const { observeFrameworks } = require('../cli/lib/evaluate/command-evaluator');
  fs.mkdirSync(path.join(root, 'evaluator'));
  fs.writeFileSync(path.join(root, 'evaluator', 'probe.cmd'), '@echo off\r\necho {}\r\n');
  const scratch = [];
  const entries = await observeFrameworks({
    folder: root,
    evaluator: { timeoutMs: 60_000 },
    frameworks: [{ package: 'demo', probe: { command: 'evaluator/probe.cmd', args: [] } }],
    scratch,
  });
  assert.equal(entries.length, 1);
  assert.equal(entries[0].observed, null);
  assert.match(entries[0].fault, /^the version probe of demo \(evaluator\/probe\.cmd\) could not start: .*that npm did not generate/);
});
