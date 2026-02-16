import type { Express } from "express";
import { createServer, type Server } from "http";
import { storage } from "./storage";
import { spawn } from "child_process";
import { unlink, readFile, stat } from "fs/promises";
import { randomUUID } from "crypto";
import { tmpdir } from "os";
import { join } from "path";
import OpenAI, { toFile } from "openai";
import { z } from "zod";

const submitUrlSchema = z.object({
  url: z.string().url("Please provide a valid URL"),
});

const openai = new OpenAI({
  apiKey: process.env.AI_INTEGRATIONS_OPENAI_API_KEY,
  baseURL: process.env.AI_INTEGRATIONS_OPENAI_BASE_URL,
});

const MAX_AUDIO_SIZE = 24 * 1024 * 1024;

async function downloadAudio(url: string): Promise<{ audioPath: string; title: string }> {
  const outputPath = join(tmpdir(), `audio-${randomUUID()}.wav`);
  const titleResult = await new Promise<string>((resolve) => {
    const proc = spawn("yt-dlp", ["--get-title", "--no-warnings", url]);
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
      url,
    ]);
    let stderr = "";
    proc.stderr.on("data", (data) => { stderr += data.toString(); });
    proc.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`Download failed: ${stderr}`));
    });
    proc.on("error", (err) => reject(err));
  });

  return { audioPath: outputPath, title: titleResult };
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
