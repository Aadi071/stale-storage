// A small shop in three versions, to try stale-storage on: node server.mjs v3
//
// v1 saves the cart as a list. v2 saves it as an object, and still understands the list.
// v3 no longer has the code for the list, because "everybody has updated by now".
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";

/** The code of each version, one part for each page. */
const VERSIONS = {
  v1: {
    readCart: `() => JSON.parse(localStorage.cart ?? "[]")`,
    addToCart: `(id) => { const cart = readCart(); cart.push({ id, qty: 1 }); localStorage.cart = JSON.stringify(cart); }`,
    lines: `(cart) => cart.map(({ id, qty }) => [id, qty])`,
    saveTheme: `(theme) => localStorage.settings = JSON.stringify({ dark: theme === "dark" })`,
    readTheme: `() => JSON.parse(localStorage.settings ?? "{}").dark ? "dark" : "light"`,
    database: 1,
    upgrade: `(db) => db.createObjectStore("notes", { keyPath: "id", autoIncrement: true })`,
    stores: `["notes"]`,
  },
  v2: {
    readCart: `() => { const cart = JSON.parse(localStorage.cart ?? '{"items":[]}'); return Array.isArray(cart) ? { items: cart } : cart; }`,
    addToCart: `(id) => { const cart = readCart(); cart.items.push({ id, qty: 1 }); localStorage.cart = JSON.stringify(cart); }`,
    lines: `(cart) => cart.items.map(({ id, qty }) => [id, qty])`,
    saveTheme: `(theme) => localStorage.settings = JSON.stringify({ theme })`,
    readTheme: `() => { const { dark, theme = dark ? "dark" : "light" } = JSON.parse(localStorage.settings ?? "{}"); return theme; }`,
    database: 2,
    upgrade: `(db, from) => { if (from < 1) db.createObjectStore("notes", { keyPath: "id", autoIncrement: true }); if (from < 2) db.createObjectStore("tags", { keyPath: "name" }); }`,
    stores: `["notes", "tags"]`,
  },
  v3: {
    readCart: `() => JSON.parse(localStorage.cart ?? '{"items":[]}')`,
    addToCart: `(id) => { const cart = readCart(); cart.items.push({ id, qty: 1 }); cart.currency = "EUR"; localStorage.cart = JSON.stringify(cart); }`,
    lines: `(cart) => cart.items.map(({ id, qty }) => [id, qty])`,
    saveTheme: `(theme) => localStorage.settings = JSON.stringify({ theme })`,
    readTheme: `() => JSON.parse(localStorage.settings ?? "{}").theme ?? "light"`,
    database: 2,
    upgrade: `(db, from) => { if (from === 0) { db.createObjectStore("notes", { keyPath: "id", autoIncrement: true }); db.createObjectStore("tags", { keyPath: "name" }); } }`,
    stores: `["notes", "tags"]`,
  },
};

const PAGES = {
  "/": `<button id="lamp">Add lamp to cart</button> <button id="chair">Add chair to cart</button>
    <script>for (const id of ["lamp", "chair"]) document.getElementById(id).onclick = () => { addToCart(id); show(id + " is in the cart"); };</script>`,
  "/cart": `<ul></ul>
    <script>
      const rows = lines(readCart());
      document.querySelector("ul").innerHTML = rows.map(([id, qty]) => "<li>" + qty + " x " + id + "</li>").join("");
      show(rows.length ? "" : "The cart is empty");
    </script>`,
  "/settings": `<label><input type="checkbox" id="dark"> Dark theme</label>
    <script>const box = document.querySelector("#dark"); box.checked = readTheme() === "dark"; box.onchange = () => { saveTheme(box.checked ? "dark" : "light"); show("Saved"); };</script>`,
  "/notes": `<form><input name="text" aria-label="Note"> <button>Keep note</button></form><ul></ul>
    <script>
      const answer = (request) => new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
      const open = async () => { const request = indexedDB.open("shop", DATABASE); request.onupgradeneeded = (event) => upgrade(request.result, event.oldVersion); return answer(request); };
      const list = async () => {
        const notes = await answer((await open()).transaction(STORES).objectStore("notes").getAll());
        document.querySelector("ul").innerHTML = notes.map((note) => "<li>" + note.text + ", " + note.written.getFullYear() + "</li>").join("");
      };
      document.forms[0].onsubmit = async (event) => {
        event.preventDefault();
        const text = document.forms[0].text.value;
        await answer((await open()).transaction("notes", "readwrite").objectStore("notes").add({ text, written: new Date(), bytes: new TextEncoder().encode(text), size: 12345678901234567890n }));
        await list();
        show("Kept");
      };
      list();
    </script>`,
  "/login": `<button>Sign in</button>
    <script>document.querySelector("button").onclick = async () => { localStorage.auth = JSON.stringify(await (await fetch("/api/login", { method: "POST" })).json()); show("Welcome"); };</script>`,
  // Broken for everybody, with and without old data.
  "/stats": `<script>show("Visits: " + window.visits.length);</script>`,
};

const TOKEN = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhZGEifQ.c2FtcGxlLXNpZ25hdHVyZQ";

export function start(version, port = 0) {
  const { database, stores, ...functions } = VERSIONS[version];
  const code = `const DATABASE = ${database}; const STORES = ${stores}; ${Object.entries(functions).map(([name, text]) => `const ${name} = ${text};`).join("\n")}
    const show = (text) => { document.querySelector("#status").textContent = text; };`;
  const server = createServer((request, response) => {
    const { pathname } = new URL(request.url, "http://localhost");
    if (pathname === "/api/login") return response.writeHead(200, { "content-type": "application/json", "set-cookie": "sid=5f2b8c1e9a7d4c3b; HttpOnly; Path=/" }).end(JSON.stringify({ user: "ada", accessToken: TOKEN }));
    if (!PAGES[pathname]) return response.writeHead(404, { "content-type": "text/html" }).end("<h1>Not found</h1>");
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(`<!doctype html><title>Shop ${version}</title><link rel="icon" href="data:,">
      <nav><a href="/">Shop</a> <a href="/cart">Cart</a> <a href="/settings">Settings</a> <a href="/notes">Notes</a></nav>
      <p id="status" role="status"></p><script>${code}</script>${PAGES[pathname]}`);
  });
  return new Promise((resolve) => server.listen(port, "localhost", () => resolve({ url: `http://localhost:${server.address().port}`, close: () => { server.closeAllConnections(); server.close(); } })));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { url } = await start(process.argv[2] ?? "v3", Number(process.env.PORT ?? 4319));
  console.log(`Shop ${process.argv[2] ?? "v3"}: ${url}`);
}
