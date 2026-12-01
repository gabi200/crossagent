import * as claude from './claude.mjs';
import * as gemini from './gemini.mjs';
import * as agy from './agy.mjs';
import * as codex from './codex.mjs';
import * as opencode from './opencode.mjs';

export const ADAPTERS = { claude, gemini, agy, codex, opencode };

export { TASK_PROMPT } from './common.mjs';
