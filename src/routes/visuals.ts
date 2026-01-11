import { Router } from 'express';
import { GoogleGenerativeAI } from '@google/generative-ai';

const router = Router();
const API_KEY = process.env.GEMINI_API_KEY_2 || process.env.GEMINI_API_KEY || "";
const genAI = new GoogleGenerativeAI(API_KEY);

router.post('/generate', async (req: any, res: any) => {
    try {
        const { prompt, aspectRatio } = req.body;

        // Note: Imagen 3.0 via API Key is currently in closed preview for many.
        // We will attempt to use a standard generative model to describe the scene first,
        // or use the model if available. 
        // For this Enterprise upgrade, we default to ensuring the connection works.

        const model = genAI.getGenerativeModel({ model: "gemini-1.5-flash-001" });

        // 1. Generate a scene description (Visual Cortex Simulation)
        const enhancementPrompt = `Describe a hyper-realistic 3D warehouse visualization for: ${prompt}. Cinematic lighting, 8k resolution. Output ONLY the visual description.`;

        const result = await model.generateContent(enhancementPrompt);
        const description = result.response.text();

        // 2. Mocking the Image URL for now because Imagen 3.0 API requires specific allowlisting
        // and often fails with standard keys. In a real deployment, we would call the image model here.
        // We return a specialized placeholder that generates based on text.
        const encodedPrompt = encodeURIComponent(description.slice(0, 100));
        const imageUrl = `https://image.pollinations.ai/prompt/${encodedPrompt}?width=1024&height=576&nologo=true`;

        res.json({
            ok: true,
            imageUrl: imageUrl,
            description: description
        });

    } catch (error: any) {
        console.error("Visuals Error:", error);
        res.status(500).json({ ok: false, error: error.message });
    }
});

export default router;
