// Thin wrapper around Google's Gemini image generation ("Nano Banana Pro")
// — used by the logo/banner generation routes. Server-only: GEMINI_API_KEY
// must never reach the client.
import { GoogleGenAI } from "@google/genai";

// Overridable via env in case the exact model id available to this API key
// differs (Google renames/versions these fairly often) — this is today's
// best-known id for the "Nano Banana Pro" image model at the time this was
// written; check Google AI Studio's model list if generation starts 404ing.
const IMAGE_MODEL = process.env.GEMINI_IMAGE_MODEL || "gemini-3-pro-image-preview";

let client: GoogleGenAI | null = null;
function getClient(): GoogleGenAI {
  if (!client) client = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  return client;
}

// Returns a PNG buffer, or throws if no image came back (e.g. the prompt
// was refused by Gemini's own safety filter).
export async function generateImage(prompt: string): Promise<Buffer> {
  const ai = getClient();
  const response = await ai.models.generateContent({
    model: IMAGE_MODEL,
    contents: prompt,
  });

  const parts = response.candidates?.[0]?.content?.parts ?? [];
  for (const part of parts) {
    if (part.inlineData?.data) {
      return Buffer.from(part.inlineData.data, "base64");
    }
  }
  throw new Error("Gemini returned no image data (prompt may have been refused)");
}
