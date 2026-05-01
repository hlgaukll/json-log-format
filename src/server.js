const path = require("path");
const fs = require("fs");
const express = require("express");
const compression = require("compression");
const helmet = require("helmet");
const morgan = require("morgan");
const chokidar = require("chokidar");

const app = express();
const PORT = Number(process.env.PORT || 8080);
const publicDir = path.join(__dirname, "..", "public");
const LOG_DIR = path.resolve(process.env.LOG_DIR || path.join(__dirname, "..", "sample-logs"));
const LOG_EXTENSIONS = /\.(log|jsonl|json|txt|ndjson)$/i;
const MAX_FILE_SIZE = 50 * 1024 * 1024; // 50 MB
const ROOT_SENTINEL = "_root_"; // virtual folder name for files directly in LOG_DIR

function safePath(...parts) {
  const resolved = path.resolve(path.join(LOG_DIR, ...parts));
  const base = path.resolve(LOG_DIR);
  if (resolved !== base && !resolved.startsWith(base + path.sep)) {
    throw Object.assign(new Error("Forbidden"), { status: 403 });
  }
  return resolved;
}

// Resolves a folder param to an absolute path; ROOT_SENTINEL maps to LOG_DIR itself.
function folderPath(param) {
  return param === ROOT_SENTINEL ? path.resolve(LOG_DIR) : safePath(param);
}

// Resolves folder + file, correctly handling ROOT_SENTINEL (file lives directly in LOG_DIR).
function resolveFile(folder, file) {
  return folder === ROOT_SENTINEL ? safePath(file) : safePath(folder, file);
}

// Shared: enumerate log files in a folder, sorted oldest-first.
// Throws with err.code === "ENOENT" if folder doesn't exist.
async function listLogFiles(folderPath) {
  const entries = await fs.promises.readdir(folderPath, { withFileTypes: true });
  const stats = await Promise.all(
    entries
      .filter(e => e.isFile() && LOG_EXTENSIONS.test(e.name))
      .map(async e => {
        const fp = path.join(folderPath, e.name);
        const st = await fs.promises.stat(fp);
        return { name: e.name, path: fp, size: st.size, mtime: st.mtimeMs };
      })
  );
  return stats.sort((a, b) => a.mtime - b.mtime);
}

function setupSSE(res) {
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders();
}

app.disable("x-powered-by");
app.use(helmet({ contentSecurityPolicy: false }));
app.use(compression());
app.use(morgan("combined"));
app.use(express.static(publicDir, { maxAge: "1d", etag: true }));

app.get("/healthz", (_req, res) => res.status(200).json({ ok: true }));

