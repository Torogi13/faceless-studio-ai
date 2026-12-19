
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

app.use(express.json({ limit: "1mb" }));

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

function requireMagicHour(req, res, next) {
  if (!process.env.MAGIC_HOUR_API_KEY) {
    return res.status(503).json({
      error: "Magic Hour API key is missing from Render."
    });
  }
  next();
}

async function magicHourRequest(endpoint, options = {}) {
  const response = await fetch(
    "https://api.magichour.ai" + endpoint,
    {
      ...options,
      headers: {
        "Authorization": `Bearer ${process.env.MAGIC_HOUR_API_KEY}`,
        "Content-Type": "application/json",
        ...(options.headers || {})
      }
    }
  );

  const data = await response.json();

  if (!response.ok) {
    const error = new Error(
      data.message || data.error || "Magic Hour request failed."
    );
    error.status = response.status;
    throw error;
  }

  return data;
}

app.get("/api/config", (_req, res) => {
  res.json({
    configured: missing.length === 0,
    missing,
    magicHourConfigured: Boolean(process.env.MAGIC_HOUR_API_KEY)
  });
});

// GOOGLE AUTHENTICATION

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
    res.status(500).send("YouTube connection failed. Please try again.");
  }
});

// YOUTUBE CHANNEL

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

// AUTOMATION STATUS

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

// GENERATE VIDEO

app.post("/api/generate-video", requireAuth, requireMagicHour, async (req, res) => {
  try {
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

    const data = await magicHourRequest("/v1/text-to-video", {
      method: "POST",
      body: JSON.stringify({
        end_seconds: duration,
        aspect_ratio: aspectRatio,
        model: "ltx-2.5",
        resolution: "480p",
        audio: true,
        style: { prompt }
      })
    });

    res.json({
      success: true,
      projectId: data.id,
      creditsCharged: data.credits_charged
    });
  } catch (e) {
    console.error("Video generation failed:", e.message);
    res.status(e.status || 500).json({
      error: e.message || "Could not start video generation."
    });
  }
});

// CHECK VIDEO

app.get("/api/video-status/:id", requireAuth, requireMagicHour, async (req, res) => {
  try {
    const id = encodeURIComponent(req.params.id);

    const data = await magicHourRequest(
      `/v1/video-projects/${id}`,
      { method: "GET" }
    );

    res.json({
      projectId: data.id,
      status: data.status,
      downloads: data.downloads || []
    });
  } catch (e) {
    console.error("Video status failed:", e.message);
    res.status(e.status || 500).json({
      error: e.message || "Could not check video status."
    });
  }
});

// LIST AVAILABLE VOICES

app.get("/api/voices", requireAuth, requireMagicHour, async (_req, res) => {
  try {
    const data = await magicHourRequest("/v1/voices", {
      method: "GET"
    });

    res.json({
      voices: data.voices || [],
      nextCursor: data.next_cursor || null
    });
  } catch (e) {
    console.error("Voice list failed:", e.message);
    res.status(e.status || 500).json({
      error: e.message || "Could not load voices."
    });
  }
});

// GENERATE AI VOICEOVER

app.post("/api/generate-voice", requireAuth, requireMagicHour, async (req, res) => {
  try {
    const prompt = String(req.body.prompt || "").trim();
    const voiceName = String(req.body.voiceName || "").trim();
    const language = String(req.body.language || "english").toLowerCase();

    const speed = Number(req.body.speed || 1);

    if (!prompt) {
      return res.status(400).json({
        error: "Enter your narration script first."
      });
    }

    if (prompt.length > 10000) {
      return res.status(400).json({
        error: "Your script must be 10,000 characters or fewer."
      });
    }

    if (!/^cv-\d{4}$/.test(voiceName)) {
      return res.status(400).json({
        error: "Choose a valid preset voice."
      });
    }

    if (!Number.isFinite(speed) || speed < 0.75 || speed > 1.3) {
      return res.status(400).json({
        error: "Voice speed must be between 0.75 and 1.30."
      });
    }

    const supportedLanguages = [
      "auto", "english", "filipino", "tagalog", "spanish",
      "french", "german", "japanese", "korean", "hindi",
      "portuguese", "italian", "chinese", "arabic",
      "indonesian", "thai", "vietnamese"
    ];

    if (!supportedLanguages.includes(language)) {
      return res.status(400).json({
        error: "Choose a supported language."
      });
    }

    const data = await magicHourRequest("/v1/ai-voice-generator", {
      method: "POST",
      body: JSON.stringify({
        name: "Faceless Studio AI Voiceover",
        style: {
          prompt,
          voice_name: voiceName,
          language,
          speed
        }
      })
    });

    res.json({
      success: true,
      projectId: data.id,
      creditsCharged: data.credits_charged,
      message: "Voice generation started."
    });

  } catch (e) {
    console.error("Voice generation failed:", e.message);
    res.status(e.status || 500).json({
      error: e.message || "Could not generate voiceover."
    });
  }
});

// CHECK VOICEOVER STATUS

app.get("/api/voice-status/:id", requireAuth, requireMagicHour, async (req, res) => {
  try {
    const id = encodeURIComponent(req.params.id);

    const data = await magicHourRequest(
      `/v1/audio-projects/${id}`,
      { method: "GET" }
    );

    res.json({
      projectId: data.id,
      status: data.status,
      downloads: data.downloads || []
    });

  } catch (e) {
    console.error("Voice status failed:", e.message);
    res.status(e.status || 500).json({
      error: e.message || "Could not check voiceover status."
    });
  }
});

app.listen(PORT, () => {
  console.log(`Faceless Studio AI running on port ${PORT}`);
});
