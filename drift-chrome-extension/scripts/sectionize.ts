// Turn a markdown file into a JSON array of token-budgeted sections.
//
//   bun run scripts/sectionize.ts "<input.md>" [maxTokens] [output.json]
//
// Defaults: maxTokens=500; output = "<input>.sections.json" beside the input.
// Prints a size summary so you can eyeball the packing. Pure Node/Bun — the same
// MarkdownSectioner the extension uses (see src/core/markdownSections.ts).
import { readFileSync, writeFileSync } from 'node:fs';
import { MarkdownSectioner, DEFAULT_SECTION_TOKENS } from '../src/core/markdownSections';

const input = process.argv[2];
if (!input) {
  console.error('usage: bun run scripts/sectionize.ts "<input.md>" [maxTokens] [output.json]');
  process.exit(1);
}
const maxTokens = Number(process.argv[3]) || DEFAULT_SECTION_TOKENS;
const output = process.argv[4] || input.replace(/\.md$/i, '') + '.sections.json';

const md = readFileSync(input, 'utf8');
const sectioner = new MarkdownSectioner({ maxTokens });
const sections = sectioner.split(md);
writeFileSync(output, sectioner.toJSON(md) + '\n', 'utf8');

const toks = sections.map((s) => s.tokens);
const sum = toks.reduce((a, b) => a + b, 0);
console.log(`input        : ${input}`);
console.log(`budget       : ${maxTokens} tokens/section`);
console.log(`sections     : ${sections.length}`);
console.log(`tokens       : total ${sum} · min ${Math.min(...toks)} · max ${Math.max(...toks)} · avg ${Math.round(sum / sections.length)}`);
console.log(`over budget  : ${toks.filter((t) => t > maxTokens).length}`);
console.log(`output       : ${output}`);
console.log('\nfirst sections:');
for (const s of sections.slice(0, 6)) {
  const path = s.headingPath.join(' › ') || s.title || '(preamble)';
  const extra = s.headings.length > 1 ? `  +${s.headings.length - 1} more heading(s)` : '';
  console.log(`  [${String(s.index).padStart(2)}] ${String(s.tokens).padStart(3)}t  L${s.startLine}-${s.endLine}  ${path}${extra}`);
}
