
require("dotenv").config();

const express = require("express");
const session = require("express-session");
const { google } = require("googleapis");
const path = require("path");
const crypto = require("crypto");

const app = express();
app.set("trust proxy", 1);

const PORT = process.env.PORT || 3000;

const required = [
  "SESSION_SECRET",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "GOOGLE_REDIRECT_URI"
];

const missing = required.filter(k => !process.env[k]);

app.use(express.json());

app.use(session({
  secret: process.env.SESSION_SECRET || "development-only-change-me",
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production"
  }
}));

app.use(express.static(path.join(__dirname, "public")));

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

app.get("/api/config", (_req, res) => {
  res.json({
    configured: missing.length === 0,
    missing,
    magicHourConfigured: Boolean(process.env.MAGIC_HOUR_API_KEY)
  });
});

app.get("/auth/google", (req, res) => {
  if (missing.length) {
    return res.status(503).send(
      "Set up Google OAuth environment variables first."
    );
  }

  const oauth = oauthClient();
  const state = crypto.randomBytes(24).toString("hex");

  req.session.oauthState = state;

  const url = oauth.generateAuthUrl({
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

app.get("/auth/google/callback", async (req, res) => {
  try {
    if (
      !req.query.code ||
      req.query.state !== req.session.oauthState
    ) {
      return res.status(400).send(
        "Invalid OAuth response. Please try connecting again."
      );
    }

    const oauth = oauthClient();
    const { tokens } = await oauth.getToken(req.query.code);

    req.session.tokens = tokens;
    delete req.session.oauthState;

    res.redirect("/");
  } catch (e) {
    console.error("OAuth callback failed:", e.message);

    res.status(500).send(
      "YouTube connection failed. Please try again."
    );
  }
});

app.get("/api/channel", requireAuth, async (req, res) => {
  try {
    const oauth = oauthClient();
    oauth.setCredentials(req.session.tokens);

    oauth.on("tokens", tokens => {
      req.session.tokens = {
        ...req.session.tokens,
        ...tokens
      };
    });

    const yt = google.youtube({
      version: "v3",
      auth: oauth
    });

    const result = await yt.channels.list({
      part: ["snippet", "statistics"],
      mine: true
    });

    const channel = result.data.items?.[0];

    if (!channel) {
      return res.status(404).json({
        error: "No YouTube channel was found for this Google account."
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
  } catch (e) {
    console.error("Channel lookup failed:", e.message);

    res.status(500).json({
      error: "Could not read channel details. Reconnect and try again."
    });
  }
});

app.post("/auth/logout", (req, res) => {
  req.session.destroy(() => {
    res.json({ ok: true });
  });
});

app.get("/api/automation", (_req, res) => {
  res.json({
    status: "prototype",
    videosPerDay: 2,
    formats: ["Shorts", "Long-form"],
    targetMarkets: [
      "United States",
      "United Kingdom",
      "Canada",
      "Australia"
    ],
    nicheStrategy: "AI-assisted research",
    publishing: "Automatic publishing is not yet configured"
  });
});

// Create a video using Magic Hour.
// This starts a paid-credit generation job.
app.post("/api/generate-video", requireAuth, async (req, res) => {
  try {
    const apiKey = process.env.MAGIC_HOUR_API_KEY;

    if (!apiKey) {
      return res.status(503).json({
        error: "Magic Hour API key is missing from Render."
      });
    }

    const prompt = String(req.body.prompt || "").trim();

    if (!prompt) {
      return res.status(400).json({
        error: "Please enter a video prompt."
      });
    }

    const duration = Math.min(
      10,
      Math.max(5, Number(req.body.duration) || 5)
    );

    const aspectRatio =
      req.body.format === "landscape" ? "16:9" : "9:16";

    const response = await fetch(
      "https://api.magichour.ai/v1/text-to-video",
      {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${apiKey}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          end_seconds: duration,
          aspect_ratio: aspectRatio,
          model: "ltx-2.5",
          resolution: "480p",
          audio: true,
          style: {
            prompt
          }
        })
      }
    );

    const data = await response.json();

    if (!response.ok) {
      console.error("Magic Hour error:", data);

      return res.status(response.status).json({
        error: data.message || data.error || "Magic Hour could not start the video."
      });
    }

    res.json({
      success: true,
      message: "Video generation started.",
      projectId: data.id,
      creditsCharged: data.credits_charged
    });
  } catch (e) {
    console.error("Video generation failed:", e.message);

    res.status(500).json({
      error: "Could not start video generation. Please try again."
    });
  }
});

// Check the progress of a Magic Hour video.
app.get("/api/video-status/:id", requireAuth, async (req, res) => {
  try {
    const apiKey = process.env.MAGIC_HOUR_API_KEY;

    if (!apiKey) {
      return res.status(503).json({
        error: "Magic Hour API key is missing from Render."
      });
    }

    const projectId = encodeURIComponent(req.params.id);

    const response = await fetch(
      `https://api.magichour.ai/v1/video-projects/${projectId}`,
      {
        headers: {
          "Authorization": `Bearer ${apiKey}`
        }
      }
    );

    const data = await response.json();

    if (!response.ok) {
      return res.status(response.status).json({
        error: data.message || "Could not check video status."
      });
    }

    res.json({
      projectId: data.id,
      status: data.status,
      downloads: data.downloads || []
    });
  } catch (e) {
    console.error("Video status failed:", e.message);

    res.status(500).json({
      error: "Could not check video status."
    });
  }
});

app.listen(PORT, () => {
  console.log(`Faceless Studio AI running on port ${PORT}`);
});
