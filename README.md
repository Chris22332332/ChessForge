# ChessForge 3.6.0

ChessForge is a full browser-based chess club and learning workspace. The hosted version includes real accounts, username availability, progress sync, remote multiplayer, rated games, spectators, quick reactions, and Swiss-style tournaments. It also includes local bots, pass-and-play, lessons, puzzles, openings, analysis tools, and an optional AI tutor connection. **Free Render note:** ChessForge can run on Render Free, but its temporary filesystem can be cleared when the service spins down, restarts, or redeploys. Accounts, ratings, rooms, and tournament records stored on that filesystem are therefore not guaranteed to survive those events. Export important progress and do not treat a Free deployment as permanent account storage.

This is a Node.js web service, not just a static HTML site. Use the complete project and its `render.yaml` file to host the full product. The standalone `ChessForge.html` file is for offline local chess and study; it does not contain the online server, account API, or cross-device multiplayer.


## Version 3.6.0 — room discovery and sharing

The Online Play lobby now has dedicated tabs for Quick Play, Create Room, Join Room, Public Rooms, and Live Games. Hosts choose Private or Public visibility when creating a room. Every room receives a six-character code and shareable invite link. Public waiting rooms are discoverable and let any player take the open seat; they disappear from the directory when full. Private rooms never appear in public room/live-game listings. When the host enables spectators, people holding the private room code can enter through Join Room and receive read-only viewing access after the game starts. Public active games with spectators enabled appear in Live Games.

## What's included

### Accounts and progress

- Username availability check while creating an account.
- Usernames are 3–18 characters, using letters, numbers, and underscores. They are case-insensitive for uniqueness and are public on the leaderboard.
- Sign-up, sign-in, sign-out, and sign-in persistence across visits.
- Passwords are stored as salted scrypt hashes, not plaintext. Password length is 10–128 characters.
- HttpOnly, SameSite=Lax session cookie; hosted production cookies are Secure. Sessions last up to 30 days.
- A one-time recovery code is displayed after registration and password recovery. It is stored as a hash on the server. Save the code privately; there is no email reset.
- Account progress syncs across devices: practice stats, lessons, puzzle progress, selected local battle records, and safe appearance/learning preferences.
- AI API keys are deliberately excluded from account sync and progress backups.
- Export a progress backup, sync manually, or delete the account from its account page. Deletion requires the current password, revokes sessions, removes the online identity and tournament registrations, and cancels unfinished games without awarding ratings.
- No email address, phone number, birth date, or real name is required. Choose a username that does not reveal personal information.

### Online chess

- A dedicated Online Play lobby with separate **Quick Play**, **Create Room**, **Join Room**, **Public Rooms**, and **Live Games** tabs.
- Create either a private invite room or a public open room. Every room receives a six-character code and a shareable invite link.
- Private rooms are never listed publicly. Friends join with the shared code/link; if the host enables spectators, the same private code can be used to watch the active game in read-only mode.
- Public waiting rooms appear in the Public Rooms directory with the host, rating, time control, rated/casual status, and open-seat indicator. Anyone can join the open seat; the listing disappears as soon as the room is full.
- Public active games that allow spectators appear in Live Games. Private matches remain excluded from the public gallery even when code-based spectating is enabled.
- Quick matchmaking for rated or casual games.
- Time controls: 1+0, 3+2, 5+3, 10+5, 15+10, and 30+10.
- Server-side legal move validation and server-authoritative clocks.
- Draw offers, draw claims, resignations, rematches, and PGN export.
- Elo starts at 1200. The server applies K=32 for the first 20 rated games and K=24 after that. ChessForge Elo is not a FIDE, Chess.com, or Lichess rating.
- Short disconnects pause the game; a signed guest identity or account session can reconnect to its game.
- Accounts use their stable player ID from the signed-in session. Guests use signed browser profiles with export/import.

### Spectators, quick chat, and tournaments

- Live-game gallery for public games marked spectatable. Private invite rooms are excluded from public discovery; code-based viewing is possible only when the host enables spectators and shares the private code.
- Spectators get a read-only board, clocks, move list, and spectator count. The server blocks spectator game-control actions.
- Quick chat is limited to approved reactions, with per-connection rate limits. There are no direct messages or unrestricted public text chat.
- Swiss-style club events support 4–32 players and 2–7 rounds. Hosts register players, start rounds, and advance once the current round is complete. The pairing logic uses scores, rating tie-breaks, opponent history, color balance, and byes.
- Tournament games are separate from global rated Elo. Tournament standings and online records persist on the server.

### Learning and local play

- Sixteen lessons across beginner, improving, and advanced levels.
- Learner audience and explanation-style settings, with AI tutor prompts inside lessons.
- Tactical puzzles, a daily challenge, coordinate practice, opening library, analysis board, PGN/FEN support, and progress tracking.
- Seven local bot practice levels. The built-in bot is a lightweight search engine, not Stockfish, and the displayed practice strengths are approximate rather than verified Elo ratings.
- Same-computer pass-and-play and local rated/unrated friend battles, separate from online matches.
- Full chess rules: check, checkmate, stalemate, castling, en passant, promotion, repetition, draw counters, undo, and move history.
- Adjustable move animation, clear turn indicators, board rotation settings, and board-focused fullscreen mode.
- Paper/dark interface themes, board palettes, and responsive layout.

