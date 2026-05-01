/* File Browser — folder browsing + SSE streaming integration */
const FileBrowser = (() => {
  let currentFolder = null;
  let streamSSE = null;
  let watchSSE = null;
  let streamTarget = null;
  let streamBuffer = [];
  let streamFlushTimer = null;
  let streamLineCount = 0;

  // ── Utilities ────────────────────────────────────────────────────────────────

  function fmtSize(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / 1048576).toFixed(1)} MB`;
  }

  function fmtDate(ms) { return new Date(ms).toLocaleString(); }
  function el(id) { return document.getElementById(id); }

  function escHtml(s) {
    return String(s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;")
      .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  function safeId(name) {
    return String(name).replace(/[^a-zA-Z0-9_-]/g, "_");
  }

  function setStatus(msg, isError) {
    const node = el("fb-status");
    if (!node) return;
    node.textContent = msg;
    node.style.color = isError ? "var(--danger)" : "var(--text-3)";
  }

  function setStreamStatus(msg) {
    const node = el("fb-stream-status");
    if (node) node.textContent = msg;
  }

  function fbMsg(msg, modifier = "") {
    return `<div class="fb-placeholder${modifier ? ` fb-placeholder--${modifier}` : ""}">${escHtml(msg)}</div>`;
  }
  const fbSpinner = msg => fbMsg(msg);
  const fbEmpty   = msg => fbMsg(msg, "muted");
  const fbError   = msg => fbMsg(msg, "error");

  // ── Fetch, set textarea, and parse ───────────────────────────────────────────

  async function fetchAndLoad(url) {
    const resp = await fetch(url);
    if (!resp.ok) {
      const body = await resp.json().catch(() => ({ error: resp.statusText }));
      throw new Error(body.error);
    }
    const text = await resp.text();
    el("logInput").value = text;
    if (typeof parseAndDisplay === "function") parseAndDisplay();
    return { resp, text };
  }

  // ── Folders ──────────────────────────────────────────────────────────────────

  async function loadFolders() {
    el("fb-folders").innerHTML = fbSpinner("Loading folders…");
    try {
      const resp = await fetch("/api/folders");
      if (!resp.ok) throw new Error(await resp.text());
      const { folders, logDir } = await resp.json();
      el("fb-log-dir").textContent = logDir;
      renderFolders(folders);
    } catch (err) {
      el("fb-folders").innerHTML = fbError(err.message);
    }
  }

  function renderFolders(folders) {
    if (!folders.length) {
      el("fb-folders").innerHTML = fbEmpty("No folders found in log directory.");
      return;
    }
    el("fb-folders").innerHTML = folders.map(f => `
      <div class="fb-folder-row${currentFolder === f.name ? " fb-folder-row--active" : ""}"
           data-folder="${escHtml(f.name)}">
        <span class="fb-folder-icon">${f.name === "_root_" ? "📂" : "📁"}</span>
        <span class="fb-folder-name">${f.name === "_root_" ? "(root)" : escHtml(f.name)}</span>
        <span class="fb-folder-count">${f.fileCount}</span>
      </div>`).join("");

    el("fb-folders").querySelectorAll(".fb-folder-row").forEach(row => {
      row.addEventListener("click", () => selectFolder(row.dataset.folder));
    });
  }

  // ── Files ─────────────────────────────────────────────────────────────────────

  async function selectFolder(folderName) {
    if (watchSSE) { watchSSE.close(); watchSSE = null; }
    currentFolder = folderName;

    // Toggle active class in-place — no need to re-fetch the folder list
    el("fb-folders").querySelectorAll(".fb-folder-row").forEach(row => {
      row.classList.toggle("fb-folder-row--active", row.dataset.folder === folderName);
    });

    el("fb-files-title").textContent = folderName;
    el("fb-files").innerHTML = fbSpinner("Loading files…");

    try {
      const resp = await fetch(`/api/folders/${encodeURIComponent(folderName)}`);
      if (!resp.ok) throw new Error((await resp.json()).error);
      const { files } = await resp.json();
      renderFiles(folderName, files);
      startFolderWatch(folderName);
    } catch (err) {
      el("fb-files").innerHTML = fbError(err.message);
    }
  }

  function renderFiles(folderName, files) {
    const container = el("fb-files");
    const loadAllBtn = el("fb-load-all-btn");
    if (loadAllBtn) loadAllBtn.style.display = files.length ? "" : "none";

    if (!files.length) {
      container.innerHTML = fbEmpty("No log files in this folder.");
      return;
    }

    container.innerHTML = `
      <table class="fb-table">
        <thead>
          <tr>
            <th>File</th>
            <th class="fb-th-r">Size</th>
            <th class="fb-th-r">Modified</th>
            <th class="fb-th-r">Actions</th>
          </tr>
        </thead>
        <tbody>
          ${files.map(f => {
            const sid = safeId(f.name);
            const isStreaming = streamTarget &&
              streamTarget.folder === folderName &&
              streamTarget.file === f.name;
            return `
            <tr id="fb-row-${sid}">
              <td class="fb-td-file">📄 <span title="${escHtml(f.name)}">${escHtml(f.name)}</span></td>
              <td class="fb-td-r">${fmtSize(f.size)}</td>
              <td class="fb-td-r">${fmtDate(f.mtime)}</td>
              <td class="fb-td-r fb-td-actions">
                <button class="fb-btn fb-btn--load"
                        data-folder="${escHtml(folderName)}"
                        data-file="${escHtml(f.name)}">Load</button>
                <button class="fb-btn ${isStreaming ? "fb-btn--stop" : "fb-btn--stream"}"
                        id="fb-stream-btn-${sid}"
                        data-folder="${escHtml(folderName)}"
                        data-file="${escHtml(f.name)}">${isStreaming ? "Stop" : "Stream"}</button>
              </td>
            </tr>`;
          }).join("")}
        </tbody>
      </table>`;

    container.querySelectorAll(".fb-btn--load").forEach(btn => {
      btn.addEventListener("click", () => loadFile(btn.dataset.folder, btn.dataset.file));
    });
    container.querySelectorAll(".fb-btn--stream, .fb-btn--stop").forEach(btn => {
      btn.addEventListener("click", () => toggleStream(btn.dataset.folder, btn.dataset.file));
    });
  }

  // ── Load all / Load file ──────────────────────────────────────────────────────

  async function loadAllFiles() {
    if (!currentFolder) return;
    const btn = el("fb-load-all-btn");
    if (btn) { btn.disabled = true; btn.textContent = "Loading…"; }
    setStatus(`Loading all files in ${currentFolder}…`);
    try {
      const { resp } = await fetchAndLoad(`/api/read/${encodeURIComponent(currentFolder)}`);
      const fileCount = resp.headers.get("X-File-Count") || "?";
      const totalSize = Number(resp.headers.get("X-Total-Size") || 0);
      setStatus(`Loaded ${fileCount} files from ${currentFolder}  (${fmtSize(totalSize)})`);
    } catch (err) {
      setStatus(`Error: ${err.message}`, true);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = "⬇ Load All"; }
    }
  }

  async function loadFile(folder, file) {
    setStatus(`Loading ${folder}/${file}…`);
    try {
      const { text } = await fetchAndLoad(
        `/api/read/${encodeURIComponent(folder)}/${encodeURIComponent(file)}`
      );
      setStatus(`Loaded ${folder}/${file}  (${fmtSize(text.length)})`);
    } catch (err) {
      setStatus(`Error: ${err.message}`, true);
    }
  }

  // ── Streaming ─────────────────────────────────────────────────────────────────

  function toggleStream(folder, file) {
    if (streamTarget && streamTarget.folder === folder && streamTarget.file === file) {
      stopStream();
    } else {
      startStream(folder, file);
    }
  }

  function startStream(folder, file) {
    stopStream();
    streamTarget = { folder, file };
    streamLineCount = 0;
    setStreamBtnState(file, true);
    setStreamStatus(`🔴 Streaming ${folder}/${file}`);
    setStatus(`Streaming new lines from ${folder}/${file}…`);

    streamSSE = new EventSource(
      `/api/stream/${encodeURIComponent(folder)}/${encodeURIComponent(file)}`
    );

    streamSSE.onmessage = e => {
      try {
        const msg = JSON.parse(e.data);
        if (msg.type === "lines" && msg.lines.length) {
          streamBuffer.push(...msg.lines);
          streamLineCount += msg.lines.length;
          setStreamStatus(`🔴 Streaming ${folder}/${file}  +${streamLineCount} lines`);
          scheduleFlush();
        } else if (msg.type === "reset") {
          el("logInput").value = "";
          streamBuffer = [];
          streamLineCount = 0;
          setStatus("File was rotated/truncated — waiting for new content…");
        }
      } catch (_) {}
    };

    streamSSE.onerror = () => setStatus("Stream connection error — reconnecting…", true);
  }

  function stopStream() {
    if (streamFlushTimer) { clearTimeout(streamFlushTimer); streamFlushTimer = null; }
    if (streamSSE) { streamSSE.close(); streamSSE = null; }
    if (streamTarget) {
      setStreamBtnState(streamTarget.file, false);
      streamTarget = null;
    }
    streamBuffer = [];
    streamLineCount = 0;
    setStreamStatus("");
  }

  function scheduleFlush() {
    if (streamFlushTimer) return;
    streamFlushTimer = setTimeout(flushBuffer, 1500);
  }

  function flushBuffer() {
    streamFlushTimer = null;
    if (!streamBuffer.length) return;
    const newLines = streamBuffer.splice(0).join("\n");
    const textarea = el("logInput");
    textarea.value = textarea.value ? `${textarea.value}\n${newLines}` : newLines;
    if (typeof parseAndDisplay === "function") parseAndDisplay();
  }

  function setStreamBtnState(file, active) {
    const btn = el(`fb-stream-btn-${safeId(file)}`);
    if (!btn) return;
    btn.textContent = active ? "Stop" : "Stream";
    btn.className = `fb-btn ${active ? "fb-btn--stop" : "fb-btn--stream"}`;
  }

  // ── Watch folder ──────────────────────────────────────────────────────────────

  function startFolderWatch(folderName) {
    watchSSE = new EventSource(`/api/watch/${encodeURIComponent(folderName)}`);
    watchSSE.onmessage = e => {
      try {
        const msg = JSON.parse(e.data);
        if (msg.type === "file_added") {
          setStatus(`New file detected: ${msg.name}`);
          selectFolder(folderName);
        } else if (msg.type === "file_changed" && !(streamTarget && streamTarget.file === msg.name)) {
          setStatus(`File changed: ${msg.name}  (${fmtSize(msg.size)})`);
        }
      } catch (_) {}
    };
    watchSSE.onerror = () => setStatus("Folder watch connection lost.", true);
  }

  // ── Public API ────────────────────────────────────────────────────────────────

  return {
    init() { loadFolders(); },
    refresh() { loadFolders(); if (currentFolder) selectFolder(currentFolder); },
    selectFolder,
    loadFile,
    loadAllFiles,
    toggleStream,
    stopStream,
  };
})();

document.addEventListener("DOMContentLoaded", () => FileBrowser.init());
