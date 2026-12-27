import esbuild from "esbuild";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const distDir = path.join(rootDir, "dist");
fs.mkdirSync(distDir, { recursive: true });

const built = await esbuild.build({
  entryPoints: [path.join(__dirname, "app.mjs")],
  bundle: true,
  format: "esm",
  minify: true,
  write: false,
  target: ["es2022"],
});

const jsCode = built.outputFiles[0].text.replace(/<\/script>/gi, "<\\/script>");

// Inline KaTeX CSS with self-contained base64 woff2 fonts (CSP-safe: data: fonts allowed, zero external requests)
const katexDistDir = path.join(__dirname, "node_modules", "katex", "dist");
const katexRawCss = fs.readFileSync(path.join(katexDistDir, "katex.min.css"), "utf8");
let inlinedFonts = 0;
const katexCss = katexRawCss.replace(/src:([^;{}]+)(;?)/g, (full, srcList, semi) => {
  const woff2Match = srcList.match(/url\((fonts\/[^)]+\.woff2)\)\s*format\(["']?woff2["']?\)/);
  if (!woff2Match) return full;
  const fontFile = path.join(katexDistDir, woff2Match[1]);
  if (!fs.existsSync(fontFile)) return full;
  const b64 = fs.readFileSync(fontFile).toString("base64");
  inlinedFonts += 1;
  return `src:url(data:font/woff2;base64,${b64}) format("woff2")${semi}`;
});
if (inlinedFonts === 0) throw new Error("Failed to inline KaTeX woff2 fonts");

const cssCode = `${katexCss}\n${fs.readFileSync(path.join(__dirname, "styles.css"), "utf8")}`;

const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Codex Live</title>
  <style>${cssCode}</style>
</head>
<body>
  <div class="app-shell">
    <header class="topbar">
      <div class="topbar-left">
        <span id="brand-dot" class="brand-dot" title="Status"></span>
        <button id="thread-trigger" class="trigger-btn trigger-thread" type="button" aria-haspopup="listbox" aria-expanded="false" title="Switch Codex channel">
          <span id="thread-label" class="trigger-text">Loading</span>
          <svg class="ico ico-chevron" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M4.5 6.5 8 10l3.5-3.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </button>
        <button id="btn-new-thread" class="icon-btn" type="button" aria-haspopup="dialog" aria-expanded="false" title="New Codex channel" aria-label="New channel">
          <svg class="ico" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M8 3.5v9M3.5 8h9" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>
        </button>
      </div>
      <div class="topbar-right">
        <button id="config-trigger" class="trigger-btn trigger-config" type="button" aria-haspopup="dialog" aria-expanded="false" title="Default Codex model & reasoning effort">
          <span id="config-model-text" class="cfg-model-name">Codex</span>
          <span class="cfg-sep" aria-hidden="true">·</span>
          <span id="config-effort-text" class="cfg-effort-tag">medium</span>
          <svg class="ico ico-chevron" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M4.5 6.5 8 10l3.5-3.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </button>
        <button id="btn-lang" class="icon-btn lang-btn" type="button" title="Switch UI language (EN / 中文)" aria-label="Switch language">EN</button>
        <button id="btn-auto" class="icon-btn active" type="button" title="Toggle live auto-poll" aria-label="Toggle auto-poll">
          <svg class="ico" viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="8" cy="8" r="2.2" fill="currentColor"/><path d="M4.6 4.6a4.8 4.8 0 0 0 0 6.8M11.4 4.6a4.8 4.8 0 0 1 0 6.8" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>
        </button>
        <button id="btn-refresh" class="icon-btn" type="button" title="Refresh now" aria-label="Refresh">
          <svg class="ico" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M13 8a5 5 0 1 1-1.35-3.4M13 3.2v2.4h-2.4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </button>
      </div>
    </header>

    <div class="telemetry-bar">
      <div id="quota-strip" class="quota-strip">
        <span class="quota-placeholder">Reading quota…</span>
      </div>
      <div class="seg-control" role="tablist" aria-label="View scope">
        <button id="mode-all" class="seg-btn active" type="button" role="tab" aria-selected="true">All</button>
        <button id="mode-latest" class="seg-btn" type="button" role="tab" aria-selected="false">Latest</button>
      </div>
    </div>

    <div id="live-banner" class="live-banner" hidden>
      <span class="live-pulse" aria-hidden="true"></span>
      <span id="live-banner-text" class="live-banner-text"></span>
    </div>

    <main id="feed" class="feed"></main>

    <footer id="composer" class="composer">
      <div class="composer-box">
        <textarea id="composer-input" class="composer-input" rows="1" placeholder="Message Codex directly…" aria-label="Message Codex"></textarea>
        <div class="composer-bar">
          <div class="composer-left">
            <button id="composer-sandbox" class="composer-pill" type="button" title="Toggle sandbox mode">Read-only</button>
            <span id="composer-target" class="composer-target"></span>
          </div>
          <div class="composer-right">
            <span class="composer-hint">Ctrl+Enter</span>
            <button id="composer-send" class="send-btn" type="button" disabled>
              <span id="composer-send-label">Send</span>
              <svg class="ico ico-sm" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M8 12.5V3.5M4.5 7 8 3.5 11.5 7" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
            </button>
          </div>
        </div>
      </div>
    </footer>
  </div>

  <!-- Anchored fixed popovers (escape overflow containers cleanly) -->
  <div id="thread-popover" class="popover" role="listbox" hidden></div>
  <div id="new-thread-popover" class="popover popover-new" role="dialog" aria-label="New channel" hidden></div>
  <div id="config-popover" class="popover popover-config" role="dialog" aria-label="Model & reasoning settings" hidden></div>

  <div id="toast" class="toast" role="status" aria-live="polite"></div>
  <script type="module">${jsCode}</script>
</body>
</html>
`;

const outPath = path.join(distDir, "app.html");
fs.writeFileSync(outPath, html, "utf8");
console.log(`Built ${outPath} (${(Buffer.byteLength(html, "utf8") / 1024).toFixed(1)} KiB)`);
