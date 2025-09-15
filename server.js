// server.js
// Self-contained Node.js app that streams videos from a PUBLIC Google Drive folder.
// Paste the folder link/ID in the frontend. No env vars needed.

const express = require("express");
const fetch = global.fetch || require("node-fetch"); // for Node <18
const app = express();
const PORT = 3000;

// === Helpers ===
function extractFolderId(linkOrId) {
  // Accepts a full link like https://drive.google.com/drive/folders/XXXXX
  // or just the raw folder ID
  const match = String(linkOrId).match(/[-\w]{10,}/);
  return match ? match[0] : null;
}
const DRIVE_API_BASE = "https://www.googleapis.com/drive/v3";
const LIST_PAGE_SIZE = 1000;

function driveUrl(path, params = {}) {
  const url = new URL(`${DRIVE_API_BASE}${path}`);
  Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));
  return url.toString();
}

async function listAllFilesInFolder(folderId) {
  let files = [];
  let pageToken = null;
  do {
    const q = `'${folderId}' in parents and trashed = false`;
    let url = driveUrl("/files", {
      q,
      pageSize: LIST_PAGE_SIZE,
      fields: "nextPageToken, files(id, name, mimeType, size)",
    });
    if (pageToken) url += `&pageToken=${pageToken}`;
    const r = await fetch(url);
    if (!r.ok) throw new Error(`Drive API error ${r.status}`);
    const data = await r.json();
    files = files.concat(data.files || []);
    pageToken = data.nextPageToken;
  } while (pageToken);
  files.sort((a, b) => (a.name || "").localeCompare(b.name || ""));
  return files;
}

async function getFileMeta(id) {
  const url = driveUrl(`/files/${id}`, { fields: "id,name,size,mimeType" });
  const r = await fetch(url);
  if (!r.ok) throw new Error(`Drive meta error ${r.status}`);
  return r.json();
}

// === Routes ===

// Homepage: input for folder link
app.get("/", (req, res) => {
  res.send(`<!doctype html>
  <html>
  <head>
    <meta charset="utf-8">
    <title>Drive Folder Viewer</title>
    <style>
      body { font-family: Arial, sans-serif; padding: 20px; }
      input { padding: 8px; width: 60%; }
      button { padding: 8px 12px; }
    </style>
    <script>
      function loadFolder() {
        const link = document.getElementById("fld").value.trim();
        if (!link) return alert("Paste a folder link or ID");
        const id = link.match(/[-\\w]{10,}/);
        if (!id) return alert("Invalid folder link/ID");
        window.location = "/folder/" + id[0];
      }
    </script>
  </head>
  <body>
    <h2>Google Drive Folder Viewer</h2>
    <p>Paste a public Google Drive folder link or ID:</p>
    <input id="fld" placeholder="https://drive.google.com/drive/folders/XXXX" />
    <button onclick="loadFolder()">Open</button>
  </body>
  </html>`);
});

// Folder view: list files
app.get("/folder/:fid", async (req, res) => {
  const folderId = extractFolderId(req.params.fid);
  if (!folderId) return res.status(400).send("Invalid folder ID");

  try {
    const files = await listAllFilesInFolder(folderId);
    const rows = files.map((f) => {
      const isVideo = (f.mimeType || "").startsWith("video/");
      return `<tr>
        <td>${f.name}</td>
        <td>${f.mimeType}</td>
        <td>${isVideo ? `<a href="/view/${f.id}">Watch</a>` : `<a href="/download/${f.id}">Download</a>`}</td>
      </tr>`;
    }).join("\n");

    res.send(`<!doctype html>
    <html>
    <head>
      <meta charset="utf-8">
      <title>Folder ${folderId}</title>
      <style>
        body { font-family: Arial, sans-serif; padding: 20px; }
        table { width: 100%; border-collapse: collapse; }
        td, th { border: 1px solid #ddd; padding: 8px; }
        tr:hover { background: #f5f5f5; }
      </style>
    </head>
    <body>
      <h2>Folder: ${folderId} (${files.length} files)</h2>
      <table>
        <thead><tr><th>Name</th><th>Type</th><th>Action</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      <p><a href="/">Back</a></p>
    </body>
    </html>`);
  } catch (err) {
    res.status(500).send("Error: " + err.message);
  }
});

// Video viewer
app.get("/view/:id", async (req, res) => {
  try {
    const meta = await getFileMeta(req.params.id);
    if (!(meta.mimeType || "").startsWith("video/")) {
      return res.send(`<p>${meta.name} is not a video. <a href="/download/${meta.id}">Download</a></p>`);
    }
    res.send(`<!doctype html>
    <html>
    <head>
      <meta charset="utf-8">
      <title>${meta.name}</title>
      <style>
        body { margin:0; background:#000; display:flex; justify-content:center; align-items:center; height:100vh; }
        video { max-width:95%; max-height:95%; }
      </style>
    </head>
    <body>
      <video controls autoplay>
        <source src="/stream/${meta.id}" type="${meta.mimeType}">
        Your browser does not support video.
      </video>
    </body>
    </html>`);
  } catch (err) {
    res.status(500).send("Error: " + err.message);
  }
});

// Stream video with Range
app.get("/stream/:id", async (req, res) => {
  try {
    const meta = await getFileMeta(req.params.id);
    const range = req.headers.range;
    if (!range) return res.status(400).send("Requires Range header");

    const url = driveUrl(`/files/${req.params.id}`, { alt: "media" });
    const upstream = await fetch(url, { headers: { Range: range } });
    if (!upstream.ok && upstream.status !== 206) {
      const txt = await upstream.text();
      return res.status(upstream.status).send(txt);
    }

    res.writeHead(upstream.status, {
      "Content-Type": meta.mimeType,
      "Content-Range": upstream.headers.get("content-range") || "",
      "Accept-Ranges": "bytes",
      "Content-Length": upstream.headers.get("content-length") || "",
    });

    upstream.body.pipe(res);
  } catch (err) {
    res.status(500).send("Error: " + err.message);
  }
});

// Optional: download
app.get("/download/:id", async (req, res) => {
  try {
    const meta = await getFileMeta(req.params.id);
    const url = driveUrl(`/files/${req.params.id}`, { alt: "media" });
    const upstream = await fetch(url);
    if (!upstream.ok) {
      const txt = await upstream.text();
      return res.status(upstream.status).send(txt);
    }
    res.setHeader("Content-Disposition", `attachment; filename="${encodeURIComponent(meta.name)}"`);
    res.setHeader("Content-Type", meta.mimeType || "application/octet-stream");
    upstream.body.pipe(res);
  } catch (err) {
    res.status(500).send("Error: " + err.message);
  }
});

app.listen(PORT, () => {
  console.log(`🚀 Server running at http://localhost:${PORT}`);
});
