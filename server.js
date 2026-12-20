
require("dotenv").config();

const express = require("express");
const session = require("express-session");
const { google } = require("googleapis");
const path = require("path");
const crypto = require("crypto");
const fs = require("fs");
const { spawn } = require("child_process");
const multer = require("multer");
const ffmpegPath = require("ffmpeg-static");

const app = express();
app.set("trust proxy", 1);

const PORT = process.env.PORT || 3000;

const required = [
  "SESSION_SECRET",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "GOOGLE_REDIRECT_URI"
];

const missing = required.filter(key => !process.env[key]);

// STORAGE

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
const UPLOAD_DIR = path.join(DATA_DIR, "uploads");
const CLIP_DIR = path.join(DATA_DIR, "clips");

for (const dir of [DATA_DIR, UPLOAD_DIR, CLIP_DIR]) {
  fs.mkdirSync(dir, { recursive: true });
}

// MIDDLEWARE

app.use(express.json({ limit: "2mb" }));
app.use(express.urlencoded({ extended: true }));

app.use(session({
  name: "faceless.sid",
  secret: process.env.SESSION_SECRET || "development-only-change-this",
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: 7 * 24 * 60 * 60 * 1000
  }
}));

app.use(express.static(path.join(__dirname, "public")));

// VIDEO UPLOAD

const upload = multer({
  dest: UPLOAD_DIR,
  limits: {
    fileSize: 1024 * 1024 * 1024
  },
  fileFilter: (_req, file, cb) => {
    if (!file.mimetype || !file.mimetype.startsWith("video/")) {
      return cb(new Error("Please upload a valid video file."));
    }
    cb(null, true);
  }
});

// GOOGLE OAUTH

function oauthClient() {
  return new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
    process.env.GOOGLE_REDIRECT_URI
  );
}

function requireAuth(req, res, next) {
  if (!req.session.tokens) {
    return res.status(401).json({
      error: "Connect your YouTube account first."
    });
  }
  next();
}

function getYouTube(req) {
  const auth = oauthClient();

  auth.setCredentials(req.session.tokens);

  auth.on("tokens", tokens => {
    req.session.tokens = {
      ...req.session.tokens,
      ...tokens
    };
  });

  return google.youtube({
    version: "v3",
    auth
  });
}

// FFMPEG PROCESSOR

function runFFmpeg(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath, args);

    let errorText = "";

    child.stderr.on("data", data => {
      errorText += data.toString();
    });

    child.on("error", reject);

    child.on("close", code => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(
          errorText.slice(-1500) || "Video processing failed."
        ));
      }
    });
  });
}

// HEALTH CHECK

app.get("/api/health", (_req, res) => {
  res.json({
    online: true,
    application: "Faceless Studio AI",
    version: "3.0"
  });
});

// CONFIGURATION

app.get("/api/config", (_req, res) => {
  res.json({
    configured: missing.length === 0,
    missing,
    ffmpegAvailable: Boolean(ffmpegPath)
  });
});

// GOOGLE LOGIN

app.get("/auth/google", (req, res) => {
  if (missing.length) {
    return res.status(503).send(
      "Google OAuth is not configured. Check Render environment variables."
    );
  }

  const state = crypto.randomBytes(24).toString("hex");

  req.session.oauthState = state;

  const url = oauthClient().generateAuthUrl({
    access_type: "offline",
    prompt: "consent",
    scope: [
      "https://www.googleapis.com/auth/youtube.readonly",
      "https://www.googleapis.com/auth/youtube.upload"
    ],
    state
  });

  res.redirect(url);
});

// GOOGLE CALLBACK

app.get("/auth/google/callback", async (req, res) => {
  try {
    if (
      !req.query.code ||
      req.query.state !== req.session.oauthState
    ) {
      return res.status(400).send(
        "Invalid Google response. Please connect again."
      );
    }

    const { tokens } = await oauthClient().getToken(
      req.query.code
    );

    req.session.tokens = {
      ...req.session.tokens,
      ...tokens
    };

    delete req.session.oauthState;

    req.session.save(error => {
      if (error) {
        return res.status(500).send(
          "Could not save YouTube connection."
        );
      }

      res.redirect("/");
    });

  } catch (error) {
    console.error("Google login:", error.message);

    res.status(500).send(
      "YouTube connection failed."
    );
  }
});

