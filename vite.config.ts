import adapter from "@sveltejs/adapter-static";
import { sveltekit } from "@sveltejs/kit/vite";
// Vite+'s defineConfig is a superset of Vite's that also types `test` and `fmt`.
import { defineConfig, type Plugin } from "vite-plus";

export default defineConfig({
  fmt: { ignorePatterns: [] },
  resolve: {
    // @ja/ui is a symlink to a sibling checkout: without this it brings its own Svelte.
    dedupe: ["svelte", "@lucide/svelte"],
    // Component tests mount() client components; without the browser condition `svelte`
    // resolves to its server runtime.
    ...(process.env.VITEST ? { conditions: ["browser"] } : {}),
  },
  server: { port: 5002, fs: { allow: ["..", "../ja-ui"] } },
  preview: { port: 5002 },
  // As in @ja/ui: "server" (node) for pure and source-scanning suites, "dom" (happy-dom)
  // for *.dom.test.ts. A suite that needs jsdom says so in its own header.
  test: {
    testTimeout: 30_000,
    globals: true,
    server: { deps: { inline: [/@ja\/ui/, /@lucide\/svelte/] } },
    projects: [
      {
        extends: true,
        test: {
          name: "server",
          environment: "node",
          include: ["src/**/*.test.ts"],
          exclude: ["**/node_modules/**", "**/*.dom.test.ts"],
        },
      },
      {
        extends: true,
        test: {
          name: "dom",
          environment: "happy-dom",
          // happy-dom follows a clicked link with a real request; no suite wants one.
          environmentOptions: {
            happyDOM: {
              settings: {
                navigation: { disableMainFrameNavigation: true, disableChildPageNavigation: true },
              },
            },
          },
          include: ["src/**/*.dom.test.ts"],
        },
      },
    ],
  },
  plugins: [
    playgroundUploads(),
    sveltekit({
      compilerOptions: { runes: runesExceptNodeModules },
      adapter: adapter({ fallback: "index.html" }),
      // While @ja/ui is linked from a sibling checkout its declarations import that
      // checkout's Svelte, and two copies of Svelte's ambient types clash.
      typescript: {
        config: (config) => {
          config.compilerOptions.paths.svelte = ["../node_modules/svelte"];
          config.compilerOptions.paths["svelte/*"] = ["../node_modules/svelte/*"];
        },
      },
    }),
  ],
});

// The playground's image upload, under `pnpm dev` only: files stay in memory until the server
// stops. Raster types only, because they are served back from the playground's own origin.
function playgroundUploads(): Plugin {
  const route = "/playground-upload";
  const maxBytes = 10 * 1024 * 1024;
  const uploads: { type: string; body: Uint8Array }[] = [];
  return {
    name: "playground-uploads",
    configureServer(server) {
      server.middlewares.use(route, async (req, res) => {
        const send = (status: number, type: string, body: string | Uint8Array) => {
          res.writeHead(status, { "content-type": type, "x-content-type-options": "nosniff" });
          res.end(body);
        };
        const fail = (status: number, message: string) => send(status, "text/plain", message);
        try {
          if (req.method === "GET") {
            const stored = uploads[Number(/^\/(\d+)$/.exec(req.url ?? "")?.[1])];
            return stored ? send(200, stored.type, stored.body) : fail(404, "Not found");
          }
          if (req.method !== "POST") return fail(405, "Method not allowed");
          const chunks: Uint8Array[] = [];
          let size = 0;
          for await (const chunk of req) {
            size += chunk.length;
            if (size > maxBytes) return fail(413, "Too large");
            chunks.push(chunk);
          }
          const form = await new Response(new Uint8Array(Buffer.concat(chunks)), {
            headers: { "content-type": req.headers["content-type"] ?? "" },
          }).formData();
          const file = form.get("image");
          if (!(file instanceof File) || !/^image\/(png|jpeg|gif|webp|avif|bmp)$/.test(file.type))
            return fail(415, "Not a supported image");
          const count = uploads.push({ type: file.type, body: await file.bytes() });
          send(200, "application/json", JSON.stringify({ url: `${route}/${count - 1}` }));
        } catch {
          fail(400, "Bad upload");
        }
      });
    },
  };
}

// Force runes mode for the project, except for libraries. Can be removed in svelte 6.
function runesExceptNodeModules({ filename }: { filename: string }) {
  return filename.split(/[/\\]/).includes("node_modules") ? undefined : true;
}
