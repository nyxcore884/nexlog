import fs from "fs";
import path from "path";
import { pdfGenerator, EvidenceData } from "../services/pdfGenerator.js";

const ROOT = path.join(process.cwd(), "evidence_store");
if (!fs.existsSync(ROOT)) {
    fs.mkdirSync(ROOT, { recursive: true });
}

export function evidencePath(assetId: string) {
    return path.join(ROOT, `${assetId}.pdf`); // Changed to .pdf
}

export async function writeEvidence(assetId: string, content: string | EvidenceData) {
    // If content is string (legacy), wrap in EvidenceData
    if (typeof content === "string") {
        // Fallback for legacy calls - simplified PDF
        // In production this should always be EvidenceData
        // For now, we assume it's just text
        fs.writeFileSync(path.join(ROOT, `${assetId}.txt`), content, "utf-8");
        return;
    }

    try {
        const result = await pdfGenerator.generateEvidencePDF(content);
        // In a real S3 setup, we'd upload result.filePath to S3 here
        // For local dev, we keep it on disk
        console.log(`Evidence generated: ${result.filePath}`);
    } catch (e) {
        console.error("Failed to generate PDF evidence:", e);
        // Fallback or re-throw
    }
}

export function readEvidence(assetId: string) {
    // Check for PDF first
    const pdfP = evidencePath(assetId);
    if (fs.existsSync(pdfP)) {
        return fs.readFileSync(pdfP); // Returns Buffer
    }
    // Check for txt legacy
    const txtP = path.join(ROOT, `${assetId}.txt`);
    if (fs.existsSync(txtP)) {
        return fs.readFileSync(txtP, "utf-8");
    }
    return null;
}
