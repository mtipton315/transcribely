import type { Express } from "express";
import { createServer, type Server } from "http";
import { storage } from "./storage";
import { spawn } from "child_process";
import { unlink, readFile, stat, writeFile } from "fs/promises";
import { createWriteStream } from "fs";
import { randomUUID } from "crypto";
import { tmpdir } from "os";
import { join } from "path";
import OpenAI, { toFile } from "openai";
import { z } from "zod";
import https from "https";
import http from "http";

const submitUrlSchema = z.object({
  url: z.string().url("Please provide a valid URL"),
});

const openai = new OpenAI({
  apiKey: process.env.AI_INTEGRATIONS_OPENAI_API_KEY,
  baseURL: process.env.AI_INTEGRATIONS_OPENAI_BASE_URL,
});

const MAX_AUDIO_SIZE = 24 * 1024 * 1024;

const BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

const ALLOWED_DOMAINS = [
  "youtube.com", "www.youtube.com", "youtu.be", "m.youtube.com",
  "vimeo.com", "www.vimeo.com", "player.vimeo.com",
  "instagram.com", "www.instagram.com",
  "tiktok.com", "www.tiktok.com", "vm.tiktok.com",
  "twitter.com", "www.twitter.com", "x.com", "www.x.com",
  "facebook.com", "www.facebook.com", "fb.watch",
  "reddit.com", "www.reddit.com", "v.redd.it",
  "twitch.tv", "www.twitch.tv", "clips.twitch.tv",
  "dailymotion.com", "www.dailymotion.com",
  "streamable.com", "www.streamable.com",
  "soundcloud.com", "www.soundcloud.com",
  "rumble.com", "www.rumble.com",
  "bitchute.com", "www.bitchute.com",
  "odysee.com", "www.odysee.com",
  "loom.com", "www.loom.com",
];

function isAllowedUrl(urlStr: string): boolean {
  try {
    const parsed = new URL(urlStr);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    const hostname = parsed.hostname.toLowerCase();
    return ALLOWED_DOMAINS.some(d => hostname === d || hostname.endsWith("." + d));
  } catch {
    return false;
  }
}

function isPrivateIp(hostname: string): boolean {
  if (hostname === "localhost" || hostname === "127.0.0.1" || hostname === "0.0.0.0" || hostname === "[::1]") return true;
  if (hostname.startsWith("169.254.") || hostname.startsWith("10.") || hostname.startsWith("192.168.")) return true;
  const match172 = hostname.match(/^172\.(\d+)\./);
  if (match172) {
    const second = parseInt(match172[1], 10);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

function isSafeRedirect(urlStr: string): boolean {
  try {
    const parsed = new URL(urlStr);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    const hostname = parsed.hostname.toLowerCase();
    if (isPrivateIp(hostname)) return false;
    return true;
  } catch {
    return false;
  }
}

const BROWSER_HEADERS: Record<string, string> = {
  "User-Agent": BROWSER_UA,
  "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
  "Accept-Encoding": "identity",
  "Sec-Fetch-Dest": "document",
  "Sec-Fetch-Mode": "navigate",
  "Sec-Fetch-Site": "none",
  "Sec-Fetch-User": "?1",
  "Upgrade-Insecure-Requests": "1",
  "sec-ch-ua": '"Not_A Brand";v="8", "Chromium";v="120", "Google Chrome";v="120"',
  "sec-ch-ua-mobile": "?0",
  "sec-ch-ua-platform": '"Windows"',
  "DNT": "1",
  "Connection": "keep-alive",
};

interface FetchResult {
  body: string;
  cookies: string[];
}

function fetchUrlWithCookies(url: string, existingCookies: string[] = []): Promise<FetchResult> {
  return new Promise((resolve, reject) => {
    const client = url.startsWith("https") ? https : http;
    const headers: Record<string, string> = { ...BROWSER_HEADERS };
    if (existingCookies.length > 0) {
      headers["Cookie"] = existingCookies.join("; ");
    }
    const req = client.get(url, { headers }, (res) => {
      const setCookies = (res.headers["set-cookie"] || []).map(c => c.split(";")[0]);
      const allCookies = [...existingCookies, ...setCookies];

      if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        if (!isSafeRedirect(res.headers.location)) return reject(new Error("Unsafe redirect blocked"));
        return fetchUrlWithCookies(res.headers.location, allCookies).then(resolve).catch(reject);
      }
      let data = "";
      res.on("data", (chunk) => { data += chunk; });
      res.on("end", () => resolve({ body: data, cookies: allCookies }));
      res.on("error", reject);
    });
    req.on("error", reject);
    req.setTimeout(15000, () => { req.destroy(); reject(new Error("Request timed out")); });
  });
}

function fetchUrl(url: string): Promise<string> {
  return fetchUrlWithCookies(url).then(r => r.body);
}

function downloadFile(url: string, dest: string, referrer?: string, cookies?: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const client = url.startsWith("https") ? https : http;
    const headers: Record<string, string> = {
      ...BROWSER_HEADERS,
      "Accept": "*/*",
      "Referer": referrer || new URL(url).origin + "/",
    };
    if (cookies && cookies.length > 0) {
      headers["Cookie"] = cookies.join("; ");
    }
    const req = client.get(url, { headers }, (res) => {
      if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        if (!isSafeRedirect(res.headers.location)) return reject(new Error("Unsafe redirect blocked"));
        return downloadFile(res.headers.location, dest, referrer, cookies).then(resolve).catch(reject);
      }
      if (res.statusCode && res.statusCode >= 400) {
        return reject(new Error(`HTTP ${res.statusCode}`));
      }
      const stream = createWriteStream(dest);
      res.pipe(stream);
      stream.on("finish", () => { stream.close(); resolve(); });
      stream.on("error", reject);
    });
    req.on("error", reject);
    req.setTimeout(120000, () => { req.destroy(); reject(new Error("Download timed out")); });
  });
}

