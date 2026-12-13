// Cloudflare Pages entry: /api/* runs the Express backend (server.js), everything else is the static site.
// Built into public/_worker.js/index.js (a folder, so Pages uploads it without re-bundling) by `npm run build` on each Pages deploy; Render still runs server.js directly with `npm start`.
// shortcut: the build copies a fixed list of site files into public/ (package.json "build"); add new static files there.
import { httpServerHandler } from "cloudflare:node";
import "./server.js"; // calls app.listen(process.env.PORT || 3000)

const api = httpServerHandler({ port: 3000 });

export default {
  fetch(request, env, ctx) {
    return new URL(request.url).pathname.startsWith("/api/") ? api.fetch(request, env, ctx) : env.ASSETS.fetch(request);
  }
};
