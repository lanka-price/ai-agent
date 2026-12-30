import { GoogleGenAI } from "@google/genai";
import { bumpUsage } from "../admin/usage.js";
import { config } from "../config/index.js";

const ALLOWED = new Set(["audio/mp4", "audio/m4a", "audio/aac", "audio/mpeg", "audio/wav", "audio/webm", "audio/3gpp"]);

export async function transcribeSpeech(audioBase64: string, mimeType: string, language: "en" | "si" | "ta"): Promise<{ text: string; provider: string; model: string; estimatedUsd: number }> {
  if (!ALLOWED.has(mimeType)) throw new Error("INVALID_AUDIO");
  const bytes = Buffer.from(audioBase64, "base64");
  if (bytes.length < 200 || bytes.length > 2_500_000) throw new Error("INVALID_AUDIO");
  const key = config.geminiApiKey?.trim();
  if (!key) throw new Error("STT_UNAVAILABLE");
  const model = config.youtubeTranscribeModel;
  const client = new GoogleGenAI({ apiKey: key, httpOptions: { timeout: 45_000 } });
  const hint = language === "si" ? "Sinhala" : language === "ta" ? "Tamil" : "English";
  const response = await client.models.generateContent({
    model,
    contents: [{
      role: "user",
      parts: [
        { inlineData: { mimeType: mimeType === "audio/m4a" ? "audio/mp4" : mimeType, data: audioBase64 } },
        { text: `Transcribe this farmer's question in ${hint}. Return only the spoken words, no commentary.` },
      ],
    }],
    config: { temperature: 0 },
  });
  const text = (response.text ?? "").trim();
  if (!text) throw new Error("STT_EMPTY");
  bumpUsage("gemini-stt", "calls");
  // Gemini Flash audio is billed per second; 15 s of speech is the common clip. This is an estimate, not an invoice.
  return { text, provider: "gemini", model, estimatedUsd: 0.001 };
}