function decodeUnicodeEscapes(str: string): string {
  return str
    .replace(/\\u0026/g, "&")
    .replace(/\\\//g, "/")
    .replace(/%253D/g, "%3D")
    .replace(/\\u00253D/g, "=")
    .replace(/\\u003C/g, "<")
    .replace(/\\u003E/g, ">")
    .replace(/\\u002F/g, "/");
}

function isFacebookUrl(url: string): boolean {
  try {
    const hostname = new URL(url).hostname.toLowerCase();
    return hostname.includes("facebook.com") || hostname.includes("fb.watch");
  } catch {
    return false;
  }
}

function extractFacebookVideoFromJson(html: string): string | null {
  const sjsBlocks = html.match(/data-sjs>(\{.*?ScheduledServerJS.*?\})<\/script>/g);
  if (!sjsBlocks) return null;

  for (const rawBlock of sjsBlocks) {
    const jsonMatch = rawBlock.match(/data-sjs>(\{.*\})<\/script>/);
    if (!jsonMatch) continue;

    try {
      const jsonStr = jsonMatch[1];
      const data = JSON.parse(jsonStr);
      const asStr = JSON.stringify(data);

      for (const key of ["playable_url_quality_hd", "playable_url", "browser_native_hd_url", "browser_native_sd_url"]) {
        const regex = new RegExp(`"${key}"\\s*:\\s*"(https?[^"]+)"`, "g");
        let match;
        while ((match = regex.exec(asStr)) !== null) {
          const url = decodeUnicodeEscapes(match[1]);
          if (url.includes("fbcdn") || url.includes("video") || url.includes(".mp4")) {
            return url;
          }
        }
      }

      const progRegex = /"progressive_url"\s*:\s*"(https?[^"]+)"/g;
      let progMatch;
      while ((progMatch = progRegex.exec(asStr)) !== null) {
        return decodeUnicodeEscapes(progMatch[1]);
      }
    } catch {
      continue;
    }
  }

  return null;
}

function extractVideoUrlFromHtml(html: string): string | null {
  const fbVideo = extractFacebookVideoFromJson(html);
  if (fbVideo) return fbVideo;

  const ogVideoMatch = html.match(/<meta[^>]+property=["']og:video(?::secure_url)?["'][^>]+content=["']([^"']+)["']/i)
    || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:video(?::secure_url)?["']/i);
  if (ogVideoMatch) return ogVideoMatch[1];

  const videoVersionsMatch = html.match(/"video_versions"\s*:\s*\[.*?"url"\s*:\s*"([^"]+)"/);
  if (videoVersionsMatch) {
    return decodeUnicodeEscapes(videoVersionsMatch[1]);
  }

  const videoSrcMatch = html.match(/"video_url"\s*:\s*"([^"]+)"/i)
    || html.match(/"playback_url"\s*:\s*"([^"]+)"/i)
    || html.match(/"contentUrl"\s*:\s*"([^"]+)"/i);
  if (videoSrcMatch) {
    return decodeUnicodeEscapes(videoSrcMatch[1]);
  }

  return null;
}

function extractTitleFromHtml(html: string): string {
  const ogTitleMatch = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i)
    || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:title["']/i);
  if (ogTitleMatch) return decodeHtmlEntities(ogTitleMatch[1]);

  const ogDescMatch = html.match(/<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)["']/i)
    || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:description["']/i);
  if (ogDescMatch) {
    const desc = decodeHtmlEntities(ogDescMatch[1]);
    return desc.length > 80 ? desc.slice(0, 80) + "..." : desc;
  }

  const titleMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
  if (titleMatch) return decodeHtmlEntities(titleMatch[1].trim());

  return "Untitled Video";
}

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&#x2F;/g, "/");
}

function convertToWav(inputPath: string, outputPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawn("ffmpeg", [
      "-i", inputPath,
      "-ar", "16000",
      "-ac", "1",
      "-f", "wav",
      "-y",
      outputPath,
    ]);
    let stderr = "";
    proc.stderr.on("data", (d) => { stderr += d.toString(); });
    proc.on("close", (code) => code === 0 ? resolve() : reject(new Error(`ffmpeg conversion failed: ${stderr.slice(-200)}`)));
    proc.on("error", reject);
  });
}

