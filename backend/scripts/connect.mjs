import { readFile, writeFile } from "node:fs/promises";

const config = new URL("../wrangler.jsonc", import.meta.url);
const { vars } = JSON.parse(await readFile(config, "utf8"));
let url;
try { url = new URL(process.argv[2]); } catch { throw new Error("Usage: npm run connect -- https://<worker>.workers.dev"); }
if (url.protocol !== "https:" || !/^[a-z0-9.-]+$/.test(url.host) || url.username || url.password ||
    url.pathname !== "/" || url.search || url.hash) throw new Error("Enter a public HTTPS origin");

const options = { redirect: "error", signal: AbortSignal.timeout(10_000) };
const [health, response] = await Promise.all([
  fetch(url.origin + "/health", options),
  fetch(url.origin + "/v1/config", {...options, headers: {"Origin": vars.SITE_ORIGIN}}),
]);
if (!health.ok || !response.ok) throw new Error("Deploy the Worker, apply migrations and set VAPID keys first");
const [status, push] = await Promise.all([health.json(), response.json()]);
if (!status.ok || !status.pushConfigured || push.timeZone !== "Asia/Yekaterinburg" || push.className !== "7 «И»" ||
    !/^[A-Za-z0-9_-]{87}$/.test(push.publicKey) || response.headers.get("Access-Control-Allow-Origin") !== vars.SITE_ORIGIN) {
  throw new Error("The Worker configuration does not match this site");
}

await writeFile(new URL("../../push-config.json", import.meta.url), JSON.stringify({api: url.origin}, null, 2) + "\n");
console.log("Updated push-config.json. Commit and push the file to publish the Worker URL on GitHub Pages.");
