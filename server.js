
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

const missing = required.filter(key => !process.env[key]);

app.use(express.json({ limit: "2mb" }));

app.use(session({
  secret: process.env.SESSION_SECRET || "development-only-change-me",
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
      error: "Magic Hour API key is not configured."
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
        Authorization: `Bearer ${process.env.MAGIC_HOUR_API_KEY}`,
        "Content-Type": "application/json",
        ...(options.headers || {})
      }
    }
  );

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    const error = new Error(
      data.message || data.error || "Magic Hour request failed."
    );
    error.status = response.status;
    throw error;
  }

  return data;
}

// BASIC HEALTH CHECK

app.get("/api/health", (_req, res) => {
  res.json({
    online: true,
    application: "Faceless Studio AI",
    version: "2.0"
  });
});

// CONFIGURATION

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
      "Google OAuth is not configured. Check Render environment variables."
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
        "Invalid Google response. Please connect again."
      );
    }

    const oauth = oauthClient();
    const { tokens } = await oauth.getToken(req.query.code);

    req.session.tokens = {
      ...req.session.tokens,
      ...tokens
    };

    delete req.session.oauthState;

    req.session.save(error => {
      if (error) {
        console.error("Session save failed:", error.message);
        return res.status(500).send("Could not save YouTube connection.");
      }

      res.redirect("/");
    });

  } catch (error) {
    console.error("Google authentication failed:", error.message);
    res.status(500).send("YouTube connection failed. Please try again.");
  }
});

// YOUTUBE CHANNEL DETAILS

app.get("/api/channel", requireAuth, async (req, res) => {
  try {
    const oauth = oauthClient();
    oauth.setCredentials(req.session.tokens);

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
    console.error("Channel lookup failed:", error.message);
    res.status(500).json({
      error: "Could not read channel details. Reconnect and try again."
    });
  }
});

// YOUTUBE VIDEO SEARCH
// Searches public video metadata. It does NOT download videos.

app.get("/api/youtube-search", requireAuth, async (req, res) => {
  try {
    const query = String(req.query.q || "").trim();

    if (!query) {
      return res.status(400).json({
        error: "Enter a search topic."
      });
    }

    if (query.length > 150) {
      return res.status(400).json({
        error: "Search topic is too long."
      });
    }

    const oauth = oauthClient();
    oauth.setCredentials(req.session.tokens);

    const yt = google.youtube({
      version: "v3",
      auth: oauth
    });

    const result = await yt.search.list({
      part: ["snippet"],
      q: query,
      type: ["video"],
      maxResults: 10,
      order: "viewCount",
      videoDuration: "medium"
    });

    const videos = (result.data.items || []).map(item => ({
      videoId: item.id?.videoId,
      title: item.snippet?.title,
      channelTitle: item.snippet?.channelTitle,
      channelId: item.snippet?.channelId,
      publishedAt: item.snippet?.publishedAt,
      thumbnail: item.snippet?.thumbnails?.medium?.url
    }));

    res.json({
      success: true,
      videos
    });

  } catch (error) {
    console.error("YouTube search failed:", error.message);
    res.status(500).json({
      error: "YouTube search failed. Check your connection and API quota."
    });
  }
});

// AUTOMATION STATUS

app.get("/api/automation", (_req, res) => {
  res.json({
    status: "development",
    videosPerDay: 2,
    formats: ["Shorts", "Long-form"],
    nicheStrategy: "Automatic research planned",
    clipping: "Not yet implemented",
    editing: "Not yet implemented",
    subtitles: "Not yet implemented",
    publishing: "Not yet implemented",
    permissionChecks: "Required before clipping"
  });
});

// GENERATE AI VIDEO

app.post(
  "/api/generate-video",
  requireAuth,
  requireMagicHour,
  async (req, res) => {
    try {
      const prompt = String(req.body.prompt || "").trim();

      if (!prompt) {
        return res.status(400).json({
          error: "Enter a video prompt."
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

    } catch (error) {
      console.error("Video generation failed:", error.message);
      res.status(error.status || 500).json({
        error: error.message || "Could not start video generation."
      });
    }
  }
);

// CHECK VIDEO STATUS

app.get(
  "/api/video-status/:id",
  requireAuth,
  requireMagicHour,
  async (req, res) => {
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

    } catch (error) {
      console.error("Video status failed:", error.message);
      res.status(error.status || 500).json({
        error: error.message || "Could not check video status."
      });
    }
  }
);

// AVAILABLE VOICES

app.get(
  "/api/voices",
  requireAuth,
  requireMagicHour,
  async (_req, res) => {
    try {
      const data = await magicHourRequest("/v1/voices", {
        method: "GET"
      });

      res.json({
        voices: data.voices || [],
        nextCursor: data.next_cursor || null
      });

    } catch (error) {
      console.error("Voice list failed:", error.message);
      res.status(error.status || 500).json({
        error: error.message || "Could not load voices."
      });
    }
  }
);

// GENERATE VOICEOVER
// Accepts both "script" and "prompt" for compatibility.

app.post(
  "/api/generate-voice",
  requireAuth,
  requireMagicHour,
  async (req, res) => {
    try {
      const prompt = String(
        req.body.script || req.body.prompt || ""
      ).trim();

      const voiceName = String(
        req.body.voiceName || ""
      ).trim();

      const language = String(
        req.body.language || "english"
      ).toLowerCase();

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

      if (
        !Number.isFinite(speed) ||
        speed < 0.75 ||
        speed > 1.3
      ) {
        return res.status(400).json({
          error: "Voice speed must be between 0.75 and 1.30."
        });
      }

      const supportedLanguages = [
        "auto", "english", "filipino", "tagalog",
        "spanish", "french", "german", "japanese",
        "korean", "hindi", "portuguese", "italian",
        "chinese", "arabic", "indonesian",
        "thai", "vietnamese"
      ];

      if (!supportedLanguages.includes(language)) {
        return res.status(400).json({
          error: "Choose a supported language."
        });
      }

      const data = await magicHourRequest(
        "/v1/ai-voice-generator",
        {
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
        }
      );

      res.json({
        success: true,
        projectId: data.id,
        creditsCharged: data.credits_charged,
        message: "Voice generation started."
      });

    } catch (error) {
      console.error("Voice generation failed:", error.message);
      res.status(error.status || 500).json({
        error: error.message || "Could not generate voiceover."
      });
    }
  }
);

// CHECK VOICEOVER STATUS

app.get(
  "/api/voice-status/:id",
  requireAuth,
  requireMagicHour,
  async (req, res) => {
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

    } catch (error) {
      console.error("Voice status failed:", error.message);
      res.status(error.status || 500).json({
        error: error.message || "Could not check voiceover status."
      });
    }
  }
);

// LOG OUT

app.post("/auth/logout", (req, res) => {
  req.session.destroy(error => {
    if (error) {
      return res.status(500).json({
        error: "Could not log out."
      });
    }

    res.clearCookie("connect.sid");

    res.json({
      success: true,
      message: "Disconnected."
    });
  });
});

// START SERVER

app.listen(PORT, () => {
  console.log(`Faceless Studio AI running on port ${PORT}`);
});