async function downloadAudioViaYtdlp(url: string): Promise<{ audioPath: string; title: string }> {
  const outputPath = join(tmpdir(), `audio-${randomUUID()}.wav`);
  const titleResult = await new Promise<string>((resolve) => {
    const proc = spawn("yt-dlp", ["--get-title", "--no-warnings", "--user-agent", BROWSER_UA, url]);
    let title = "";
    proc.stdout.on("data", (data) => { title += data.toString(); });
    proc.on("close", () => resolve(title.trim() || "Untitled Video"));
    proc.on("error", () => resolve("Untitled Video"));
  });

  await new Promise<void>((resolve, reject) => {
    const proc = spawn("yt-dlp", [
      "-x",
      "--audio-format", "wav",
      "--postprocessor-args", "-ac 1 -ar 16000",
      "-o", outputPath.replace(".wav", ".%(ext)s"),
      "--no-playlist",
      "--no-warnings",
      "--user-agent", BROWSER_UA,
      url,
    ]);
    let stderr = "";
    proc.stderr.on("data", (data) => { stderr += data.toString(); });
    proc.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`yt-dlp failed: ${stderr}`));
    });
    proc.on("error", (err) => reject(err));
  });

  return { audioPath: outputPath, title: titleResult };
}

function normalizeFacebookUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const hostname = parsed.hostname.toLowerCase();
    if (hostname === "fb.watch") {
      return url;
    }
    if (hostname.includes("facebook.com")) {
      const reelMatch = parsed.pathname.match(/\/reel\/(\d+)/);
      if (reelMatch) {
        return `https://www.facebook.com/reel/${reelMatch[1]}`;
      }
      const watchV = parsed.searchParams.get("v");
      if (watchV) {
        return `https://www.facebook.com/watch/?v=${watchV}`;
      }
    }
  } catch {}
  return url;
}

async function downloadAudioViaScraping(url: string): Promise<{ audioPath: string; title: string }> {
  let fetchTargetUrl = url;
  
  if (isFacebookUrl(url)) {
    fetchTargetUrl = normalizeFacebookUrl(url);
    console.log(`Facebook URL detected, normalized to: ${fetchTargetUrl}`);
  }

  const { body: html, cookies } = await fetchUrlWithCookies(fetchTargetUrl);
  const videoUrl = extractVideoUrlFromHtml(html);
  if (!videoUrl) {
    throw new Error("Could not find a video on this page. The platform may not be supported.");
  }

  console.log(`Found video URL: ${videoUrl.substring(0, 100)}...`);
  console.log(`Cookies captured: ${cookies.length}`);
  const title = extractTitleFromHtml(html);
  const tmpVideo = join(tmpdir(), `video-${randomUUID()}.mp4`);
  const audioPath = join(tmpdir(), `audio-${randomUUID()}.wav`);

  try {
    await downloadFile(videoUrl, tmpVideo, fetchTargetUrl, cookies);
    const fileStats = await stat(tmpVideo).catch(() => null);
    if (!fileStats || fileStats.size < 1000) {
      throw new Error("Downloaded file is too small or empty - video may be restricted");
    }
    await convertToWav(tmpVideo, audioPath);
  } finally {
    await unlink(tmpVideo).catch(() => {});
  }

  return { audioPath, title };
}

async function downloadAudio(url: string): Promise<{ audioPath: string; title: string }> {
  try {
    return await downloadAudioViaYtdlp(url);
  } catch (ytdlpError: any) {
    console.log(`yt-dlp failed, trying web scraping fallback: ${ytdlpError.message?.slice(0, 100)}`);
    try {
      return await downloadAudioViaScraping(url);
    } catch (scrapeError: any) {
      console.error(`Scraping also failed: ${scrapeError.message}`);
      if (isFacebookUrl(url)) {
        throw new Error(
          `This Facebook video requires login to access. Facebook restricts most video content to logged-in users. Try sharing the video to a public platform like YouTube instead.`
        );
      }
      const isInstagram = url.includes("instagram.com");
      if (isInstagram) {
        throw new Error(
          `This Instagram video couldn't be downloaded. Instagram may be blocking access. Try a different video or a public YouTube link.`
        );
      }
      throw new Error(
        `Could not access this video. The platform may require login or the URL may be invalid.`
      );
    }
  }
}

