import webhook from "./api/webhook.js";

function response(status, body, contentType = "text/plain; charset=utf-8") {
  return new Response(body, { status, headers: { "content-type": contentType } });
}

export default {
  async fetch(request, env) {
    console.log("[worker] received binding names:", Object.keys(env || {}));
    const url = new URL(request.url);
    if (url.pathname === "/api/health" && request.method === "GET") {
      const bindings = {
        telegramBotToken: Boolean(env?.TELEGRAM_BOT_TOKEN),
        telegramWebhookSecret: Boolean(env?.TELEGRAM_WEBHOOK_SECRET),
        redisRestUrl: Boolean(env?.UPSTASH_REDIS_REST_URL),
        redisRestToken: Boolean(env?.UPSTASH_REDIS_REST_TOKEN)
      };
      return response(
        200,
        JSON.stringify({ ok: Object.values(bindings).every(Boolean), bindings }),
        "application/json; charset=utf-8"
      );
    }
    if (url.pathname !== "/api/webhook") {
      return response(404, "Not Found");
    }

    if (request.method === "GET") {
      return response(200, "Magnit Hunter Cloudflare webhook ready");
    }
    if (request.method !== "POST") {
      return response(405, "Method Not Allowed");
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return response(400, "Invalid JSON");
    }

    const req = {
      method: request.method,
      headers: Object.fromEntries(request.headers.entries()),
      body,
      query: Object.fromEntries(url.searchParams.entries())
    };

    let statusCode = 200;
    let responseBody = "OK";
    let contentType = "text/plain; charset=utf-8";
    const res = {
      status(code) {
        statusCode = code;
        return this;
      },
      send(value) {
        responseBody = value == null ? "" : String(value);
        return this;
      },
      json(value) {
        responseBody = JSON.stringify(value);
        contentType = "application/json; charset=utf-8";
        return this;
      }
    };

    try {
      await webhook(req, res, env);
      return response(statusCode, responseBody, contentType);
    } catch (error) {
      // Preserve the actual runtime exception in Cloudflare logs instead of
      // letting the platform emit only an opaque 500 event.
      console.error("[worker] unhandled webhook exception", error?.stack || error?.message || String(error));
      return response(500, "Internal webhook error");
    }
  }
};
