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