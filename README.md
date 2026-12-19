# Faceless Studio AI — starter

This is a deployable starter dashboard with a Google OAuth / YouTube channel-read connection scaffold.

## Run locally
1. Install Node.js 20+.
2. Copy `.env.example` to `.env` and fill in Google OAuth credentials.
3. In Google Cloud Console, create an OAuth client (Web application), enable YouTube Data API v3, and add the exact redirect URI:
   `http://localhost:3000/auth/google/callback`
4. Run `npm install` then `npm start`.
5. Open `http://localhost:3000` and click **Connect YouTube securely**.

## Important
- Never send anyone your Google password, OAuth client secret, or access token.
- Configure the OAuth consent screen and add yourself as a test user if the app is in testing.
- For production, use HTTPS, a persistent encrypted session store, CSRF/rate-limit protections, secure secret storage, and a privacy policy. Do not use the default in-memory session store for production.
- This starter only connects and reads basic channel statistics. It does NOT yet generate videos, edit them, research niches live, or upload/schedule content. Those require separate AI/media integrations, a job queue, storage, and YouTube upload implementation.
- AI-generated videos should be reviewed for rights, factual accuracy, and YouTube monetization/reused-content policies before publishing.

## Android phone use
The dashboard layout is responsive for Android Chrome. After deploying it on an HTTPS domain:
1. Open the site in Chrome on your Android phone.
2. Tap Chrome's three-dot menu.
3. Choose **Add to Home screen** or **Install app** if offered.
4. Open it from the new home-screen icon.

The PWA shell caches the basic dashboard files for quicker repeat visits. Sign-in, channel data, and publishing still require an internet connection.
