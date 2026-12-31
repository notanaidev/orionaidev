// Cloudflare Worker entry for Orion's backend: runs the same Express app (server.js) that Render runs with `npm start`.
// Deployed with `npx wrangler deploy -c wrangler.api.jsonc`.
import { httpServerHandler } from "cloudflare:node";
import { env } from "cloudflare:workers";
import { setBrowser } from "./links.js";
import { setAI } from "./safety.js";
import "./server.js"; // calls app.listen(process.env.PORT || 3000)

setBrowser(env.BROWSER);
setAI(env.AI);

export default httpServerHandler({ port: 3000 });