// CHANNEL INFORMATION

app.get("/api/channel", requireAuth, async (req, res) => {
  try {
    const result = await getYouTube(req).channels.list({
      part: ["snippet", "statistics"],
      mine: true
    });

    const channel = result.data.items?.[0];

    if (!channel) {
      return res.status(404).json({
        error: "No YouTube channel found."
      });
    }

    res.json({
      connected: true,
      title: channel.snippet?.title,
      customUrl: channel.snippet?.customUrl,
      subscribers: channel.statistics?.subscriberCount,
      views: channel.statistics?.viewCount,
      videoCount: channel.statistics?.videoCount
    });

  } catch (error) {
    console.error("Channel:", error.message);

    res.status(500).json({
      error: "Could not load YouTube channel."
    });
  }
});

// YOUTUBE SEARCH
// Returns metadata only. Does not download videos.

app.get("/api/youtube-search", requireAuth, async (req, res) => {
  try {
    const query = String(req.query.q || "").trim();

    if (!query || query.length > 150) {
      return res.status(400).json({
        error: "Enter a search topic."
      });
    }

    const result = await getYouTube(req).search.list({
      part: ["snippet"],
      q: query,
      type: ["video"],
      maxResults: 10,
      order: "viewCount"
    });

    res.json({
      videos: (result.data.items || []).map(video => ({
        videoId: video.id?.videoId,
        title: video.snippet?.title,
        channelTitle: video.snippet?.channelTitle,
        publishedAt: video.snippet?.publishedAt,
        thumbnail: video.snippet?.thumbnails?.medium?.url
      }))
    });

  } catch (error) {
    console.error("YouTube search:", error.message);

    res.status(500).json({
      error: "YouTube search failed."
    });
  }
});

// UPLOAD VIDEO

app.post(
  "/api/videos/upload",
  requireAuth,
  upload.single("video"),
  (req, res) => {
    try {
      if (!req.file) {
        return res.status(400).json({
          error: "Choose a video file."
        });
      }

      const id = crypto.randomUUID();

      const ext = path.extname(
        req.file.originalname || ""
      ) || ".mp4";

      const filename = id + ext.toLowerCase();

      const destination = path.join(
        UPLOAD_DIR,
        filename
      );

      fs.renameSync(req.file.path, destination);

      res.json({
        success: true,
        video: {
          id,
          filename,
          size: req.file.size
        }
      });

    } catch (error) {
      console.error("Upload:", error.message);

      res.status(500).json({
        error: "Video upload failed."
      });
    }
  }
);

// CREATE CLIPS

app.post("/api/clips/create", requireAuth, async (req, res) => {
  const filename = String(req.body.filename || "");

  if (!/^[a-f0-9-]+\.[a-z0-9]{2,5}$/i.test(filename)) {
    return res.status(400).json({
      error: "Invalid video reference."
    });
  }

  const input = path.join(UPLOAD_DIR, filename);

  if (!fs.existsSync(input)) {
    return res.status(404).json({
      error: "Uploaded video not found."
    });
  }

  const start = Number(req.body.startSeconds || 0);
  const duration = Number(req.body.clipSeconds || 30);
  const count = Number(req.body.count || 1);

  const format =
    req.body.format === "landscape"
      ? "landscape"
      : "vertical";

  if (
    !Number.isFinite(start) ||
    start < 0 ||
    !Number.isFinite(duration) ||
    duration < 5 ||
    duration > 180 ||
    !Number.isInteger(count) ||
    count < 1 ||
    count > 10
  ) {
    return res.status(400).json({
      error: "Invalid clipping settings."
    });
  }

  const clips = [];

  try {
    for (let i = 0; i < count; i++) {
      const id = crypto.randomUUID();
      const outputName = id + ".mp4";

      const output = path.join(
        CLIP_DIR,
        outputName
      );

      const clipStart = start + i * duration;

      const videoFilter =
        format === "vertical"
          ? "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920"
          : "scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2";

      await runFFmpeg([
        "-y",
        "-ss", String(clipStart),
        "-i", input,
        "-t", String(duration),
        "-vf", videoFilter,
        "-c:v", "libx264",
        "-preset", "veryfast",
        "-crf", "23",
        "-c:a", "aac",
        "-b:a", "128k",
        "-movflags", "+faststart",
        output
      ]);

      clips.push({
        id,
        filename: outputName,
        downloadUrl: "/api/clips/" + outputName
      });
    }

    res.json({
      success: true,
      message: "Clips created successfully.",
      clips
    });

  } catch (error) {
    console.error("Clip processing:", error.message);

    res.status(500).json({
      error: "Video processing failed. Check your video and server resources."
    });
  }
});

