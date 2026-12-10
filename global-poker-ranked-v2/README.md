# Global Poker Ranked v2 — Mobile Multiplayer Project

This project upgrades the first prototype with account registration/login, player profiles, ranked tiers, leaderboard, friends, private rooms, public matchmaking and a deployable Node server.

**Play-money only.** No real-money deposits, prizes, cashouts or gambling payment flows.

## Included
- Expo / React Native Android and iOS client
- Node.js + Express + Socket.IO server
- Username/password registration and login; bcrypt password hashing; signed JWT sessions
- Server-side matchmaking and private room codes (2–6 seats)
- Friends list and add/remove API
- Rating points and Bronze/Silver/Gold/Platinum/Diamond/Master tiers
- Leaderboard
- Dockerfile and Render blueprint with persistent disk
- Poker state is authoritative on the server; private hole cards are only sent to the owning player

## Local setup
Requirements: Node.js 20+, npm, Expo Go.

### Server
```bash
cd server
cp .env.example .env
```
Edit `.env` and set `JWT_SECRET` to a long random value (at least 32 characters). Then:
```bash
npm install
npm start
```
The server listens on port 3001. Keep it running.

### Mobile
Create `mobile/.env` from `.env.example`. Set the URL to your computer's LAN IP, e.g.
```env
EXPO_PUBLIC_SERVER_URL=http://192.168.1.25:3001
```
Do not use `localhost` from a physical phone. Phone and computer must be on the same Wi-Fi for local testing.
```bash
cd mobile
npm install
npx expo start
```
Scan the QR with Expo Go.

Test with two or more devices. Create accounts with different usernames. To play a private match, one player creates a room and shares the code; the other joins it; the host starts the table.

## Worldwide deployment
A `render.yaml` blueprint and `server/Dockerfile` are included.
1. Create a Git repository and push this project.
2. Create a Render account and connect the repository.
3. Deploy the Blueprint from `render.yaml`.
4. Render generates `JWT_SECRET` and mounts persistent storage at `/app/data`.
5. Copy the deployed HTTPS URL.
6. Set `EXPO_PUBLIC_SERVER_URL` in `mobile/.env` to that URL.
7. Build the mobile binaries using EAS:
```bash
cd mobile
npm install
npx eas-cli login
npx eas-cli build:configure
npx eas-cli build --platform android
npx eas-cli build --platform ios
```
Apple iOS distribution requires an Apple Developer account. Google Play publication requires a Play Console developer account.

## Important engineering notes / limitations
This is a substantial MVP scaffold, not a security-audited commercial release:
- Accounts are persisted in a JSON file on a persistent disk, not a managed relational database. Use PostgreSQL for scale and concurrent multi-instance deployments.
- Friends are added immediately by username; there is no pending/accept request workflow yet.
- Private room joining and host start are implemented, but room roster updates and invitations are basic.
- Reconnect/resume after disconnect is not implemented; a disconnect folds the player.
- Matchmaking starts a table as soon as at least two users are queued; it is not rating-band constrained.
- Rating calculation is a simple ELO-like approximation.
- Side pots, complex all-in edge cases, tournaments, moderation, chat, anti-cheat, rate limiting, email verification, password reset and account recovery need further implementation and testing.
- Do not expose this build to large public traffic before independent code review, automated rules tests, load testing and security review.
- Set strict CORS/origin policies and HTTPS in production. Keep JWT_SECRET private.