### AI tutor

The optional tutor can use the player's saved ChessForge game history, practice and puzzle ratings, local bot/friend game move lists, online match results and Elo changes, completed lessons, and the current board. Online match history is served only to the matching signed-in account or a guest holding its signed player token. Move histories for local games are saved from this version onward; older local games retain only the summary data that was already recorded. Online history is limited to the latest records retained by the service. The tutor's profile context can be switched off in AI Settings. When enabled, this game and learning context is included in the request sent to the selected AI provider, alongside the user's question.

The optional tutor can connect to OpenAI, Anthropic, Google Gemini, Ollama, OpenRouter, Groq, Together AI, DeepSeek, Mistral, xAI, Cerebras, Fireworks AI, Perplexity, or a custom OpenAI-compatible endpoint. Model discovery is supported where the provider exposes a compatible models endpoint; a model ID can also be entered manually.

Automatic detection only probes distinctive key formats. Generic or ambiguous keys require the user to select the provider or enter the compatible endpoint. This prevents ChessForge from sending an ambiguous key to unrelated services. Hosted custom endpoints must use HTTPS and public network addresses; local/private targets are blocked in production.

API keys stay in the browser unless the user explicitly opts to remember them on that device. They are not uploaded as account progress. When a tutor request is made, the key and prompt are sent over HTTPS to the ChessForge server and forwarded to the selected provider for that request. The provider applies its own terms and may charge for usage. Only enter keys on a ChessForge deployment you trust. AI answers can be wrong; verify moves on the board.

## Branding and site pages

- Custom ChessForge SVG favicon plus 32px PNG favicon.
- 180px Apple touch icon and 192px/512px installable web-app icons.
- Web app manifest, theme color, page description, and social-preview metadata.
- A public privacy notice at `/privacy.html` and community rules at `/community.html`.

The privacy notice explains account data, cookies, online identities, AI provider requests, and account deletion. The community rules explain fair play and personal-information safety. They are product notices, not legal compliance certifications. The site operator should review applicable requirements and publish a monitored contact channel before inviting a wider public audience. ChessForge is not intended for children under 13.

## Run locally on Windows

1. Install Node.js 22 or newer (Node 26.15.0 is pinned for the hosted build).
2. Extract the ZIP into a normal folder.
3. Double-click `Start ChessForge.bat`.
4. It starts the local Node server and opens `http://127.0.0.1:4173`.

You can also run it from a terminal:

```bash
npm test
npm start
```

The local launcher binds to `127.0.0.1`, so it is reachable only from the same computer. Local bot games, training, and pass-and-play work there. Remote online multiplayer requires the public hosted service.

## Publish the full site on Render

**Use a Render Web Service / Blueprint, not a Static Site.** ChessForge needs the Node server for accounts, data files, AI requests, WebSockets, live clocks, multiplayer, spectator mode, and tournaments. The project root includes `render.yaml`, configured for Render's Free plan, one instance, writable temporary storage, and deployment only after GitHub checks pass. The Free plan has no persistent disk, so server-side account and game data can be lost when Render replaces the container.

### Account eligibility and billing

Render requires account holders to meet its current age and contract-eligibility terms. Its terms prohibit users under 16, and require users to be able to enter a binding agreement. If you are not legally eligible to own the hosting account, have a parent or guardian review the terms and own/manage the Render account and billing. Do not enter a false age or share someone else’s login. The adult account owner can connect the project repository and operate the deployment.

### Deploy from GitHub

1. Keep the project files at the root of the ChessForge GitHub repository, beside package.json and server.mjs.
2. In Render, open the existing ChessForge Web Service connected to the main branch. Do not create a second service.
3. Keep the instance on the Free plan. Do not add a disk or select a paid plan.
4. Set the build command to npm test and the start command to npm start.
5. Set NODE_VERSION=26.15.0, HOST=0.0.0.0, NODE_ENV=production, and CHESSFORGE_DATA_DIR=/tmp/chessforge-data.
6. Set the health check to /api/online/health. GitHub Actions must pass before the automatic deployment starts.
7. Open the onrender.com URL and verify both /api/online/health and /api/health.
8. Test account creation, sign-in, two-device room joining, legal moves, clocks, spectators, and tournaments with two browser profiles.

The server also has a startup fallback: if the configured data directory is missing or unwritable, it creates a private temporary directory under the operating system's temp folder and logs a warning instead of crashing.

### Render settings in this package

render.yaml configures:

- Plan: **Free**.
- Runtime: Node.js 26.15.0.
- Build command: npm test (generates the standalone HTML and runs the automated test suite).
- Start command: npm start.
- Host binding: 0.0.0.0; Render supplies the port through PORT.
- Health check: /api/online/health.
- Environment: NODE_ENV=production and CHESSFORGE_DATA_DIR=/tmp/chessforge-data.
- One web-service instance; no disk or paid resources are created.

