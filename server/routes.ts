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
import querystring from "querystring";
import puppeteer from "puppeteer-core";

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

function fetchUrl(url: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const client = url.startsWith("https") ? https : http;
    const req = client.get(url, { headers: BROWSER_HEADERS }, (res) => {
      if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        if (!isSafeRedirect(res.headers.location)) return reject(new Error("Unsafe redirect blocked"));
        return fetchUrl(res.headers.location).then(resolve).catch(reject);
      }
      let data = "";
      res.on("data", (chunk) => { data += chunk; });
      res.on("end", () => resolve(data));
      res.on("error", reject);
    });
    req.on("error", reject);
    req.setTimeout(15000, () => { req.destroy(); reject(new Error("Request timed out")); });
  });
}

function downloadFile(url: string, dest: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const client = url.startsWith("https") ? https : http;
    const headers: Record<string, string> = { "User-Agent": BROWSER_UA };
    if (url.includes("cdninstagram.com") || url.includes("fbcdn.net")) {
      headers["Referer"] = "https://www.instagram.com/";
      headers["Origin"] = "https://www.instagram.com";
    }
    const req = client.get(url, { headers }, (res) => {
      if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        if (!isSafeRedirect(res.headers.location)) return reject(new Error("Unsafe redirect blocked"));
        return downloadFile(res.headers.location, dest).then(resolve).catch(reject);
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
    const proc = spawn("yt-dlp", [
      "--get-title", "--no-warnings", "--no-check-certificates",
      "--geo-bypass", "--user-agent", BROWSER_UA, url,
    ]);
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
      "--no-check-certificates",
      "--geo-bypass",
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

async function downloadAudioViaCobalt(url: string): Promise<{ audioPath: string; title: string }> {
  const cobaltUrl = process.env.COBALT_API_URL;
  if (!cobaltUrl) {
    throw new Error("No cobalt API configured");
  }

  const cobaltApiKey = process.env.COBALT_API_KEY;

  const headers: Record<string, string> = {
    "Accept": "application/json",
    "Content-Type": "application/json",
    "User-Agent": "transcription-app/1.0",
  };
  if (cobaltApiKey) {
    headers["Authorization"] = `Api-Key ${cobaltApiKey}`;
  }

  const body = JSON.stringify({
    url,
    downloadMode: "audio",
    audioFormat: "wav",
  });

  const response = await new Promise<string>((resolve, reject) => {
    const parsedUrl = new URL(cobaltUrl);
    const client = parsedUrl.protocol === "https:" ? https : http;
    const req = client.request(
      {
        hostname: parsedUrl.hostname,
        port: parsedUrl.port || (parsedUrl.protocol === "https:" ? 443 : 80),
        path: (parsedUrl.pathname || "/") + (parsedUrl.search || ""),
        method: "POST",
        headers,
      },
      (res) => {
        let data = "";
        res.on("data", (chunk) => { data += chunk; });
        res.on("end", () => {
          if (res.statusCode && res.statusCode >= 400) {
            reject(new Error(`Cobalt API returned ${res.statusCode}: ${data.slice(0, 200)}`));
          } else {
            resolve(data);
          }
        });
        res.on("error", reject);
      }
    );
    req.on("error", reject);
    req.setTimeout(30000, () => { req.destroy(); reject(new Error("Cobalt API timed out")); });
    req.write(body);
    req.end();
  });

  let result: any;
  try {
    result = JSON.parse(response);
  } catch {
    throw new Error("Cobalt returned invalid response");
  }

  if (result.status === "error") {
    throw new Error(`Cobalt error: ${result.error?.code || "unknown"}`);
  }

  let downloadUrl: string | null = null;
  let title = "Untitled Video";

  if (result.status === "tunnel" || result.status === "redirect") {
    downloadUrl = result.url;
    if (result.filename) {
      title = result.filename.replace(/\.[^.]+$/, "").replace(/[-_]/g, " ");
    }
  } else if (result.status === "picker" && result.picker?.length > 0) {
    downloadUrl = result.audio || result.picker[0]?.url;
    if (result.audioFilename) {
      title = result.audioFilename.replace(/\.[^.]+$/, "").replace(/[-_]/g, " ");
    }
  }

  if (!downloadUrl) {
    throw new Error("Cobalt returned no download URL");
  }

  if (!isSafeRedirect(downloadUrl)) {
    throw new Error("Cobalt returned an unsafe download URL");
  }

  const tmpAudio = join(tmpdir(), `cobalt-${randomUUID()}.tmp`);
  const audioPath = join(tmpdir(), `audio-${randomUUID()}.wav`);

  try {
    await downloadFile(downloadUrl, tmpAudio);
    await convertToWav(tmpAudio, audioPath);
  } finally {
    await unlink(tmpAudio).catch(() => {});
  }

  return { audioPath, title };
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

function fetchUrlWithCookies(url: string): Promise<{ html: string; cookies: string }> {
  return new Promise((resolve, reject) => {
    const client = url.startsWith("https") ? https : http;
    const req = client.get(url, { headers: BROWSER_HEADERS }, (res) => {
      if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        if (!isSafeRedirect(res.headers.location)) return reject(new Error("Unsafe redirect blocked"));
        return fetchUrlWithCookies(res.headers.location).then(resolve).catch(reject);
      }
      const cookies = (res.headers["set-cookie"] || []).map((c) => c.split(";")[0]).join("; ");
      let data = "";
      res.on("data", (chunk) => { data += chunk; });
      res.on("end", () => resolve({ html: data, cookies }));
      res.on("error", reject);
    });
    req.on("error", reject);
    req.setTimeout(15000, () => { req.destroy(); reject(new Error("Request timed out")); });
  });
}

function downloadFileWithCookies(url: string, dest: string, cookies: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const client = url.startsWith("https") ? https : http;
    const headers: Record<string, string> = {
      "User-Agent": BROWSER_UA,
      "Cookie": cookies,
    };
    if (url.includes("cdninstagram.com") || url.includes("fbcdn.net")) {
      headers["Referer"] = "https://www.instagram.com/";
      headers["Origin"] = "https://www.instagram.com";
    }
    const req = client.get(url, { headers }, (res) => {
      if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        if (!isSafeRedirect(res.headers.location)) return reject(new Error("Unsafe redirect blocked"));
        return downloadFileWithCookies(res.headers.location, dest, cookies).then(resolve).catch(reject);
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

async function downloadAudioViaScraping(url: string): Promise<{ audioPath: string; title: string }> {
  let fetchTargetUrl = url;
  
  if (isFacebookUrl(url)) {
    fetchTargetUrl = normalizeFacebookUrl(url);
    console.log(`Facebook URL detected, normalized to: ${fetchTargetUrl}`);
  }

  const { html, cookies } = await fetchUrlWithCookies(fetchTargetUrl);
  const videoUrl = extractVideoUrlFromHtml(html);
  if (!videoUrl) {
    throw new Error("Could not find a video on this page. The platform may not be supported.");
  }

  console.log(`Found video URL: ${videoUrl.substring(0, 100)}...`);
  const title = extractTitleFromHtml(html);
  const tmpVideo = join(tmpdir(), `video-${randomUUID()}.mp4`);
  const audioPath = join(tmpdir(), `audio-${randomUUID()}.wav`);

  try {
    await downloadFileWithCookies(videoUrl, tmpVideo, cookies);
    await convertToWav(tmpVideo, audioPath);
  } finally {
    await unlink(tmpVideo).catch(() => {});
  }

  return { audioPath, title };
}

function extractInstagramShortcode(url: string): string | null {
  try {
    const pathname = new URL(url).pathname;
    const match = pathname.match(/\/(p|reel|reels|tv)\/([A-Za-z0-9_-]+)/);
    return match ? match[2] : null;
  } catch {
    return null;
  }
}

function isInstagramUrl(url: string): boolean {
  try {
    return new URL(url).hostname.toLowerCase().includes("instagram.com");
  } catch {
    return false;
  }
}

function makeInstagramGraphQLRequest(shortcode: string, cookies: string, csrfToken: string, lsd: string): Promise<{ videoUrl: string; title: string; owner: string }> {
  const body = querystring.stringify({
    av: "0",
    __d: "www",
    __user: "0",
    __a: "1",
    __req: "3",
    dpr: "2",
    __ccg: "GOOD",
    __comet_req: "7",
    lsd: lsd,
    jazoest: "2" + String(Array.from(csrfToken).reduce((a: number, b: string) => a + b.charCodeAt(0), 0)),
    fb_api_caller_class: "RelayModern",
    fb_api_req_friendly_name: "PolarisPostActionLoadPostQueryQuery",
    variables: JSON.stringify({
      shortcode: shortcode,
      fetch_tagged_user_count: null,
      hoisted_comment_id: null,
      hoisted_reply_id: null,
    }),
    server_timestamps: true,
    doc_id: "8845758582119845",
  });

  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        hostname: "www.instagram.com",
        path: "/graphql/query",
        method: "POST",
        headers: {
          "User-Agent": "Mozilla/5.0 (Linux; Android 11; SAMSUNG SM-G973U) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/14.2 Chrome/87.0.4280.141 Mobile Safari/537.36",
          "Accept": "*/*",
          "Accept-Language": "en-US,en;q=0.5",
          "Content-Type": "application/x-www-form-urlencoded",
          "X-FB-Friendly-Name": "PolarisPostActionLoadPostQueryQuery",
          "X-CSRFToken": csrfToken,
          "X-IG-App-ID": "936619743392459",
          "X-FB-LSD": lsd,
          "X-ASBD-ID": "359341",
          "X-IG-WWW-Claim": "0",
          "Sec-Fetch-Dest": "empty",
          "Sec-Fetch-Mode": "cors",
          "Sec-Fetch-Site": "same-origin",
          "Origin": "https://www.instagram.com",
          "Referer": `https://www.instagram.com/p/${shortcode}/`,
          "Cookie": cookies,
          "Content-Length": String(Buffer.byteLength(body)),
        },
      },
      (res) => {
        let data = "";
        res.on("data", (chunk) => { data += chunk; });
        res.on("end", () => {
          try {
            const json = JSON.parse(data);
            const media = json?.data?.xdt_shortcode_media;
            if (media && media.is_video && media.video_url) {
              resolve({
                videoUrl: media.video_url,
                title: media.title || `${media.owner?.username || "Instagram"} - Reel`,
                owner: media.owner?.username || "",
              });
            } else if (json?.require_login || json?.message?.includes("login")) {
              reject(new Error("Instagram requires login"));
            } else {
              reject(new Error("No video data in Instagram response"));
            }
          } catch {
            reject(new Error("Failed to parse Instagram response"));
          }
        });
        res.on("error", reject);
      }
    );
    req.on("error", reject);
    req.setTimeout(15000, () => { req.destroy(); reject(new Error("Instagram request timed out")); });
    req.write(body);
    req.end();
  });
}

async function downloadAudioViaBrowser(url: string): Promise<{ audioPath: string; title: string }> {
  console.log("Launching headless browser to capture video...");
  const browser = await puppeteer.launch({
    executablePath: "/nix/store/zi4f80l169xlmivz8vja8wlphq74qqk0-chromium-125.0.6422.141/bin/chromium",
    headless: true,
    args: [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-dev-shm-usage",
      "--disable-gpu",
      "--disable-extensions",
      "--no-first-run",
      "--no-zygote",
      "--single-process",
      "--autoplay-policy=no-user-gesture-required",
    ],
  });

  const audioPath = join(tmpdir(), `audio-${randomUUID()}.wav`);
  let title = "Video";

  try {
    const shortcode = extractInstagramShortcode(url);

    const page = await browser.newPage();
    await page.setUserAgent(BROWSER_UA);
    await page.setViewport({ width: 1080, height: 1920 });

    const streamChunks = new Map<string, Buffer[]>();
    let totalBuffered = 0;
    const MAX_BUFFER_BYTES = 50 * 1024 * 1024;
    let lastChunkTime = Date.now();

    page.on("response", async (res) => {
      try {
        const contentType = res.headers()["content-type"] || "";
        if (contentType.includes("video/") && res.status() === 200 && totalBuffered < MAX_BUFFER_BYTES) {
          const buf = await res.buffer();
          const resUrl = res.url();
          const baseUrl = resUrl.split("?")[0];
          if (!streamChunks.has(baseUrl)) streamChunks.set(baseUrl, []);
          streamChunks.get(baseUrl)!.push(buf);
          totalBuffered += buf.length;
          lastChunkTime = Date.now();
          const boxType = buf.length >= 8 ? buf.slice(4, 8).toString("ascii") : "?";
          console.log(`Browser chunk: ${boxType} ${buf.length}b (total: ${(totalBuffered / 1024).toFixed(0)}KB)`);
        }
      } catch {}
    });

    const directUrl = shortcode
      ? `https://www.instagram.com/reel/${shortcode}/`
      : url;

    console.log(`Browser navigating to: ${directUrl}`);
    await page.goto(directUrl, { waitUntil: "networkidle2", timeout: 45000 });

    const pageTitle = await page.title();
    if (pageTitle && pageTitle.length > 3 && pageTitle.toLowerCase() !== "instagram") {
      title = pageTitle.replace(/ on Instagram.*$/i, "").replace(/ \| Instagram$/i, "").trim() || title;
    }

    try {
      const captionText = await page.evaluate(() => {
        const metaDesc = document.querySelector('meta[property="og:title"], meta[name="description"]');
        if (metaDesc) {
          const content = metaDesc.getAttribute("content") || "";
          if (content.length > 5 && content.length < 150) return content;
        }
        const spans = Array.from(document.querySelectorAll("span"));
        for (const span of spans) {
          const text = span.innerText?.trim();
          if (text && text.length > 10 && text.length < 120 && !text.includes("Log In") && !text.includes("Sign Up")) {
            return text;
          }
        }
        return "";
      });
      if (captionText && captionText.length > 5) {
        title = captionText.length > 80 ? captionText.substring(0, 77) + "..." : captionText;
      }
    } catch {}

    try {
      await page.evaluate(() => {
        const video = document.querySelector("video");
        if (video) {
          video.muted = false;
          video.currentTime = 0;
          video.play();
        }
        const playBtn = document.querySelector('[aria-label="Play"], [role="button"]');
        if (playBtn) (playBtn as HTMLElement).click();
      });
      const waitForChunks = async (maxWaitMs: number, idleMs: number) => {
        const deadline = Date.now() + maxWaitMs;
        while (Date.now() < deadline) {
          await new Promise(r => setTimeout(r, 1000));
          if (totalBuffered > 0 && Date.now() - lastChunkTime > idleMs) break;
        }
      };
      await waitForChunks(30000, 3000);
    } catch {}

    await page.close().catch(() => {});

    const assembleAndConvert = async (): Promise<boolean> => {
      for (const [baseUrl, chunks] of streamChunks) {
        if (chunks.length < 2) continue;
        const hasFtyp = chunks.some(c => c.length >= 8 && c.slice(4, 8).toString("ascii") === "ftyp");
        if (!hasFtyp) continue;

        const combined = Buffer.concat(chunks);
        const tmpStream = join(tmpdir(), `stream-${randomUUID()}.mp4`);
        try {
          await writeFile(tmpStream, combined);
          const { execSync } = await import("child_process");
          const probeOut = execSync(
            `ffprobe -v error -show_streams -of json "${tmpStream}"`,
            { timeout: 5000 }
          ).toString();
          const info = JSON.parse(probeOut);
          const hasAudio = info.streams?.some((s: any) => s.codec_type === "audio");

          if (hasAudio) {
            console.log(`Found audio stream: ${combined.length}b from ...${baseUrl.slice(-40)}`);
            await convertToWav(tmpStream, audioPath);
            await unlink(tmpStream).catch(() => {});
            return true;
          }
          await unlink(tmpStream).catch(() => {});
        } catch {
          await unlink(tmpStream).catch(() => {});
        }
      }

      for (const [baseUrl, chunks] of streamChunks) {
        if (chunks.length < 2) continue;
        const hasFtyp = chunks.some(c => c.length >= 8 && c.slice(4, 8).toString("ascii") === "ftyp");
        if (!hasFtyp) continue;

        const combined = Buffer.concat(chunks);
        const tmpStream = join(tmpdir(), `stream-${randomUUID()}.mp4`);
        try {
          await writeFile(tmpStream, combined);
          await convertToWav(tmpStream, audioPath);
          await unlink(tmpStream).catch(() => {});
          console.log(`Converted video stream to audio: ${combined.length}b`);
          return true;
        } catch {
          await unlink(tmpStream).catch(() => {});
        }
      }
      return false;
    };

    if (await assembleAndConvert()) {
      return { audioPath, title };
    }

    throw new Error("Browser could not capture playable video data");
  } finally {
    await browser.close().catch(() => {});
  }
}

function fetchInstagramProxyData(shortcode: string): Promise<{ videoUrl: string; title: string }> {
  return new Promise((resolve, reject) => {
    https.get(
      {
        hostname: "gram-grabberz.vercel.app",
        path: `/api/instagram/p/${shortcode}`,
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
          "Accept": "application/json",
        },
      },
      (res) => {
        let data = "";
        res.on("data", (chunk) => { data += chunk; });
        res.on("end", () => {
          try {
            const json = JSON.parse(data);
            if (json.error) {
              reject(new Error(`Instagram proxy error: ${json.error}`));
              return;
            }
            const media = json?.data?.xdt_shortcode_media;
            if (media && media.is_video && media.video_url) {
              resolve({
                videoUrl: media.video_url,
                title: media.title || `${media.owner?.username || "Instagram"} - Reel`,
              });
            } else {
              reject(new Error("No video data from proxy"));
            }
          } catch {
            reject(new Error("Failed to parse proxy response"));
          }
        });
        res.on("error", reject);
      }
    ).on("error", reject);
  });
}

async function downloadAudioViaInstagramAPI(url: string): Promise<{ audioPath: string; title: string }> {
  const shortcode = extractInstagramShortcode(url);
  if (!shortcode) throw new Error("Could not extract Instagram shortcode");

  console.log(`Instagram shortcode: ${shortcode}`);

  let videoUrl: string | null = null;
  let title = "Instagram Video";

  const pageData = await new Promise<{ cookies: string; html: string }>((resolve, reject) => {
    https.get(
      `https://www.instagram.com/reel/${shortcode}/`,
      {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
          "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "Accept-Language": "en-US,en;q=0.5",
          "Accept-Encoding": "identity",
        },
      },
      (res) => {
        const cookies = (res.headers["set-cookie"] || []).map((c) => c.split(";")[0]).join("; ");
        let html = "";
        res.on("data", (chunk) => { html += chunk; });
        res.on("end", () => resolve({ cookies, html }));
        res.on("error", reject);
      }
    ).on("error", reject);
  });

  const csrfMatch = pageData.cookies.match(/csrftoken=([^;,\s]+)/);
  const csrfToken = csrfMatch ? csrfMatch[1] : "";
  const lsdMatch = pageData.html.match(/"LSD",\[\],\{"token":"([^"]+)"\}/) ||
    pageData.html.match(/"lsd":"([^"]+)"/);
  const lsd = lsdMatch ? lsdMatch[1] : "";

  try {
    const result = await makeInstagramGraphQLRequest(shortcode, pageData.cookies, csrfToken, lsd);
    videoUrl = result.videoUrl;
    title = result.title;
    console.log(`Instagram GraphQL success: ${title}`);
  } catch (graphqlError: any) {
    console.log(`Instagram direct GraphQL failed: ${graphqlError.message}, trying proxy API...`);

    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        if (attempt > 0) {
          console.log(`Proxy retry attempt ${attempt + 1}/3 after ${attempt * 5}s delay...`);
          await new Promise(r => setTimeout(r, attempt * 5000));
        }
        const proxyResult = await fetchInstagramProxyData(shortcode);
        videoUrl = proxyResult.videoUrl;
        title = proxyResult.title;
        console.log(`Instagram proxy API success: ${title}`);
        break;
      } catch (proxyError: any) {
        console.log(`Proxy attempt ${attempt + 1} failed: ${proxyError.message}`);
        if (attempt === 2) throw proxyError;
        if (!proxyError.message.includes("tooManyRequests")) throw proxyError;
      }
    }
  }

  if (!videoUrl) throw new Error("Could not get Instagram video URL");

  const tmpVideo = join(tmpdir(), `ig-${randomUUID()}.mp4`);
  const audioPath = join(tmpdir(), `audio-${randomUUID()}.wav`);

  try {
    await downloadFileWithCookies(videoUrl, tmpVideo, pageData.cookies);
    await convertToWav(tmpVideo, audioPath);
  } finally {
    await unlink(tmpVideo).catch(() => {});
  }

  return { audioPath, title };
}

