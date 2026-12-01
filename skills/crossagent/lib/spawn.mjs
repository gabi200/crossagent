import { spawn } from 'node:child_process';

const CMD_META = /[()%!^"<>&|]/g;

// Quote one argument for a .cmd/.bat shim run through `cmd /c`. The shim's
// `%*` re-parses the line, so metacharacters are escaped twice.
export function quoteForCmd(arg) {
  let s = String(arg)
    .replace(/(\\*)"/g, '$1$1\\"')
    .replace(/(\\*)$/, '$1$1');
  s = `"${s}"`;
  return s.replace(CMD_META, '^$&').replace(CMD_META, '^$&');
}

export function spawnHarness({ path: file, args = [], cwd, stdin = null, timeoutMs = 0, onSpawn }) {
  return new Promise((resolve, reject) => {
    let cmd = file;
    let argv = args;
    const opts = { cwd, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32' };
    if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(file)) {
      cmd = process.env.ComSpec || 'cmd.exe';
      const line = [`"${file}"`, ...args.map(quoteForCmd)].join(' ');
      argv = ['/d', '/s', '/c', `"${line}"`];
      opts.windowsVerbatimArguments = true;
    }
    const child = spawn(cmd, argv, opts);
    let stdout = '';
    let stderr = '';
    let killed = false;
    let timer = null;
    child.stdout.setEncoding('utf8').on('data', (d) => { stdout += d; });
    child.stderr.setEncoding('utf8').on('data', (d) => { stderr += d; });
    child.stdin.on('error', () => {});
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ stdout, stderr, code, killed });
    });
    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        killed = true;
        if (process.platform === 'win32') {
          spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' });
        } else {
          try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
        }
      }, timeoutMs);
    }
    if (onSpawn) onSpawn(child);
    child.stdin.end(stdin ?? undefined);
  });
}
