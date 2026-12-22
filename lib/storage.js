let runtimeConfig = {};
export function setRuntimeConfig(config) {
  runtimeConfig = config || {};
}

function runtimeValue(name) {
  const configured = runtimeConfig?.[name];
  if (configured !== undefined && configured !== null && configured !== "") return configured;
  // The same storage module is also used by the GitHub Actions Node runners.
  // Cloudflare Workers use the explicit env object passed to the webhook.
  if (typeof process !== "undefined" && process.env) return process.env[name];
  return undefined;
}

async function command(...parts) {
  const BASE = runtimeValue("UPSTASH_REDIS_REST_URL");
  const TOKEN = runtimeValue("UPSTASH_REDIS_REST_TOKEN");
  if (!BASE || !TOKEN) throw new Error("Не настроено постоянное хранилище Upstash Redis.");
  let lastError;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const response = await fetch(BASE.replace(/\/$/, "") + "/" + parts.map(v => encodeURIComponent(String(v))).join("/"), {
        headers: { Authorization: "Bearer " + TOKEN },
        signal: AbortSignal.timeout(8000)
      });
      const data = await response.json();
      if (!response.ok || data.error) throw new Error(data.error || "Redis request failed");
      return data.result;
    } catch (e) {
      lastError = e;
      if (attempt < 3) await new Promise(resolve => setTimeout(resolve, 400 * Math.pow(2, attempt)));
    }
  }
  throw new Error("Redis network error: " + (lastError?.message || "request failed"));
}

export async function getJson(key, fallback = null) {
  const value = await command("get", key);
  if (value == null) return fallback;
  try { return JSON.parse(value); } catch { return fallback; }
}
export async function setJson(key, value) { await command("set", key, JSON.stringify(value)); }
export async function getStores(chatId) { return (await getJson("stores:" + chatId, [])) || []; }
export async function setStores(chatId, stores) { await setJson("stores:" + chatId, stores); }
export async function getChats() { return (await getJson("chats", [])) || []; }
export async function addChat(chatId) {
  const chats = await getChats();
  if (!chats.includes(String(chatId))) { chats.push(String(chatId)); await setJson("chats", chats); }
}
export async function getAllowedUsers() { return (await getJson("allowed_users", [])) || []; }
export async function addAllowedUser(userId) {
  const users = await getAllowedUsers(), id = String(userId);
  if (!users.includes(id)) { users.push(id); await setJson("allowed_users", users); }
  return users;
}
export async function removeAllowedUser(userId) {
  const id = String(userId), users = (await getAllowedUsers()).filter(v => v !== id);
  await setJson("allowed_users", users);
  return users;
}
export async function getSeen(chatId, storeCode, productId) { return getJson("seen:" + chatId + ":" + storeCode + ":" + productId, null); }
export async function setSeen(chatId, storeCode, productId, value) { return setJson("seen:" + chatId + ":" + storeCode + ":" + productId, value); }
