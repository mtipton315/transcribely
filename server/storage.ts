import { type Transcription, type InsertTranscription, transcriptions } from "@shared/schema";
import { db } from "./db";
import { eq, desc } from "drizzle-orm";

export interface IStorage {
  getTranscriptions(): Promise<Transcription[]>;
  getTranscription(id: number): Promise<Transcription | undefined>;
  createTranscription(data: InsertTranscription): Promise<Transcription>;
  updateTranscription(id: number, data: Partial<InsertTranscription>): Promise<Transcription | undefined>;
  deleteTranscription(id: number): Promise<void>;
}

export class DatabaseStorage implements IStorage {
  async getTranscriptions(): Promise<Transcription[]> {
    return db.select().from(transcriptions).orderBy(desc(transcriptions.createdAt));
  }

  async getTranscription(id: number): Promise<Transcription | undefined> {
    const [result] = await db.select().from(transcriptions).where(eq(transcriptions.id, id));
    return result;
  }

  async createTranscription(data: InsertTranscription): Promise<Transcription> {
    const [result] = await db.insert(transcriptions).values(data).returning();
    return result;
  }

  async updateTranscription(id: number, data: Partial<InsertTranscription>): Promise<Transcription | undefined> {
    const [result] = await db.update(transcriptions).set(data).where(eq(transcriptions.id, id)).returning();
    return result;
  }

  async deleteTranscription(id: number): Promise<void> {
    await db.delete(transcriptions).where(eq(transcriptions.id, id));
  }
}

export const storage = new DatabaseStorage();
