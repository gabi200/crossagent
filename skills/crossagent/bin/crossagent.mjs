#!/usr/bin/env node
const major = Number(process.versions.node.split('.')[0]);
if (major < 20) {
  process.stderr.write('crossagent needs Node.js 20 or newer\n');
  process.exit(1);
}
const { main } = await import('../lib/cli.mjs');
process.exitCode = await main(process.argv.slice(2));
