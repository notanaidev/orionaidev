// Prints the backend's API keys as JSON for `wrangler secret bulk`, so the keys saved as Cloudflare *build* variables
// become the Worker's runtime secrets on every deploy (see package.json "deploy:api").
const names = ["GROQ_API_KEY", "OPENROUTER_API_KEY", "POLLINATIONS_API_KEY", "SPEECHIFY_API_KEY", "TAVILY_API_KEY", "GITHUB_MODELS_TOKEN"];
console.log(JSON.stringify(Object.fromEntries(names.filter(n => process.env[n]).map(n => [n, process.env[n]]))));
