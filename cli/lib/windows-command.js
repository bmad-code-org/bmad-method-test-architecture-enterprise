'use strict';

/**
 * How an agent command starts on Windows when `spawn` cannot start it as named.
 *
 * Node's `spawn` without a shell resolves a bare name to a `.com` or `.exe` file only, and refuses a `.cmd` or `.bat` file
 * with `EINVAL` (CVE-2024-27980). `npm install --global` gives every package bin a `.cmd` shim, so an agent CLI installed
 * with npm (`codex.cmd`, `claude.cmd`) cannot start. Starting the shim through `cmd.exe` would parse every argument as
 * batch syntax, and an adapter that carries the prompt on argv would put text a pull request controls in that command
 * line, so no argument goes through `cmd.exe` here. A shim npm's `cmd-shim` generated names the program it runs; that
 * program starts directly instead: `node <script>` for a JavaScript bin, or the bin itself for an `.exe`. Any other
 * batch file is refused before anything starts.
 */

const fs = require('node:fs');
const path = require('node:path');

/** The extensions `spawn` starts on Windows. */
const SPAWNABLE = ['.com', '.exe'];
/** The batch extensions, in the default PATHEXT order. */
const BATCH = new Set(['.bat', '.cmd']);
/** The first two lines of every shim `cmd-shim` writes. */
const SHIM_HEADER = /^@ECHO off\r?\nGOTO start\r?\n/;
/**
 * The last line of a `cmd-shim` shim for a bin whose shebang names `node` with no arguments. cmd-shim 9 trims `.JS` from
 * PATHEXT on this line (`set PATHEXT=... &`); earlier versions do it in the shim's ELSE branch.
 */
const NODE_SHIM_LAST_LINE =
  /^endLocal & goto #_undefined_# 2>NUL \|\| title %COMSPEC% & (?:set PATHEXT=%PATHEXT:;\.JS;=;% & )?"%_prog%" {2}"%dp0%\\([^"%]+)" %\*$/;
/** The interpreter choice in such a shim: the `node.exe` beside it, else `node`. */
const NODE_PROGRAM = /^\s*SET "_prog=node"\s*$/m;
/**
 * A `SET` the shim makes beyond the ones every shim makes: a shebang's variable assignment (`#!/usr/bin/env A=b node`).
 * Starting the program directly would drop it, so such a shim is refused.
 */
const EXTRA_SET = /^\s*@?SET\s+(?!dp0=%~dp0\s*$|"_prog=|PATHEXT=%PATHEXT:;\.JS;=;%\s*$)/im;
/** The last line of a `cmd-shim` shim for a bin with no shebang, which the shim runs itself. */
const NATIVE_SHIM_LAST_LINE = /^"%dp0%\\([^"%]+\.exe)" +%\*$/i;

/** An error for a command that resolves to a batch file this module cannot start without `cmd.exe`. */
function unsupportedShim(command, file, reason) {
  const error = new Error(
    `command "${command}" resolves to ${file}, a batch file ${reason}; Windows cannot start a batch file without cmd.exe, which TEA does not pass arguments through. Install the program's native executable, or start the program the batch file runs directly: for an agent, --agent custom --agent-cmd node --agent-arg <script> (--agent-cmd alone keeps the built-in agent's own arguments)`,
  );
  error.code = 'AGENT_NOT_FOUND';
  return error;
}

