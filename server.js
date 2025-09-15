// server.js
// Stream Google Drive videos via your own Node.js server
// Backend only talks to Google Drive API, frontend never hits drive.google.com

const express = require("express");
const { google } = require("googleapis");
const fs = require("fs");

const app = express();
const PORT = process.env.PORT || 3000;

// === GOOGLE DRIVE API CONFIG ===
const CREDENTIALS = require("./credentials.json"); // download from Google API Console
const TOKEN_PATH = "token.json";

const { client_secret, client_id, redirect_uris } = CREDENTIALS.installed;
const oAuth2Client = new google.auth.OAuth2(
  client_id,
  client_secret,
  redirect_uris[0]
);

// Load token
if (fs.existsSync(TOKEN_PATH)) {
  oAuth2Client.setCredentials(JSON.parse(fs.readFileSync(TOKEN_PATH)));
} else {
  console.log("Run auth first: node server.js auth");
  process.exit(1);
}

const drive = google.drive({ version: "v3", auth: oAuth2Client });

// === ROUTES ===

// 1. Simple file list
app.get("/files", async (req, res) => {
  try {
    const response = await drive.files.list({
      q: "mimeType contains 'video/'",
      pageSize: 10,
      fields: "files(id, name, mimeType)",
    });
    res.json(response.data.files);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 2. Video streaming endpoint
app.get("/stream/:id", async (req, res) => {
  try {
    const fileId = req.params.id;
    const range = req.headers.range;

    const file = await drive.files.get(
      { fileId, fields: "size, name, mimeType" }
    );
    const fileSize = file.data.size;

    if (!range) {
      return res.status(400).send("Requires Range header");
    }

    const parts = range.replace(/bytes=/, "").split("-");
    const start = parseInt(parts[0], 10);
    const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;

    const chunkSize = end - start + 1;

    res.writeHead(206, {
      "Content-Range": `bytes ${start}-${end}/${fileSize}`,
      "Accept-Ranges": "bytes",
      "Content-Length": chunkSize,
      "Content-Type": file.data.mimeType,
    });

    const response = await drive.files.get(
      { fileId, alt: "media" },
      { responseType: "stream" }
    );

    response.data.on("error", (err) => {
      console.error("Stream error:", err);
      res.end();
    });

    response.data.pipe(res);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 3. Simple HTML viewer
app.get("/view/:id", (req, res) => {
  const fileId = req.params.id;
  res.send(`
    <!DOCTYPE html>
    <html>
    <head>
      <title>Video Viewer</title>
      <style>
        body { margin:0; background:#000; display:flex; justify-content:center; align-items:center; height:100vh; }
        video { width:80%; height:auto; max-height:90vh; border:2px solid #fff; border-radius:10px; }
      </style>
    </head>
    <body>
      <video controls autoplay>
        <source src="/stream/${fileId}" type="video/mp4">
        Your browser does not support video playback.
      </video>
    </body>
    </html>
  `);
});

app.listen(PORT, () =>
  console.log(`🚀 Server running at http://localhost:${PORT}`)
);