// ── List top-level folders ────────────────────────────────────────────────────
app.get("/api/folders", async (_req, res) => {
  try {
    let entries;
    try {
      entries = await fs.promises.readdir(LOG_DIR, { withFileTypes: true });
    } catch (err) {
      if (err.code === "ENOENT") return res.json({ folders: [], logDir: LOG_DIR });
      throw err;
    }
    const folders = await Promise.all(
      entries.filter(e => e.isDirectory()).map(async e => {
        let fileCount = 0;
        try {
          const files = await fs.promises.readdir(path.join(LOG_DIR, e.name));
          fileCount = files.filter(f => LOG_EXTENSIONS.test(f)).length;
        } catch (_) {}
        return { name: e.name, fileCount };
      })
    );
    folders.sort((a, b) => a.name.localeCompare(b.name));

    // Prepend a virtual root entry if there are log files directly in LOG_DIR
    const rootFileCount = entries.filter(e => e.isFile() && LOG_EXTENSIONS.test(e.name)).length;
    if (rootFileCount > 0) folders.unshift({ name: ROOT_SENTINEL, fileCount: rootFileCount });

    res.json({ folders, logDir: LOG_DIR });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── List files in a folder ────────────────────────────────────────────────────
app.get("/api/folders/:folder", async (req, res) => {
  try {
    const fp = folderPath(req.params.folder);
    const files = await listLogFiles(fp);
    files.sort((a, b) => b.mtime - a.mtime); // newest first for display
    res.json({ files: files.map(({ name, size, mtime }) => ({ name, size, mtime })) });
  } catch (err) {
    if (err.code === "ENOENT") return res.status(404).json({ error: "Folder not found" });
    res.status(err.status || 500).json({ error: err.message });
  }
});

// ── Read all files in a folder (concatenated, chronological) ─────────────────
app.get("/api/read/:folder", async (req, res) => {
  try {
    const fp = folderPath(req.params.folder);
    const files = await listLogFiles(fp); // already oldest-first
    const totalSize = files.reduce((s, f) => s + f.size, 0);
    if (totalSize > MAX_FILE_SIZE) {
      return res.status(413).json({
        error: `Total size too large (${(totalSize / 1e6).toFixed(1)} MB > 50 MB limit)`,
        files: files.map(f => f.name),
      });
    }
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("X-File-Count", files.length);
    res.setHeader("X-Total-Size", totalSize);
    const parts = await Promise.all(files.map(f => fs.promises.readFile(f.path, "utf-8")));
    res.send(parts.map(c => c.replace(/\n$/, "")).join("\n"));
  } catch (err) {
    if (err.code === "ENOENT") return res.status(404).json({ error: "Folder not found" });
    res.status(err.status || 500).json({ error: err.message });
  }
});

// ── Read a log file ───────────────────────────────────────────────────────────
app.get("/api/read/:folder/:file", async (req, res) => {
  try {
    const filePath = resolveFile(req.params.folder, req.params.file);
    const stat = await fs.promises.stat(filePath);
    if (stat.size > MAX_FILE_SIZE) {
      return res.status(413).json({ error: `File too large (${(stat.size / 1e6).toFixed(1)} MB > 50 MB limit)` });
    }
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.sendFile(filePath);
  } catch (err) {
    if (err.code === "ENOENT") return res.status(404).json({ error: "File not found" });
    res.status(err.status || 500).json({ error: err.message });
  }
});

// ── SSE: tail a file (new appended lines) ─────────────────────────────────────
app.get("/api/stream/:folder/:file", (req, res) => {
  let filePath;
  try { filePath = resolveFile(req.params.folder, req.params.file); }
  catch (err) { return res.status(403).json({ error: err.message }); }

  setupSSE(res);

  let fileSize = 0;
  try { fileSize = fs.statSync(filePath).size; } catch (_) {}

  const watcher = chokidar.watch(filePath, { persistent: true });

  watcher.on("change", () => {
    try {
      const newSize = fs.statSync(filePath).size;
      if (newSize > fileSize) {
        const delta = newSize - fileSize;
        const fd = fs.openSync(filePath, "r");
        const buf = Buffer.alloc(delta);
        fs.readSync(fd, buf, 0, delta, fileSize);
        fs.closeSync(fd);
        fileSize = newSize;
        const lines = buf.toString("utf-8").split("\n").filter(l => l.trim());
        if (lines.length) res.write(`data: ${JSON.stringify({ type: "lines", lines })}\n\n`);
      } else if (newSize < fileSize) {
        fileSize = newSize;
        res.write(`data: ${JSON.stringify({ type: "reset" })}\n\n`);
      }
    } catch (_) {}
  });

  const heartbeat = setInterval(() => res.write(": heartbeat\n\n"), 15000);
  req.on("close", () => { clearInterval(heartbeat); watcher.close().catch(() => {}); });
});

// ── SSE: watch folder for new/changed files ───────────────────────────────────
app.get("/api/watch/:folder", (req, res) => {
  let fp;
  try { fp = folderPath(req.params.folder); }
  catch (err) { return res.status(403).json({ error: err.message }); }

  setupSSE(res);

  const watcher = chokidar.watch(fp, {
    persistent: true,
    ignoreInitial: true,
    depth: 0,
    awaitWriteFinish: { stabilityThreshold: 500, pollInterval: 100 }
  });

  const sendEvent = (type, changedPath) => {
    const name = path.basename(changedPath);
    if (!LOG_EXTENSIONS.test(name)) return;
    let size = 0;
    try { size = fs.statSync(changedPath).size; } catch (_) {}
    res.write(`data: ${JSON.stringify({ type, name, size, mtime: Date.now() })}\n\n`);
  };

  watcher.on("add", p => sendEvent("file_added", p));
  watcher.on("change", p => sendEvent("file_changed", p));

  const heartbeat = setInterval(() => res.write(": heartbeat\n\n"), 15000);
  req.on("close", () => { clearInterval(heartbeat); watcher.close().catch(() => {}); });
});

// ── SPA fallback ──────────────────────────────────────────────────────────────
app.get("*", (_req, res) => res.sendFile(path.join(publicDir, "index.html")));

app.listen(PORT, () => {
  console.log(`json-log-viewer-node listening on port ${PORT}`);
  console.log(`Log directory: ${LOG_DIR}`);
});
