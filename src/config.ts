import "dotenv/config";

const dbUrl = process.env.DATABASE_URL ?? "";
console.log("CONFIG LOADED. DB_URL Length:", dbUrl.length, "Value:", dbUrl.replace(/:[^:@]+@/, ":****@"));

export const cfg = {
    port: Number(process.env.PORT ?? 8787),
    corsOrigin: process.env.CORS_ORIGIN ?? "http://localhost:3000",
    pgUrl: dbUrl,
    requireIntrHeader: process.env.REQUIRE_INTR_HEADER === "1",
    n8nWebhookUrl: process.env.N8N_WEBHOOK_URL,

    // Environment detection
    nodeEnv: process.env.NODE_ENV ?? "development",
    isProduction: process.env.NODE_ENV === "production",

    // JWT/Auth
    jwtSecret: process.env.JWT_SECRET ?? process.env.SUPABASE_JWT_SECRET ?? "change-me-in-prod",

    // Gemini AI Keys
    geminiApiKey: process.env.GEMINI_API_KEY ?? "",
    geminiApiKeys: [
        process.env.GEMINI_API_KEY,
        process.env.GEMINI_API_KEY_2,
        process.env.GEMINI_API_KEY_3,
    ].filter(Boolean) as string[],

    // NVIDIA NIM (for embeddings)
    nvidiaApiKey: process.env.NVIDIA_API_KEY ?? process.env.NGC_API_KEY ?? "",
    nimEndpoint: process.env.NIM_ENDPOINT ?? "http://localhost:8000",

    // Webhook signing
    webhookSigningKey: process.env.WEBHOOK_SIGNING_KEY ?? "",
};
