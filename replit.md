# Overview

This is a **video/audio transcription web application** that allows users to submit URLs (e.g., YouTube videos), downloads the audio using `yt-dlp`, and transcribes it using OpenAI's Whisper API. Users can view, copy, download, and manage their transcriptions through a clean web interface.

The project follows a full-stack TypeScript monorepo pattern with a React frontend, Express backend, and PostgreSQL database.

# User Preferences

Preferred communication style: Simple, everyday language.

# System Architecture

## Monorepo Structure

The project is organized into three main directories:
- **`client/`** — React frontend (Vite-based SPA)
- **`server/`** — Express backend API
- **`shared/`** — Shared TypeScript types and database schema (used by both client and server)

## Frontend

- **Framework**: React with TypeScript
- **Bundler**: Vite (dev server with HMR, production build to `dist/public`)
- **Routing**: Wouter (lightweight client-side router)
- **State Management**: TanStack React Query for server state (API data fetching, caching, mutations)
- **UI Components**: shadcn/ui component library (new-york style) built on Radix UI primitives
- **Styling**: Tailwind CSS with CSS variables for theming (light/dark mode support)
- **Path aliases**: `@/` maps to `client/src/`, `@shared/` maps to `shared/`

## Backend

- **Framework**: Express 5 running on Node.js via `tsx`
- **API Pattern**: REST API with routes prefixed at `/api/`
- **Build**: esbuild bundles server code to `dist/index.cjs` for production
- **Key Dependencies**:
  - `yt-dlp` (system binary) for downloading audio from URLs
  - OpenAI SDK for Whisper transcription (via Replit AI Integrations proxy)
  - Temporary file handling in `os.tmpdir()` for audio processing

## Database

- **Database**: PostgreSQL (required via `DATABASE_URL` environment variable)
- **ORM**: Drizzle ORM with `drizzle-zod` for schema validation
- **Schema location**: `shared/schema.ts` (main schema) and `shared/models/chat.ts` (chat models)
- **Migrations**: Managed via `drizzle-kit push` (`npm run db:push`)
- **Main tables**:
  - `transcriptions` — stores URL, title, status (pending/downloading/processing/transcribing/completed/error), transcript text, duration, error messages, timestamps
  - `conversations` — chat conversations (from Replit integrations)
  - `messages` — chat messages linked to conversations

## Replit Integrations

The `server/replit_integrations/` and `client/replit_integrations/` directories contain pre-built integration modules:
- **Audio**: Voice recording, streaming playback (AudioWorklet), speech-to-text, text-to-speech
- **Chat**: Conversation management with OpenAI-powered responses
- **Image**: Image generation via `gpt-image-1`
- **Batch**: Batch processing utilities with rate limiting and retries (`p-limit`, `p-retry`)

These are utility modules that can be registered as Express routes or used as React hooks.

## Storage Pattern

The storage layer uses an interface pattern (`IStorage`) implemented by `DatabaseStorage` class, making it possible to swap storage backends. The singleton `storage` instance is exported from `server/storage.ts`.

## Dev vs Production

- **Development**: `tsx server/index.ts` with Vite dev server middleware for HMR
- **Production**: Client built with Vite → `dist/public/`, server bundled with esbuild → `dist/index.cjs`, static files served by Express

# External Dependencies

## Required Environment Variables
- `DATABASE_URL` — PostgreSQL connection string (provisioned by Replit)
- `AI_INTEGRATIONS_OPENAI_API_KEY` — OpenAI API key (via Replit AI Integrations)
- `AI_INTEGRATIONS_OPENAI_BASE_URL` — OpenAI API base URL (Replit proxy)

## Optional Environment Variables
- `COBALT_API_URL` — URL of a cobalt.tools API instance for fallback video downloading (e.g., `https://your-cobalt-instance.com/`)
- `COBALT_API_KEY` — API key for the cobalt instance (if required by the instance)

## System Dependencies
- `yt-dlp` — Command-line tool for downloading audio from video URLs
- `ffmpeg` — Used by yt-dlp for audio format conversion (WAV, 16kHz mono)

## Third-Party Services
- **OpenAI API** (via Replit AI Integrations proxy) — Whisper for transcription, GPT for chat, gpt-image-1 for image generation
- **PostgreSQL** — Primary database
- **Google Fonts** — DM Sans, Fira Code, Geist Mono, Architects Daughter font families
- **gram-grabberz.vercel.app** — Proxy API for Instagram video extraction (works from Vercel IPs when Instagram blocks direct cloud access)

## Download Chain (server/routes.ts)
Audio download uses a multi-fallback strategy:
1. **yt-dlp** — Primary method, works for YouTube, Vimeo, and many platforms
2. **Instagram API extraction** — For Instagram URLs only: tries direct GraphQL API, then gram-grabberz proxy with 3 retries
3. **Cobalt API** — Optional fallback if `COBALT_API_URL` is configured
4. **Web scraping** — Fetches page HTML and extracts video URLs with session cookies
5. **Headless browser capture** — Uses Puppeteer with headless Chromium to navigate to Instagram pages, intercepts fragmented MP4 (fMP4) network responses, groups chunks by stream URL, assembles complete streams (ftyp + sidx + moof segments), identifies the audio stream via ffprobe, and converts to WAV. Has 50MB memory cap and smart idle-based wait logic.

### Instagram Limitations
- Instagram aggressively blocks server-side access from cloud IPs (returns 401 "require_login")
- Direct GraphQL API and yt-dlp both fail from Replit's IP range
- gram-grabberz proxy works via Vercel IPs but has rate limits (resets after a few minutes)
- Instagram CDN URLs are session-locked; downloads require matching cookies/headers
- Headless browser capture works reliably by intercepting fMP4 stream segments during video playback