function isFile(candidate) {
  try {
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
}

/**
 * The directories `spawn` searches for `command` on Windows: the command's own directory when it names a path, otherwise
 * the working directory and then each `PATH` entry, as libuv does.
 */
function searchDirectories(command, searchPath, cwd) {
  if (/[\\/]/.test(command)) return [path.resolve(cwd, path.dirname(command))];
  return [
    cwd,
    ...String(searchPath ?? '')
      .split(path.delimiter)
      .filter(Boolean),
  ].map((directory) => path.resolve(cwd, directory));
}

/**
 * The `node.exe` an npm node shim in `directory` runs: the one beside the shim, else the first on the child's `PATH`, as the
 * shim's `node` resolves, else the Node running TEA. The working directory is not searched, unlike cmd.exe, so a checkout
 * under review cannot plant the interpreter an agent runs under.
 */
function shimNode(directory, searchPath, execPath) {
  const besideShim = path.join(directory, 'node.exe');
  if (isFile(besideShim)) return besideShim;
  for (const entry of String(searchPath ?? '').split(path.delimiter)) {
    if (entry === '' || !path.isAbsolute(entry)) continue;
    const candidate = path.join(entry, 'node.exe');
    if (isFile(candidate)) return candidate;
  }
  return execPath;
}

/**
 * The program a `cmd-shim` shim at `file` runs, as `{ command, args }` with the shim's own argument list still to follow,
 * or an error saying why the file is not such a shim.
 */
function shimTarget(command, file, { searchPath, execPath }) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    return unsupportedShim(command, file, `that could not be read (${error.code ?? error.message})`);
  }
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== '');
  const last = lines.at(-1) ?? '';
  const directory = path.dirname(file);
  if (!SHIM_HEADER.test(text)) return unsupportedShim(command, file, 'that npm did not generate');
  if (EXTRA_SET.test(text)) return unsupportedShim(command, file, 'that sets environment variables for the program it runs');
  const node = NODE_SHIM_LAST_LINE.exec(last);
  if (node !== null && NODE_PROGRAM.test(text)) {
    const script = path.resolve(directory, node[1]);
    if (!isFile(script)) return unsupportedShim(command, file, `whose script ${script} does not exist`);
    return { command: shimNode(directory, searchPath, execPath), args: [script] };
  }
  const native = NATIVE_SHIM_LAST_LINE.exec(last);
  if (native !== null) {
    const program = path.resolve(directory, native[1]);
    if (!isFile(program)) return unsupportedShim(command, file, `whose program ${program} does not exist`);
    return { command: program, args: [] };
  }
  return unsupportedShim(command, file, 'whose command line is not one npm writes for a node script or an executable');
}

/**
 * `command` and `args` as `spawn` can start them on `platform`. Off Windows, and on Windows when `spawn` finds a `.com` or
 * `.exe` for `command`, they are returned unchanged. When the first match is a `.bat` or `.cmd` file that npm's `cmd-shim`
 * wrote, the program it wraps starts in its place with the same arguments.
 *
 * @param {string} command
 * @param {string[]} args
 * @param {{ searchPath?: string, cwd?: string, platform?: string, pathExt?: string, execPath?: string }} [options]
 * @returns {{ command: string, args: string[] }}
 * @throws {Error} AGENT_NOT_FOUND for a batch file that is not an npm shim (no program TEA can start)
 */
function windowsLaunch(
  command,
  args,
  { searchPath, cwd = process.cwd(), platform = process.platform, pathExt = process.env.PATHEXT, execPath = process.execPath } = {},
) {
  if (platform !== 'win32') return { command, args };
  const extension = path.extname(command).toLowerCase();
  const directories = searchDirectories(command, searchPath, cwd);
  const base = path.basename(command);
  if (!BATCH.has(extension)) {
    const spawnable = SPAWNABLE.includes(extension) ? [''] : SPAWNABLE;
    const found = directories.some((directory) => spawnable.some((suffix) => isFile(path.join(directory, `${base}${suffix}`))));
    if (found) return { command, args };
  }
  const batchOrder = String(pathExt || '.COM;.EXE;.BAT;.CMD')
    .split(';')
    .map((entry) => entry.toLowerCase())
    .filter((entry) => BATCH.has(entry));
  const suffixes = BATCH.has(extension) ? [''] : batchOrder;
  for (const directory of directories) {
    for (const suffix of suffixes) {
      const file = path.join(directory, `${base}${suffix}`);
      if (!isFile(file)) continue;
      const target = shimTarget(command, file, { searchPath, execPath });
      if (target instanceof Error) throw target;
      return { command: target.command, args: [...target.args, ...args] };
    }
  }
  // Nothing to rewrite: the spawn reports the missing command as ENOENT.
  return { command, args };
}

module.exports = { windowsLaunch };
