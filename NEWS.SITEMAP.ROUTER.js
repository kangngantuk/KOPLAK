// NEWS.SITEMAP.ROUTER.js
// Parent → Child Google News sitemaps
// - /news-sitemap.xml      (index parent)
// - /news-sitemap-:page    (child urlset, 48h window, 1000 URL/file)
// Optimasi:
// 1) In-memory cache 120 dtk untuk parent & tiap child (per host/protokol)
// 2) Enumerasi post dibatasi ke 2.000 item (lebih ringan)
// 3) Gzip kondisional (ramah curl) + ETag/Last-Modified

import { Router } from "express";
import crypto from "crypto";
import { gzip as gzipCb } from "node:zlib";
import { promisify } from "node:util";
const gzip = promisify(gzipCb);

/* ============ Config ringan (bisa diubah) ============ */
const CACHE_TTL_MS = 120_000;     // 120 detik cache in-memory
const LIMIT = 1000;               // Google News rule
const WINDOW_MS = 48 * 60 * 60 * 1000; // 48 jam
const ENUM_MAX = 2000;            // batas enumerasi post (dari 5000 → 2000)

/* ============ Helpers ============ */
function xmlEscape(s = "") {
  return String(s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/>/g, "&gt;").replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}
function iso(dt) {
  const d = new Date(dt || Date.now());
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString();
}
function getLang2(lang) {
  if (!lang) return "en";
  const m = String(lang).toLowerCase().match(/[a-z]{2}/);
  return m ? m[0] : "en";
}
function normalizePosts(arr = []) {
  return (arr || [])
    .map(r => ({
      p:  r?.p ?? r?.slug ?? r?.path ?? r?.id ?? r?.SLUG,
      t:  r?.t ?? r?.title ?? r?.TITLE,
      tc: r?.tc ?? r?.createdAt ?? r?.created ?? r?.publishTime ?? r?.publishedAt,
      tm: r?.tm ?? r?.updatedAt ?? r?.modifiedAt ?? r?.modified ?? r?.lastmod
    }))
    .filter(x => !!x.p);
}
// Enumerasi dibatasi ENUM_MAX (default 2000)
async function enumerateFreshPosts(DATABASE, maxTry = ENUM_MAX) {
  // Prefer newest-first jika tersedia
  if (typeof DATABASE.getDataNewPost === "function") {
    try {
      const raw = await DATABASE.getDataNewPost(Math.min(maxTry, ENUM_MAX));
      const out = normalizePosts(raw);
      if (out.length) return out;
    } catch {}
  }
  // Fallback ke method umum
  const methods = ["getAllPosts","getAll","listPosts","getDataAll","entries"];
  for (const m of methods) {
    if (typeof DATABASE[m] === "function") {
      try {
        const raw = await DATABASE[m]();
        const out = normalizePosts(raw).slice(0, ENUM_MAX);
        if (out.length) return out;
      } catch {}
    }
  }
  // Last resort: related/random pool
  if (typeof DATABASE.getDataRelated === "function") {
    try {
      const raw = await DATABASE.getDataRelated(Math.min(maxTry, ENUM_MAX));
      const out = normalizePosts(raw);
      if (out.length) return out;
    } catch {}
  }
  return [];
}
function buildNewsUrlsetXML({ siteBase, publicationName, publicationLang, items }) {
  const head =
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" ` +
    `xmlns:news="http://www.google.com/schemas/sitemap-news/0.9">`;
  const body = items.map(it => {
    const loc = `${siteBase.replace(/\/+$/,'')}/${it.locPath.replace(/^\/+/,'')}`;
    return (
      `<url>` +
      `<loc>${xmlEscape(loc)}</loc>` +
      `<news:news>` +
      `<news:publication>` +
      `<news:name>${xmlEscape(publicationName)}</news:name>` +
      `<news:language>${xmlEscape(publicationLang)}</news:language>` +
      `</news:publication>` +
      `<news:publication_date>${xmlEscape(iso(it.publicationDate))}</news:publication_date>` +
      `<news:title>${xmlEscape(it.title || "")}</news:title>` +
      `</news:news>` +
      `<lastmod>${xmlEscape(iso(it.lastmod))}</lastmod>` +
      `</url>`
    );
  }).join("");
  return `${head}${body}</urlset>`;
}
function buildIndexXml(sitemaps = []) {
  const head =
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">`;
  const body = sitemaps.map(s =>
    `<sitemap><loc>${xmlEscape(s.loc)}</loc>${s.lastmod?`<lastmod>${xmlEscape(iso(s.lastmod))}</lastmod>`:""}</sitemap>`
  ).join("");
  return `${head}${body}</sitemapindex>`;
}
// Gzip kondisional
function clientAcceptsGzip(req) {
  return /(^|,)\s*gzip\s*(,|$)/i.test(req.headers["accept-encoding"] || "");
}
/** Kirim XML + header, gunakan ETag/LM yang sudah dihitung */
async function sendXml(req, res, payload) {
  const { xml, etag, lastmodTs } = payload;
  res.setHeader("Content-Type", "application/xml; charset=utf-8");
  res.setHeader("Cache-Control", "public, max-age=900");
  res.setHeader("ETag", etag);
  res.setHeader("Vary", "Accept-Encoding"); // penting untuk gzip kondisional
  if (lastmodTs) res.setHeader("Last-Modified", new Date(lastmodTs).toUTCString());

  const inm = req.headers["if-none-match"];
  const ims = req.headers["if-modified-since"];
  if (inm && inm.replace(/"/g,"") === etag.replace(/"/g,"")) return res.status(304).end();
  if (lastmodTs && ims && new Date(lastmodTs) <= new Date(ims)) return res.status(304).end();

  if (clientAcceptsGzip(req)) {
    const gz = await gzip(xml);
    res.setHeader("Content-Encoding", "gzip");
    return res.send(gz);
  }
  return res.send(xml);
}

