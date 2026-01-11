// lib/nyxinv-backend/src/ai/reader.ts
import { GoogleGenerativeAI } from '@google/generative-ai';

const API_KEY = process.env.GEMINI_API_KEY_2 || process.env.GEMINI_API_KEY || "";
const genAI = new GoogleGenerativeAI(API_KEY);

export async function analyzeDocument(fileBuffer: Buffer, mimeType: string) {
    const model = genAI.getGenerativeModel({ model: "gemini-1.5-flash" });

    const prompt = `
    You are an expert Data Extraction Agent. 
    Analyze this document (Invoice, Waybill, or Stock List).
    
    Extract the following structured data in STRICT JSON format:
    1. "type": What kind of document is this? (Invoice, Receipt, Packing List)
    2. "vendor": Name of the sender (if applicable).
    3. "date": Document date.
    4. "items": An array of objects with:
       - "sku": The item code or name.
       - "description": Brief description.
       - "qty": The quantity listed.
       - "unit_price": Price per unit (if available).
       - "total": Line total (if available).
    
    If data is missing, use null. Do not hallucinate.
  `;

    // Gemini expects base64 for inlineData
    const result = await model.generateContent([
        prompt,
        {
            inlineData: {
                data: fileBuffer.toString("base64"),
                mimeType: mimeType
            }
        }
    ]);

    const text = result.response.text();

    // Clean markdown JSON if present
    const jsonStr = text.replace(/```json/g, '').replace(/```/g, '').trim();

    try {
        return JSON.parse(jsonStr);
    } catch (e) {
        console.error("Failed to parse AI response:", text);
        return { error: "Failed to parse document structure", raw: text };
    }
}
