import { randomUUID, createHash } from "node:crypto";
import { verifyTelegramUser } from "./telegram-auth.js";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import pg from "pg";

function loadToken() {
  const id = process.env.BOT_ID && process.env.BOT_ID.trim();
  const key = process.env.BOT_KEY && process.env.BOT_KEY.trim();
  if (id && key) return id + ":" + key;
  try {
    const raw = readFileSync(new URL("./.env", import.meta.url), "utf8");
    const line = raw.split(/\r?\n/).find((l) => l.startsWith("BOT_TOKEN="));
    const token = line?.slice("BOT_TOKEN=".length).trim();
    if (token && !token.includes("сюда")) return token;
  } catch {
    // на сервере файла .env нет
  }
  console.log("Нет токена.");
  process.exit(1);
}

const ADMIN_ID = 7648089072;
const token = loadToken();
const api = `https://api.telegram.org/bot${token}`;
let offset = 0;
const pool = process.env.DATABASE_URL
  ? new pg.Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: process.env.DATABASE_URL.includes("railway.internal") ? false : { rejectUnauthorized: false },
    })
  : null;

async function apiCall(method, body, timeout = 40000) {
  const res = await fetch(`${api}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
  });
  const data = await res.json();
  if (!data.ok) throw new Error(data.description || method);
  return data.result;
}

function isAdmin(initData) {
  return verifyTelegramUser(initData, token)?.id === ADMIN_ID;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > 6000000) {
        reject(new Error("Фото слишком большое"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"));
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

function safeErrorCode(err) {
  const code = err?.cause?.code ?? err?.code;
  return typeof code === "string" && /^[A-Z0-9_]{1,40}$/.test(code)
    ? code
    : "INTERNAL_ERROR";
}

function send(res, status, body) {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "access-control-allow-origin": "*",
    "access-control-allow-headers": "content-type, x-telegram-init",
    "access-control-allow-methods": "GET, POST, PUT, DELETE, OPTIONS",
  });
  res.end(JSON.stringify(body));
}

let dbReady;
function readyDb() {
  if (!dbReady) dbReady = initializeDb().catch(e => { dbReady = undefined; throw e; });
  return dbReady;
}
async function initializeDb() {
  if (!pool) throw new Error("Нет DATABASE_URL");
  await pool.query(`
    CREATE TABLE IF NOT EXISTS products (
      id TEXT PRIMARY KEY,
      city TEXT NOT NULL,
      name TEXT NOT NULL,
      mg INT NOT NULL,
      ml INT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      qty INT NOT NULL DEFAULT 0,
      in_stock BOOLEAN NOT NULL DEFAULT true,
      photo TEXT NOT NULL DEFAULT ''
    )
  `);
  await pool.query("ALTER TABLE products ADD COLUMN IF NOT EXISTS price INT NOT NULL DEFAULT 0");
  await pool.query("ALTER TABLE products ADD COLUMN IF NOT EXISTS brand TEXT NOT NULL DEFAULT ''");
  await pool.query(`
    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      user_id TEXT,
      user_name TEXT,
      city TEXT,
      items JSONB NOT NULL DEFAULT '[]',
      total INT NOT NULL DEFAULT 0
    )
  `);
  await pool.query("ALTER TABLE orders ADD COLUMN IF NOT EXISTS request_key TEXT");
  await pool.query("ALTER TABLE orders ADD COLUMN IF NOT EXISTS request_hash TEXT");
  await pool.query("CREATE UNIQUE INDEX IF NOT EXISTS orders_user_request_key_uidx ON orders(user_id, request_key)");
  await pool.query("ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment TEXT NOT NULL DEFAULT ''");
  await pool.query("ALTER TABLE orders ADD COLUMN IF NOT EXISTS username TEXT NOT NULL DEFAULT ''");
  await pool.query("ALTER TABLE orders ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'new'");
  await pool.query("CREATE TABLE IF NOT EXISTS clients (user_id TEXT PRIMARY KEY, num INT NOT NULL)");
  await pool.query("ALTER TABLE clients ADD COLUMN IF NOT EXISTS name TEXT NOT NULL DEFAULT ''");
  await pool.query("ALTER TABLE clients ADD COLUMN IF NOT EXISTS username TEXT NOT NULL DEFAULT ''");
  await pool.query("ALTER TABLE clients ADD COLUMN IF NOT EXISTS blocked BOOLEAN NOT NULL DEFAULT false");
}

const server = createServer(async (req, res) => {
  if (req.method === "OPTIONS") {
    send(res, 200, { ok: true });
    return;
  }
  const url = new URL(req.url || "/", "http://localhost");
  try {
    if (req.method === "GET" && url.pathname === "/") {
      send(res, 200, { ok: true, name: "ElfaSales API" });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/products") {
      await readyDb();
      if (url.searchParams.get("view") === "compact") {
        // Keep legacy clients compatible. Only the compact view separates stored raster images.
        const { rows } = await pool.query(`
          SELECT id, city, name, mg, ml, description, qty, in_stock, price, brand,
                 CASE WHEN photo ~* '^data:image/(jpeg|png|gif|webp);base64,' THEN '' ELSE photo END AS photo,
                 CASE WHEN photo ~* '^data:image/(jpeg|png|gif|webp);base64,' THEN md5(photo) ELSE NULL END AS photo_version
          FROM products ORDER BY name
        `);
        send(res, 200, rows.map(({ photo_version, ...row }) => ({
          ...row,
          photo: photo_version
            ? "/api/product-photo?id=" + encodeURIComponent(row.id) + "&v=" + photo_version
            : row.photo,
        })));
        return;
      }
      const { rows } = await pool.query(
         "SELECT id, city, name, mg, ml, description, qty, in_stock, photo, price, brand FROM products ORDER BY name",
      );
      send(res, 200, rows);
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/product-photo") {
      const id = url.searchParams.get("id"), version = url.searchParams.get("v");
      if (!id || id.length > 200 || !/^[a-f0-9]{32}$/.test(version || "")) {
        send(res, 400, { error: "Некорректный запрос фото" }); return;
      }
      await readyDb();
      const { rows } = await pool.query("SELECT photo FROM products WHERE id=$1 AND md5(photo)=$2", [id, version]);
      const match = rows[0]?.photo?.match(/^data:image\/(jpeg|png|gif|webp);base64,([A-Za-z0-9+/]+={0,2})$/i);
      if (!match) { send(res, 404, { error: "Фото не найдено" }); return; }
      const image = Buffer.from(match[2], "base64");
      if (!image.length || image.length > 6000000) { send(res, 404, { error: "Фото не найдено" }); return; }
      res.writeHead(200, {
        "content-type": "image/" + match[1].toLowerCase(),
        "content-length": image.length,
        "cache-control": "public, max-age=86400, immutable",
        "x-content-type-options": "nosniff",
        "access-control-allow-origin": "*",
      });
      res.end(image);
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/products") {
      if (!isAdmin(req.headers["x-telegram-init"])) {
        send(res, 403, { error: "Только админ" });
        return;
      }
      const body = await readBody(req);
      const name = String(body.name || "").trim();
      const ml = Number(body.ml) || 0;
      const mg = Number(body.mg) || 0;
      const qty = Number(body.qty) || 0;
      const price = Number(body.price || 17);
      if (!name) {
  send(res, 400, { error: "Напиши название" });
  return;
}
      await readyDb();
      const id = randomUUID();
      await pool.query(
        `INSERT INTO products (id, city, name, mg, ml, description, qty, in_stock, photo, price, brand)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [
          id,
          body.city === "tubingen" ? "tubingen" : "reutlingen",
          name,
          mg,
          ml,
          String(body.description || "").trim(),
          Number.isFinite(qty) ? qty : 0,
          Boolean(body.inStock),
          String(body.photo || ""),
          Number(body.price) || 0,
          ["chaser", "hqd", "vozol"].includes(body.brand) && !(body.city === "tubingen" && body.brand === "hqd") ? body.brand : "elfliq",
        ],
      );
      send(res, 200, { id });
      return;
    }
        if (req.method === "PUT" && url.pathname === "/api/products") {
      if (!isAdmin(req.headers["x-telegram-init"])) {
        send(res, 403, { error: "Только админ" });
        return;
      }
      const body = await readBody(req);
      const name = String(body.name || "").trim();
      const ml = Number(body.ml) || 0;
      const mg = Number(body.mg) || 0;
      const qty = Number(body.qty) || 0;
      if (!name) {
  send(res, 400, { error: "Напиши название" });
  return;
}
      await readyDb();
      const current = await pool.query("SELECT photo FROM products WHERE id = $1", [body.id]);
      const oldPhoto = current.rows[0] ? current.rows[0].photo : "";
      await pool.query(
        `UPDATE products SET city=$2, name=$3, mg=$4, ml=$5, description=$6, qty=$7, in_stock=$8, photo=$9, price=$10, brand=$11 WHERE id=$1`,
        [
          body.id,
          body.city === "tubingen" ? "tubingen" : "reutlingen",
          name,
          mg,
          ml,
          String(body.description || "").trim(),
          Number.isFinite(qty) ? qty : 0,
          Boolean(body.inStock),
          body.photo ? String(body.photo) : oldPhoto,
          Number(body.price) || 0,
          ["chaser", "hqd", "vozol"].includes(body.brand) && !(body.city === "tubingen" && body.brand === "hqd") ? body.brand : "elfliq",
        ],
      );
      send(res, 200, { id: body.id });
      return;
    }
    if (req.method === "DELETE" && url.pathname === "/api/products") {
      if (!isAdmin(req.headers["x-telegram-init"])) {
        send(res, 403, { error: "Только админ" });
        return;
      }
      await readyDb();
      await pool.query("DELETE FROM products WHERE id = $1", [url.searchParams.get("id")]);
      send(res, 200, { ok: true });
      return;
    }
        if (req.method === "POST" && url.pathname === "/api/orders") {
      const customer = verifyTelegramUser(req.headers["x-telegram-init"], token);
      if (!customer || !customer.id) {
        send(res, 403, { error: "Открой магазин из бота" });
        return;
      }
      await readyDb();
      const ban = await pool.query("SELECT blocked FROM clients WHERE user_id = $1", [String(customer.id)]);
      if (ban.rows[0]?.blocked) { send(res, 403, { error: "Вы заблокированы" }); return; }
      const body = await readBody(req);
      const payment = body.payment === "bank" ? "bank" : body.payment === "cash" ? "cash" : "";
      if (!payment || !Array.isArray(body.items)) { send(res, 400, { error: "Проверь заказ и оплату" }); return; }
      const requestKey = body.requestKey ?? null;
      if (requestKey !== null && (typeof requestKey !== "string" || !/^[a-zA-Z0-9-]{16,80}$/.test(requestKey))) {
        send(res, 400, { error: "Некорректный идентификатор запроса" }); return;
      }
      const userId = String(customer.id);
      const requestHash = requestKey ? createHash("sha256").update(JSON.stringify([body.city || "", payment, body.items])).digest("hex") : null;
      const userName = [customer.first_name, customer.last_name].filter(Boolean).join(" ");
      const username = customer.username || "";
      const lines = [];
      let total = 0;
      const id = "ES-" + randomUUID().slice(0, 6).toUpperCase();
      const db = await pool.connect();
      try {
        await db.query("BEGIN");
        if (requestKey) {
          await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [JSON.stringify([userId, requestKey])]);
          const old = await db.query("SELECT id, request_hash FROM orders WHERE user_id=$1 AND request_key=$2", [userId, requestKey]);
          if (old.rows.length) {
            await db.query("COMMIT");
            if (old.rows[0].request_hash !== requestHash) send(res, 409, { error: "Запрос уже использован для другого заказа" });
            else send(res, 200, { id: old.rows[0].id });
            return;
          }
        }
        const seen = new Set();
        for (const raw of body.items) {
          const qty = Number(raw?.qty);
          if (!Number.isSafeInteger(qty) || qty <= 0 || typeof raw?.id !== "string" || seen.has(raw.id)) {
            await db.query("ROLLBACK"); send(res, 400, { error: "Некорректное количество" }); return;
          }
          seen.add(raw.id);
          const found = await db.query("SELECT id, name, price, qty, brand FROM products WHERE id = $1", [raw.id]);
          const product = found.rows[0];
          if (!product || Number(product.qty) < qty) {
            await db.query("ROLLBACK"); send(res, 400, { error: "Не хватает: " + (product ? product.name : "товар") }); return;
          }
          const unit = Number(product.price) || (product.brand === "chaser" ? 20 : 17);
          lines.push({ id: product.id, name: product.name, qty, price: unit });
          total += unit * qty;
        }
        if (!lines.length) { await db.query("ROLLBACK"); send(res, 400, { error: "Корзина пустая" }); return; }
        await db.query(
          `INSERT INTO orders (id, user_id, user_name, username, city, items, total, payment, request_key, request_hash)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [id, userId, userName, username, body.city || "", JSON.stringify(lines), total, payment, requestKey, requestHash]
        );
        await db.query("COMMIT");
      } catch (e) {
        try { await db.query("ROLLBACK"); } catch {}
        throw e;
      } finally { db.release(); }

          const cityLabel = body.city === "tubingen" ? "Tübingen" : "Reutlingen";
const payLabel = payment === "bank" ? "Банковский перевод" : "Наличные";
const goods = lines.map((line) => line.name + " — " + line.qty + " шт.").join("\n");
const who = username
  ? "@" + username
  : '<a href="tg://user?id=' + customer.id + '">Написать клиенту</a>';
const note = [
  "Новый заказ",
  "",
  "Номер: " + id,
  "Город: " + cityLabel,
  "Оплата: " + payLabel,
  "Итого: " + Number(total).toFixed(2) + " EUR",
  "",
  "Клиент: " + (userName || "Без имени"),
  who,
  "",
  goods,
].join("\n");
try {
  await apiCall("sendMessage", { chat_id: ADMIN_ID, text: note, parse_mode: "HTML" }, 5000);
} catch (err) {
  console.log("Уведомление:", safeErrorCode(err));
}
      send(res, 200, { id });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/orders") {
      if (!isAdmin(req.headers["x-telegram-init"])) {
        send(res, 403, { error: "Только админ" });
        return;
      }
      await readyDb();
      const { rows } = await pool.query(
        "SELECT id, created_at, user_id, user_name, username, city, items, total, payment, status FROM orders ORDER BY created_at DESC",
      );
      send(res, 200, rows);
      return;
    }
        if (req.method === "POST" && url.pathname === "/api/orders/status") {
      if (!isAdmin(req.headers["x-telegram-init"])) {
        send(res, 403, { error: "Только админ" });
        return;
      }
      const body = await readBody(req);
      const status = body.status === "done" ? "done" : body.status === "cancelled" ? "cancelled" : "";
      if (!body.id || !status) {
        send(res, 400, { error: "Нет статуса" });
        return;
      }
      await readyDb();
      const found = await pool.query("SELECT id, user_id, items, status FROM orders WHERE id = $1", [body.id]);
      const order = found.rows[0];
      if (!order) {
        send(res, 404, { error: "Заказ не найден" });
        return;
      }
          if (status === "done" && order.status !== "done") {
  let items = order.items;
if (typeof items === "string") { try { items = JSON.parse(items); } catch { items = []; } }
if (!Array.isArray(items)) items = [];
  for (const line of items) {
    const n = Number(line.qty) || 0;
    if (!n || !line.id) continue;
    await pool.query(
      "UPDATE products SET qty = GREATEST(qty - $2, 0), in_stock = GREATEST(qty - $2, 0) > 0 WHERE id = $1",
      [line.id, n],
    );
  }
}
      await pool.query("UPDATE orders SET status = $2 WHERE id = $1", [body.id, status]);
      const text = status === "done"
        ? `Ваш заказ ${order.id} выполнен.`
        : `Ваш заказ ${order.id} отменён.`;
      try {
        await apiCall("sendMessage", { chat_id: order.user_id, text });
      } catch (err) {
        console.log("Сообщение:", safeErrorCode(err));
      }
      send(res, 200, { ok: true });
      return;
    }
    if (req.method === "DELETE" && url.pathname === "/api/orders") {
      if (!isAdmin(req.headers["x-telegram-init"])) {
        send(res, 403, { error: "Только админ" });
        return;
      }
      await readyDb();
      await pool.query("DELETE FROM orders WHERE id = $1", [url.searchParams.get("id")]);
      send(res, 200, { ok: true });
      return;
    }
        if (req.method === "GET" && url.pathname === "/api/my-orders") {
      const customer = verifyTelegramUser(req.headers["x-telegram-init"], token);
      if (!customer || !customer.id) {
        send(res, 403, { error: "Открой магазин из бота" });
        return;
      }
            await readyDb();
      
      const existing = await pool.query("SELECT num FROM clients WHERE user_id = $1", [String(customer.id)]);
      let num = existing.rows[0] && existing.rows[0].num;
      if (!num) {
        const next = await pool.query("SELECT COALESCE(MAX(num), 0) + 1 AS n FROM clients");
        num = next.rows[0].n;
        await pool.query("INSERT INTO clients (user_id, num) VALUES ($1, $2)", [String(customer.id), num]);
      }
const { rows } = await pool.query(
  "SELECT id, created_at, city, items, total, payment, status FROM orders WHERE user_id = $1 ORDER BY created_at DESC",
  [String(customer.id)],
);
send(res, 200, { code: "ELS-" + num, orders: rows });
      return;
    }
        if (req.method === "GET" && url.pathname === "/api/clients") {
      if (!isAdmin(req.headers["x-telegram-init"])) {
        send(res, 403, { error: "Только админ" });
        return;
      }
      await readyDb();
      const { rows } = await pool.query("SELECT user_id, num, name, username, blocked FROM clients ORDER BY num");
      send(res, 200, rows);
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/clients/block") {
      if (!isAdmin(req.headers["x-telegram-init"])) {
        send(res, 403, { error: "Только админ" });
        return;
      }
      const body = await readBody(req);
      if (Number(body.id) === ADMIN_ID) {
        send(res, 400, { error: "Нельзя блокировать админа" });
        return;
      }
      await readyDb();
      await pool.query("UPDATE clients SET blocked = $2 WHERE user_id = $1", [String(body.id), Boolean(body.blocked)]);
      send(res, 200, { ok: true });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/mail") {
  if (!isAdmin(req.headers["x-telegram-init"])) {
    send(res, 403, { error: "Только админ" });
    return;
  }
  const body = await readBody(req);
  const text = String(body.text || "").trim();
  if (!text) {
    send(res, 400, { error: "Напиши текст" });
    return;
  }
  await readyDb();
  const { rows } = await pool.query("SELECT user_id, name, username FROM clients WHERE blocked = false");
  let sent = 0;
  const missed = [];
  for (const person of rows) {
    try {
      await apiCall("sendMessage", { chat_id: person.user_id, text: text.slice(0, 1000) });
      sent += 1;
    } catch {
      const who = person.name || "Без имени";
      const nick = person.username ? " @" + person.username : "";
      missed.push(who + nick);
    }
    await new Promise((r) => setTimeout(r, 40));
  }
  send(res, 200, { sent, failed: missed.length, missed });
  return;
}
    send(res, 404, { error: "Нет такого адреса" });
  } catch (err) {
    const errorCode = safeErrorCode(err);
    console.log("API error:", errorCode);
    send(res, 500, { error: "Внутренняя ошибка сервера" });
  }
});

const port = Number(process.env.PORT) || 8080;
server.listen(port, "0.0.0.0", () => console.log("API слушает порт", port));
console.log("Бот слушает /start.");

while (true) {
  try {
    const updates = await apiCall("getUpdates", { offset, timeout: 30 });
    for (const update of updates) {
      offset = update.update_id + 1;
      const text = update.message?.text ?? "";
      const chatId = update.message?.chat?.id;
            if (!chatId || !text.startsWith("/start")) continue;
      const from = update.message.from || {};
      const userId = String(from.id || chatId);
      const name = [from.first_name, from.last_name].filter(Boolean).join(" ");
      const username = from.username || "";
      let blocked = false;
      try {
        await readyDb();
        const existing = await pool.query("SELECT blocked FROM clients WHERE user_id = $1", [userId]);
        if (existing.rows[0]) {
          blocked = Boolean(existing.rows[0].blocked);
          await pool.query("UPDATE clients SET name = $2, username = $3 WHERE user_id = $1", [userId, name, username]);
        } else {
          const next = await pool.query("SELECT COALESCE(MAX(num), 0) + 1 AS n FROM clients");
          await pool.query(
            "INSERT INTO clients (user_id, num, name, username, blocked) VALUES ($1,$2,$3,$4,false)",
            [userId, next.rows[0].n, name, username],
          );
        }
      } catch (err) {
        console.log("Клиент:", safeErrorCode(err));
      }
      if (blocked) {
        await apiCall("sendMessage", { chat_id: chatId, text: "Вы заблокированы. Магазин недоступен." });
        continue;
      }
      await apiCall("sendMessage", {
        chat_id: chatId,
        text: "Добро пожаловать!\nОткройте mini-app чтобы оформить заказ!",
        reply_markup: {
          inline_keyboard: [[
            { text: "Открыть магазин", web_app: { url: "https://elfasales.vercel.app" } },
          ]],
        },
      });
    }
  } catch (err) {
    console.log("Ошибка:", safeErrorCode(err));
    await new Promise((r) => setTimeout(r, 3000));
  }
}



