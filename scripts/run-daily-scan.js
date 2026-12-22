import handler from "../api/cron.js";

let statusCode = 200;
let payload = null;
const res = {
  status(code) { statusCode = code; return this; },
  send(value) { payload = value; return this; },
  json(value) { payload = value; return this; }
};
const req = {
  method: "POST",
  headers: { authorization: "Bearer " + (process.env.CRON_SECRET || "") },
  body: {},
  query: {}
};
await handler(req, res);
if (typeof payload === "string") {
  try { payload = JSON.parse(payload); } catch {}
}
if (payload && typeof payload === "object") process.stdout.write(JSON.stringify(payload) + "\n");
else process.stdout.write(String(payload ?? "") + "\n");
if (statusCode >= 400) process.exitCode = 1;
