// lib/nyxinv-backend/src/routes/documents.ts
import { Router } from 'express';
import multer from 'multer';
import { db } from '../db.js';
import { analyzeDocument } from '../ai/reader.js';

const router = Router();
const upload = multer({ storage: multer.memoryStorage() });

// POST /api/documents/upload
// Ingests a file, reads it with AI, and saves the structured data
router.post('/upload', upload.single('file'), async (req: any, res: any) => {
    try {
        if (!req.file) return res.status(400).json({ ok: false, error: "No file provided" });

        const tenant_id = req.headers['x-tenant-id'] || 'demo';
        const { buffer, originalname, mimetype } = req.file;

        console.log(`🧠 Reading document: ${originalname}...`);

        // 1. CALL THE READER AGENT
        const analysis = await analyzeDocument(buffer, mimetype);

        // 2. SAVE TO MEMORY (Database)
        const result = await db.query(
            `INSERT INTO documents 
       (tenant_id, filename, file_type, extracted_data, summary)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING doc_id, uploaded_at`,
            [
                tenant_id,
                originalname,
                analysis.type || 'unknown',
                JSON.stringify(analysis),
                `Imported from ${analysis.vendor || 'Unknown Vendor'} on ${analysis.date || 'Unknown Date'}`
            ]
        );

        res.json({
            ok: true,
            doc_id: result.rows[0].doc_id,
            analysis: analysis
        });

    } catch (error: any) {
        console.error("Ingestion Error:", error);
        res.status(500).json({ ok: false, error: error.message });
    }
});

// GET /api/documents
// List all "read" documents
router.get('/', async (req: any, res: any) => {
    const tenant_id = req.headers['x-tenant-id'] || 'demo';
    const result = await db.query(
        `SELECT * FROM documents WHERE tenant_id = $1 ORDER BY uploaded_at DESC LIMIT 20`,
        [tenant_id]
    );
    res.json({ ok: true, result: result.rows });
});

export default router;
