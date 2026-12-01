import os from 'node:os';
import path from 'node:path';

export function homeDir(env = process.env) {
  return env.CROSSAGENT_HOME || path.join(os.homedir(), '.crossagent');
}

export function stateDir(projectDir) {
  return path.join(projectDir, '.crossagent');
}
