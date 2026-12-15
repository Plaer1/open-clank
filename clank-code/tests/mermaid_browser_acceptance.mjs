import assert from 'node:assert/strict';
import test from 'node:test';
import { withCopalBrowser } from './helpers/copal_browser_fixture.mjs';

test('Markdown lazily renders nested Mermaid diagrams and subsequent messages', async () => {
  const page = '<!doctype html><main id="diagram"></main>';
  await withCopalBrowser({ page }, async ({ evaluate }) => {
    await evaluate(`(async () => {
      const { mdToHtml, renderMermaid } = await import('/static/js/markdown.js');
      window.draw = async source => {
        const target = document.getElementById('diagram');
        target.innerHTML = mdToHtml(source);
        await renderMermaid(target);
        return target.querySelector('pre.mermaid svg')?.textContent || '';
      };
    })()`);
    await evaluate("draw('Plain text')");
    const rendererLoads = "performance.getEntriesByType('resource').filter(r => new URL(r.name).pathname.endsWith('/document-bundles/diagrams.js')).length";
    assert.equal(await evaluate(rendererLoads), 0);
    for (const [source, label] of [
      ['stateDiagram-v2\nstate Kitchen {\nstate Cooking {\n [*] --> Heating\n}\n}', 'Heating'],
      ['classDiagram\nnamespace Pantry {\n class Ingredient\n}', 'Ingredient'],
      ['flowchart LR\nRead --> Save', 'Save'],
    ]) {
      const markdown = ['```mermaid', source, '```'].join('\n');
      const text = await evaluate(`draw(${JSON.stringify(markdown)})`);
      assert(text.includes(label), `Missing diagram label: ${label}`);
    }
    assert.equal(await evaluate(rendererLoads), 1);
  });
});