async function splitAndTranscribe(audioPath: string): Promise<string> {
  const stats = await stat(audioPath);
  
  if (stats.size <= MAX_AUDIO_SIZE) {
    const audioBuffer = await readFile(audioPath);
    const file = await toFile(audioBuffer, "audio.wav");
    const response = await openai.audio.transcriptions.create({
      file,
      model: "gpt-4o-mini-transcribe",
    });
    return response.text;
  }

  const chunkDuration = 600;
  const chunks: string[] = [];
  let offset = 0;
  let chunkIndex = 0;

  while (true) {
    const chunkPath = join(tmpdir(), `chunk-${randomUUID()}-${chunkIndex}.wav`);
    
    try {
      await new Promise<void>((resolve, reject) => {
        const proc = spawn("ffmpeg", [
          "-i", audioPath,
          "-ss", String(offset),
          "-t", String(chunkDuration),
          "-ar", "16000",
          "-ac", "1",
          "-f", "wav",
          "-y",
          chunkPath,
        ]);
        proc.on("close", (code) => code === 0 ? resolve() : reject(new Error("ffmpeg chunk split failed")));
        proc.on("error", reject);
      });

      const chunkStats = await stat(chunkPath).catch(() => null);
      if (!chunkStats || chunkStats.size < 1000) {
        await unlink(chunkPath).catch(() => {});
        break;
      }

      const audioBuffer = await readFile(chunkPath);
      const file = await toFile(audioBuffer, "audio.wav");
      const response = await openai.audio.transcriptions.create({
        file,
        model: "gpt-4o-mini-transcribe",
      });
      chunks.push(response.text);
    } finally {
      await unlink(chunkPath).catch(() => {});
    }

    offset += chunkDuration;
    chunkIndex++;
  }

  return chunks.join("\n\n");
}

export async function registerRoutes(
  httpServer: Server,
  app: Express
): Promise<Server> {

  app.get("/api/transcriptions", async (_req, res) => {
    try {
      const items = await storage.getTranscriptions();
      res.json(items);
    } catch (error) {
      console.error("Error fetching transcriptions:", error);
      res.status(500).json({ error: "Failed to fetch transcriptions" });
    }
  });

  app.get("/api/transcriptions/:id", async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      const item = await storage.getTranscription(id);
      if (!item) return res.status(404).json({ error: "Not found" });
      res.json(item);
    } catch (error) {
      console.error("Error fetching transcription:", error);
      res.status(500).json({ error: "Failed to fetch transcription" });
    }
  });

  app.post("/api/transcriptions", async (req, res) => {
    try {
      const parsed = submitUrlSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.errors[0]?.message || "Invalid input" });
      }
      const { url } = parsed.data;

      if (!isAllowedUrl(url)) {
        return res.status(400).json({ error: "This platform is not supported. Supported: YouTube, Vimeo, Instagram, TikTok, X/Twitter, Facebook, Reddit, Twitch, Dailymotion, Streamable, SoundCloud, Rumble, Loom, and more." });
      }

      const transcription = await storage.createTranscription({
        url,
        status: "downloading",
      });

      res.status(201).json(transcription);

      processTranscription(transcription.id, url).catch((err) => {
        console.error(`Background transcription error for ${transcription.id}:`, err);
      });
    } catch (error) {
      console.error("Error creating transcription:", error);
      res.status(500).json({ error: "Failed to create transcription" });
    }
  });

  app.delete("/api/transcriptions/:id", async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      await storage.deleteTranscription(id);
      res.status(204).send();
    } catch (error) {
      console.error("Error deleting transcription:", error);
      res.status(500).json({ error: "Failed to delete transcription" });
    }
  });

  return httpServer;
}

async function processTranscription(id: number, url: string) {
  let audioPath: string | null = null;
  
  try {
    await storage.updateTranscription(id, { status: "downloading" });
    const result = await downloadAudio(url);
    audioPath = result.audioPath;
    
    await storage.updateTranscription(id, {
      title: result.title,
      status: "transcribing",
    });

    const transcript = await splitAndTranscribe(audioPath);

    await storage.updateTranscription(id, {
      status: "completed",
      transcript,
    });
  } catch (error: any) {
    console.error(`Transcription failed for ${id}:`, error);
    await storage.updateTranscription(id, {
      status: "failed",
      error: error.message || "An unknown error occurred",
    });
  } finally {
    if (audioPath) {
      await unlink(audioPath).catch(() => {});
    }
  }
}