**Free storage limitation:** /tmp/chessforge-data is writable temporary storage, not a persistent disk. ChessForge's accounts, sessions, online player profiles, ratings, rooms, and tournament records can work while the service instance and its files remain available, but Render can clear those files when a Free service spins down, restarts, or deploys. A Free service also spins down after a period without inbound traffic. This means server-side saved accounts and multiplayer records are not guaranteed to survive idle periods or deployments. There is no code-only change that can make Render Free's filesystem persistent. Keep progress exports for anything important.

The app intentionally uses one instance because live rooms, matchmaking queues, and clocks are held in process memory. Running more instances would require moving live state to shared infrastructure first.

### Before inviting a large group

- Test signup, username checks, login, recovery, logout, account deletion, and saved progress on the deployed URL.
- Test a complete rated online match from two different devices.
- Test private-room access, code-based private spectating, public-room discovery/joining, public live-game visibility, and spectator read-only behavior.
- Test a small tournament, including a bye if the player count is odd.
- Keep the Free service at one instance.
- Check the logs after deploys and export important progress because the Free filesystem is temporary.
- Publish a monitored operator contact method and review the privacy notice/rules for the audience and location where you share the site.

Pushes to main run the GitHub Actions checks. The connected Render service is configured to deploy after those checks pass. Confirm the final deployment status and live health endpoints in the Render Dashboard.

## Data and security notes

- Account passwords use scrypt with per-account salts; sessions are random, stored as hashes, and delivered through HttpOnly cookies.
- Recovery codes are high-entropy, one-time codes stored as hashes. They are shown once; save them somewhere private.
- Registration and sign-in/recovery routes have in-memory rate limits. This is one reason the server is configured as a single instance.
- The server only serves a whitelist of website assets. Account storage, online storage, secrets, source files, tests, and package metadata are not public static paths.
- Account progress accepts a strict field allowlist and excludes AI API keys.
- Deleting an account removes its player record, associated new match-history rows, tournament registrations/pairings, current sessions, and unfinished games without changing ratings.
- On Render Free, account and online data are JSON files under /tmp/chessforge-data. This directory is temporary and is not a backup or durable database; its contents can disappear when the service is restarted, spun down, or redeployed. Users should export important progress.
- The application has not had an independent penetration test, independent legal review, or high-volume load test. Start with a small trusted group. A test suite passing is not a substitute for an external security audit.

## Run the automated tests

Node.js 22–26 is supported. From the project root:

```bash
npm test
```

The test command regenerates `ChessForge.html` and runs:

1. Chess engine, legality, special moves, and random playout tests.
2. Daily puzzle and activity streak tests.
3. Account registration, username uniqueness under concurrent requests, sign-in, hashed passwords, persistent sessions, progress sync, recovery-code single-use behavior under concurrent requests, account deletion, and Secure cookie tests.
4. AI endpoint network-safety and ambiguous-provider key-detection tests.
5. App smoke tests for navigation, lessons, games, accounts, and settings.
6. Server tests for health, public assets, favicon/manifest/legal pages, static-file allowlisting, account APIs, and the AI helper.
7. Two-client WebSocket tests for server-side legal moves, private invites, matchmaking, clocks, draw flow, Elo, reconnect, spectators, quick reactions, Swiss rounds, byes, persistence across restart, and account-bound WebSockets.
8. Render Blueprint configuration checks for the Free plan, region, temporary writable storage, health check, Node version, and CI-gated deploys.
9. Account-deletion integration: an authenticated player is removed from an unfinished online room, the opponent is returned to the lobby, and no rating is awarded for that cancelled game.

Tests use temporary data directories and mock AI providers. They do not require a paid AI API key or create a public deployment.

## Main project files

- `index.html`, `styles.css`, `app.js`, `engine.js` — main web app and local chess engine.
- `server.mjs` — HTTP server, account routes, AI proxy, asset allowlist, and service startup.
- `account-auth.mjs` — username availability, registration, login, recovery, sessions, cloud progress, and account deletion.
- `online-client.js`, `online-realtime.mjs` — WebSocket client and server, remote chess, ratings, spectators, quick chat, and tournaments.
- `favicon.svg`, `favicon-32.png`, `apple-touch-icon.png`, `icon-192.png`, `icon-512.png` — site and install icons.
- `site.webmanifest` — installable web-app metadata.
- `privacy.html`, `community.html` — public site notices.
- `render.yaml` — Render Blueprint for the hosted Node web service.
- `.github/workflows/tests.yml` — GitHub Actions test workflow on pushes/pull requests to `main`.
- `build-standalone.mjs`, `ChessForge.html` — self-contained offline build and its generator.
- `Start ChessForge.bat` — Windows local launcher.
- `*.test.js` and `*.test.mjs` — automated engine, account, app, server, network, provider, and multiplayer tests.