function getPlatformName(url: string): string {
  try {
    const hostname = new URL(url).hostname.toLowerCase();
    if (hostname.includes("instagram.com")) return "Instagram";
    if (hostname.includes("facebook.com") || hostname.includes("fb.watch")) return "Facebook";
    if (hostname.includes("tiktok.com")) return "TikTok";
    if (hostname.includes("twitter.com") || hostname.includes("x.com")) return "X (Twitter)";
    if (hostname.includes("reddit.com") || hostname.includes("redd.it")) return "Reddit";
    if (hostname.includes("youtube.com") || hostname.includes("youtu.be")) return "YouTube";
    if (hostname.includes("vimeo.com")) return "Vimeo";
    if (hostname.includes("twitch.tv")) return "Twitch";
  } catch {}
  return "this platform";
}

function getPlatformErrorMessage(url: string): string {
  const platform = getPlatformName(url);

  switch (platform) {
    case "Instagram":
      return "Instagram is temporarily limiting access. This usually resolves within a few minutes. Please try again shortly, or copy the video to YouTube and paste that link here instead.";
    case "Facebook":
      return "Facebook restricts most video content to logged-in users. Try sharing the video publicly or uploading it to YouTube, then paste that link here.";
    case "TikTok":
      return "This TikTok video couldn't be accessed. It may be private, region-locked, or the link may have expired. Try a different TikTok link or copy the video to YouTube.";
    case "X (Twitter)":
      return "This X/Twitter video couldn't be downloaded. The tweet may be private or deleted. Try a public tweet with video.";
    case "Reddit":
      return "This Reddit video couldn't be downloaded. Reddit video hosting can be unreliable for external access. Try a different Reddit post or use a YouTube link instead.";
    default:
      return `Could not download this video from ${platform}. The content may be private, require login, or the URL may be invalid. Try a public YouTube link instead.`;
  }
}