/* ============ In-memory cache (per host/protocol) ============ */
/**
 * key format:
 *  - index::<proto>://<host>
 *  - child::<page>::<proto>://<host>
 */
const CACHE = new Map();
const nowMs = () => Date.now();
function getKey(req, kind, page = null) {
  const proto = JSON.parse(req?.headers?.["cf-visitor"] || "{}")?.["scheme"] || req?.protocol || "http";
  const host  = req?.headers?.host || req.hostname || "localhost";
  return page == null
    ? `index::${proto}://${host}`
    : `child::${page}::${proto}://${host}`;
}
function readCache(key) {
  const hit = CACHE.get(key);
  if (hit && hit.expiresAt > nowMs()) return hit.payload;
  if (hit) CACHE.delete(key);
  return null;
}
function writeCache(key, payload) {
  CACHE.set(key, { payload, expiresAt: nowMs() + CACHE_TTL_MS });
}

/* ============ Router ============ */
export default function NewsSitemapRouter(CONFIG) {
  const router = Router({ mergeParams: true });

  // Cache modul DB adaptif (root vs CORE/)
  let DB_CACHE = null;
  async function getDatabaseModule() {
    if (DB_CACHE) return DB_CACHE;
    try {
      DB_CACHE = (await import(new URL("./CORE/DATABASE.js", import.meta.url))).default || {};
      return DB_CACHE;
    } catch {}
    try {
      DB_CACHE = (await import(new URL("./DATABASE.js", import.meta.url))).default || {};
      return DB_CACHE;
    } catch {}
    DB_CACHE = {};
    return DB_CACHE;
  }

  async function computeItems(req) {
    const protocol = JSON.parse(req?.headers?.["cf-visitor"] || "{}")?.["scheme"] || req?.protocol;
    const host = req?.headers?.host || req.hostname;
    const siteBase = `${protocol}://${host}`;

    const DATABASE = await getDatabaseModule();

    const all = await enumerateFreshPosts(DATABASE, ENUM_MAX);
    const now = Date.now();
    const recent = all
      .filter(p => {
        const pub = new Date(p.tc || p.tm || now).getTime();
        return Number.isFinite(pub) && (now - pub) <= WINDOW_MS;
      })
      .sort((a, b) => (b.tm ?? b.tc ?? 0) - (a.tm ?? a.tc ?? 0));

    const publicationName = CONFIG?.WEB?.NAME_WEB || host;
    const publicationLang = getLang2(CONFIG?.WEB?.LANG);
    const items = recent.map(p => ({
      locPath: `/${CONFIG.WEB.PATH_CONTENT.PATH}/${p.p}`,
      title: String(p.t || "").replace(/\s+/g, " ").trim().slice(0, 200),
      publicationDate: p.tc || p.tm || now,
      lastmod: p.tm || p.tc || now
    }));

    return { siteBase, publicationName, publicationLang, items };
  }

  // PARENT: /news-sitemap.xml
  router.get("/news-sitemap.xml", async (req, res, next) => {
    try {
      const key = getKey(req, "index");
      const cached = readCache(key);
      if (cached) return await sendXml(req, res, cached);

      const { siteBase, items } = await computeItems(req);

      // Jika kosong → urlset kosong
      if (!items.length) {
        const emptyXml = buildNewsUrlsetXML({
          siteBase,
          publicationName: CONFIG?.WEB?.NAME_WEB || (req?.headers?.host || ""),
          publicationLang: getLang2(CONFIG?.WEB?.LANG),
          items: []
        });
        const etag = `"${crypto.createHash("md5").update(emptyXml).digest("hex")}"`;
        const payload = { xml: emptyXml, etag, lastmodTs: null };
        writeCache(key, payload);
        return await sendXml(req, res, payload);
      }

      const pages = Math.max(1, Math.ceil(items.length / LIMIT));
      const maxLastmod = Math.max(...items.map(i => new Date(i.lastmod).getTime()));

      const protocol = JSON.parse(req?.headers?.["cf-visitor"] || "{}")?.["scheme"] || req?.protocol;
      const host = req?.headers?.host || req.hostname;
      const siteBase2 = `${protocol}://${host}`;

      const sitemaps = [];
      for (let i = 1; i <= pages; i++) {
        sitemaps.push({
          loc: `${siteBase2.replace(/\/+$/,'')}/news-sitemap-${i}.xml`,
          lastmod: maxLastmod
        });
      }
      const indexXml = buildIndexXml(sitemaps);
      const etag = `"${crypto.createHash("md5").update(indexXml).digest("hex")}"`;
      const payload = { xml: indexXml, etag, lastmodTs: maxLastmod };
      writeCache(key, payload);
      return await sendXml(req, res, payload);
    } catch (e) {
      return next(e);
    }
  });

  // CHILD: /news-sitemap-:page.xml
  router.get(/^\/news-sitemap-(\d+)\.xml$/, async (req, res, next) => {
    try {
      const pageNum = Math.max(1, parseInt(req.params[0], 10));
      const key = getKey(req, "child", pageNum);
      const cached = readCache(key);
      if (cached) return await sendXml(req, res, cached);

      const { siteBase, publicationName, publicationLang, items } = await computeItems(req);
      if (!items.length) return res.status(404).send("Not Found");

      const totalPages = Math.max(1, Math.ceil(items.length / LIMIT));
      if (pageNum > totalPages) return res.status(404).send("Not Found");

      const slice = items.slice((pageNum - 1) * LIMIT, pageNum * LIMIT);
      const xml = buildNewsUrlsetXML({ siteBase, publicationName, publicationLang, items: slice });

      const maxLastmod = Math.max(...slice.map(i => new Date(i.lastmod).getTime()));
      const etag = `"${crypto.createHash("md5").update(xml).digest("hex")}"`;
      const payload = { xml, etag, lastmodTs: maxLastmod };
      writeCache(key, payload);
      return await sendXml(req, res, payload);
    } catch (e) {
      return next(e);
    }
  });

  return router;
}
