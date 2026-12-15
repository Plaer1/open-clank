import { resolve } from "node:path";
import { build } from "bun";
import { fileURLToPath } from "node:url";

const result = await build({
  entrypoints: [resolve("src/openclank-codemirror.ts")],
  outdir: resolve("../../static/js/copal"),
  naming: { entry: "codemirror.js", chunk: "codemirror-[name]-[hash].[ext]" },
  format: "esm",
  splitting: true,
  minify: true,
  plugins: [{
    name: "shared-editor-packages",
    setup(build) {
      // Extensions from different CodeMirror state instances cannot share an editor.
      build.onResolve({ filter: /^@(codemirror|lezer)\// }, ({ path }) => ({
        path: fileURLToPath(import.meta.resolve(path)),
      }));
    },
  }],
});
if (!result.success) {
  for (const error of result.logs) console.error(error);
  process.exit(1);
}
console.log(`Built ${result.outputs.length} editor modules for Open Clank.`);