async function downloadAudio(url: string): Promise<{ audioPath: string; title: string }> {
  try {
    return await downloadAudioViaYtdlp(url);
  } catch (ytdlpError: any) {
    console.log(`yt-dlp failed: ${ytdlpError.message?.slice(0, 150)}`);

    if (isInstagramUrl(url)) {
      try {
        console.log("Trying Instagram API extraction...");
        return await downloadAudioViaInstagramAPI(url);
      } catch (igError: any) {
        console.log(`Instagram API failed: ${igError.message?.slice(0, 150)}`);
      }
    }

    if (process.env.COBALT_API_URL) {
      try {
        console.log("Trying cobalt API fallback...");
        return await downloadAudioViaCobalt(url);
      } catch (cobaltError: any) {
        console.log(`Cobalt failed: ${cobaltError.message?.slice(0, 150)}`);
      }
    }

    try {
      console.log("Trying web scraping fallback...");
      return await downloadAudioViaScraping(url);
    } catch (scrapeError: any) {
      console.log(`Web scraping failed: ${(scrapeError as Error).message?.slice(0, 150)}`);
    }

    try {
      console.log("Trying headless browser capture...");
      return await downloadAudioViaBrowser(url);
    } catch (browserError: any) {
      console.log(`Browser capture failed: ${browserError.message?.slice(0, 150)}`);
      console.error(`All download methods failed for: ${url}`);
      throw new Error(getPlatformErrorMessage(url));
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