// DOWNLOAD CLIPS

app.get("/api/clips/:filename", requireAuth, (req, res) => {
  const filename = req.params.filename;

  if (!/^[a-f0-9-]+\.mp4$/i.test(filename)) {
    return res.status(400).json({
      error: "Invalid filename."
    });
  }

  const file = path.join(CLIP_DIR, filename);

  if (!fs.existsSync(file)) {
    return res.status(404).json({
      error: "Clip not found."
    });
  }

  res.download(file);
});

// UPLOAD CLIP TO YOUTUBE

app.post("/api/youtube/upload", requireAuth, async (req, res) => {
  try {
    const filename = String(req.body.filename || "");
    const title = String(req.body.title || "").trim().slice(0, 100);
    const description = String(
      req.body.description || ""
    ).trim().slice(0, 5000);

    const privacyStatus = [
      "private",
      "unlisted",
      "public"
    ].includes(req.body.privacyStatus)
      ? req.body.privacyStatus
      : "private";

    if (!/^[a-f0-9-]+\.mp4$/i.test(filename)) {
      return res.status(400).json({
        error: "Invalid clip filename."
      });
    }

    if (!title) {
      return res.status(400).json({
        error: "Enter a video title."
      });
    }

    const file = path.join(CLIP_DIR, filename);

    if (!fs.existsSync(file)) {
      return res.status(404).json({
        error: "Clip not found."
      });
    }

    const result = await getYouTube(req).videos.insert({
      part: ["snippet", "status"],
      requestBody: {
        snippet: {
          title,
          description
        },
        status: {
          privacyStatus,
          selfDeclaredMadeForKids: false
        }
      },
      media: {
        body: fs.createReadStream(file)
      }
    });

    res.json({
      success: true,
      videoId: result.data.id,
      url: "https://www.youtube.com/watch?v=" + result.data.id,
      privacyStatus
    });

  } catch (error) {
    console.error("YouTube upload:", error.message);

    res.status(500).json({
      error: "YouTube upload failed. Check Google API quota and account permissions."
    });
  }
});

// AUTOMATION STATUS

app.get("/api/automation", (_req, res) => {
  res.json({
    status: "assisted",
    upload: "Available",
    clipping: "Available",
    formats: ["Vertical 9:16", "Landscape 16:9"],
    publishing: "Manual approval",
    automaticHighlightDetection: "Not implemented",
    automaticScheduling: "Not implemented",
    automaticCaptions: "Not implemented",
    monetizationGuarantee: false
  });
});

// LOG OUT

app.post("/auth/logout", (req, res) => {
  req.session.destroy(error => {
    if (error) {
      return res.status(500).json({
        error: "Could not log out."
      });
    }

    res.clearCookie("faceless.sid");

    res.json({
      success: true
    });
  });
});

// ERROR HANDLING

app.use((error, _req, res, _next) => {
  console.error("Server error:", error.message);

  res.status(400).json({
    error: error.message || "Request failed."
  });
});

// START SERVER

app.listen(PORT, () => {
  console.log(
    "Faceless Studio AI running on port " + PORT
  );
});
