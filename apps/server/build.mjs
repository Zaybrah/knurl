// Bundles the server and the workspace packages it uses into dist/main.js.
// Third-party packages stay external and are installed next to it.
import { build } from "esbuild";

await build({
  entryPoints: ["src/main.ts"],
  outfile: "dist/main.js",
  bundle: true,
  platform: "node",
  target: "node24",
  format: "esm",
  sourcemap: true,
  logLevel: "warning",
  plugins: [
    {
      name: "external-third-party",
      setup(b) {
        b.onResolve({ filter: /^[^./]/ }, (args) => (args.path.startsWith("@knurl/") ? undefined : { external: true }));
      },
    },
  ],
});
