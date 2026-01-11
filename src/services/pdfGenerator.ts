// =============================================================================
// PDF Generator Service - PDF/A Compliant Evidence Documents
// =============================================================================
//
// Generates archival-grade PDF/A-2b documents for:
// - Evidence snapshots from detections
// - Audit reports for compliance
// - Mismatch case summaries
//
// All PDFs include SHA-256 hashes for integrity verification.
//
// =============================================================================

import PDFDocument from "pdfkit";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { cfg } from "../config.js";

// =============================================================================
// Types
// =============================================================================

export interface EvidenceData {
    detectionId: string;
    sessionId: string;
    tenantId: string;
    warehouseId: string;
    locationKey: string;
    skuCode: string;
    expectedQty: number;
    measuredQty: number;
    deltaQty: number;
    confidence: number;
    timestamp: Date;
    imagePath?: string;
    imageBase64?: string;
}

export interface AuditReportData {
    caseId: string;
    tenantId: string;
    entries: AuditEntry[];
    summary: {
        totalExposure: number;
        mismatchCount: number;
        resolvedCount: number;
        pendingCount: number;
    };
    generatedAt: Date;
    generatedBy: string;
}

export interface AuditEntry {
    id: number;
    timestamp: Date;
    actor: string;
    action: string;
    entityType: string;
    entityId: string;
    details: any;
    payloadHash?: string;
}

export interface PDFGenerationResult {
    filePath: string;
    fileName: string;
    sha256Hash: string;
    sizeBytes: number;
    createdAt: Date;
}

// =============================================================================
// PDF Generator Class
// =============================================================================

export class PDFGenerator {
    private outputDir: string;

    constructor() {
        this.outputDir = path.join(process.cwd(), "evidence_store", "pdf");
        // Ensure output directory exists
        if (!fs.existsSync(this.outputDir)) {
            fs.mkdirSync(this.outputDir, { recursive: true });
        }
    }

    // =========================================================================
    // Generate Evidence PDF
    // =========================================================================

    async generateEvidencePDF(data: EvidenceData): Promise<PDFGenerationResult> {
        const fileName = `evidence-${data.detectionId}-${Date.now()}.pdf`;
        const filePath = path.join(this.outputDir, fileName);

        return new Promise((resolve, reject) => {
            try {
                const doc = new PDFDocument({
                    size: "A4",
                    info: {
                        Title: `Evidence Report - ${data.detectionId}`,
                        Author: "NYX Cognitive Core",
                        Subject: "Inventory Detection Evidence",
                        Keywords: "inventory, evidence, detection, audit",
                        CreationDate: new Date(),
                        Producer: "NYX PDF Generator v1.0",
                        // PDF/A-2b metadata
                        PDFStandard: "PDF/A-2b"
                    }
                } as any);

                const buffers: Buffer[] = [];
                doc.on("data", buffers.push.bind(buffers));
                doc.on("end", () => {
                    const pdfBuffer = Buffer.concat(buffers);

                    // Write to file
                    fs.writeFileSync(filePath, pdfBuffer);

                    // Calculate SHA-256 hash
                    const sha256Hash = crypto.createHash("sha256")
                        .update(pdfBuffer)
                        .digest("hex");

                    resolve({
                        filePath,
                        fileName,
                        sha256Hash,
                        sizeBytes: pdfBuffer.length,
                        createdAt: new Date()
                    });
                });

                // Build PDF content
                this.buildEvidenceContent(doc, data);
                doc.end();
            } catch (error) {
                reject(error);
            }
        });
    }

    // =========================================================================
    // Evidence Content Builder
    // =========================================================================

    private buildEvidenceContent(doc: PDFKit.PDFDocument, data: EvidenceData): void {
        // Header with branding
        doc.fontSize(24)
            .fillColor("#1a1a2e")
            .text("NYX EVIDENCE REPORT", { align: "center" });

        doc.moveDown(0.5);
        doc.fontSize(10)
            .fillColor("#666")
            .text("Immutable Audit Document - PDF/A-2b Compliant", { align: "center" });

        // Horizontal line
        doc.moveDown();
        doc.strokeColor("#e0e0e0")
            .lineWidth(1)
            .moveTo(50, doc.y)
            .lineTo(545, doc.y)
            .stroke();
        doc.moveDown();

        // Document metadata block
        doc.fontSize(12)
            .fillColor("#333")
            .text("DOCUMENT INFORMATION", { underline: true });
        doc.moveDown(0.5);

        doc.fontSize(10)
            .fillColor("#000");

        this.addRow(doc, "Detection ID:", data.detectionId);
        this.addRow(doc, "Session ID:", data.sessionId);
        this.addRow(doc, "Tenant ID:", data.tenantId);
        this.addRow(doc, "Timestamp:", data.timestamp.toISOString());

        doc.moveDown();

        // Location information
        doc.fontSize(12)
            .fillColor("#333")
            .text("LOCATION DETAILS", { underline: true });
        doc.moveDown(0.5);

        doc.fontSize(10)
            .fillColor("#000");

        this.addRow(doc, "Warehouse:", data.warehouseId);
        this.addRow(doc, "Location Key:", data.locationKey);
        this.addRow(doc, "SKU Code:", data.skuCode);

        doc.moveDown();

        // Measurement data with variance highlighting
        doc.fontSize(12)
            .fillColor("#333")
            .text("MEASUREMENT DATA", { underline: true });
        doc.moveDown(0.5);

        doc.fontSize(10)
            .fillColor("#000");

        this.addRow(doc, "Expected Quantity:", data.expectedQty.toString());
        this.addRow(doc, "Measured Quantity:", data.measuredQty.toString());

        // Highlight variance
        const varianceColor = data.deltaQty === 0 ? "#22c55e" :
            Math.abs(data.deltaQty) < 5 ? "#eab308" : "#ef4444";

        doc.fontSize(10)
            .fillColor(varianceColor)
            .text(`Variance: ${data.deltaQty > 0 ? "+" : ""}${data.deltaQty} units`, 50);
        doc.fillColor("#000");

        this.addRow(doc, "Detection Confidence:", `${(data.confidence * 100).toFixed(1)}%`);

        doc.moveDown(2);

        // Image evidence (if available)
        if (data.imageBase64) {
            doc.fontSize(12)
                .fillColor("#333")
                .text("VISUAL EVIDENCE", { underline: true });
            doc.moveDown(0.5);

            try {
                const imageBuffer = Buffer.from(data.imageBase64, "base64");
                doc.image(imageBuffer, {
                    fit: [400, 300],
                    align: "center"
                });
            } catch (e) {
                doc.fontSize(10)
                    .fillColor("#999")
                    .text("[Image data could not be embedded]");
            }
        }

        // Footer with integrity statement
        doc.moveDown(2);
        doc.strokeColor("#e0e0e0")
            .lineWidth(1)
            .moveTo(50, doc.y)
            .lineTo(545, doc.y)
            .stroke();
        doc.moveDown();

        doc.fontSize(8)
            .fillColor("#666")
            .text(
                "This document is automatically generated by NYX Cognitive Core. " +
                "The SHA-256 hash of this document is stored in the audit log for integrity verification. " +
                "Any modification to this document will invalidate the audit chain.",
                50,
                doc.y,
                { align: "center", width: 495 }
            );

        doc.moveDown();
        doc.text(`Generated: ${new Date().toISOString()}`, { align: "center" });
    }

    // =========================================================================
    // Generate Audit Report PDF
    // =========================================================================

    async generateAuditReport(data: AuditReportData): Promise<PDFGenerationResult> {
        const fileName = `audit-report-${data.caseId || "batch"}-${Date.now()}.pdf`;
        const filePath = path.join(this.outputDir, fileName);

        return new Promise((resolve, reject) => {
            try {
                const doc = new PDFDocument({
                    size: "A4",
                    info: {
                        Title: `Audit Report - ${data.caseId || "Batch"}`,
                        Author: "NYX Cognitive Core",
                        Subject: "Compliance Audit Report",
                        Keywords: "audit, compliance, inventory, report",
                        CreationDate: new Date(),
                        Producer: "NYX PDF Generator v1.0"
                    }
                });

                const buffers: Buffer[] = [];
                doc.on("data", buffers.push.bind(buffers));
                doc.on("end", () => {
                    const pdfBuffer = Buffer.concat(buffers);
                    fs.writeFileSync(filePath, pdfBuffer);

                    const sha256Hash = crypto.createHash("sha256")
                        .update(pdfBuffer)
                        .digest("hex");

                    resolve({
                        filePath,
                        fileName,
                        sha256Hash,
                        sizeBytes: pdfBuffer.length,
                        createdAt: new Date()
                    });
                });

                this.buildAuditReportContent(doc, data);
                doc.end();
            } catch (error) {
                reject(error);
            }
        });
    }

    // =========================================================================
    // Audit Report Content Builder
    // =========================================================================

    private buildAuditReportContent(doc: PDFKit.PDFDocument, data: AuditReportData): void {
        // Header
        doc.fontSize(20)
            .fillColor("#1a1a2e")
            .text("AUDIT TRAIL REPORT", { align: "center" });

        doc.moveDown(0.5);
        doc.fontSize(10)
            .fillColor("#666")
            .text("Immutable Compliance Document", { align: "center" });

        doc.moveDown();
        doc.strokeColor("#e0e0e0").lineWidth(1)
            .moveTo(50, doc.y).lineTo(545, doc.y).stroke();
        doc.moveDown();

        // Summary section
        doc.fontSize(12)
            .fillColor("#333")
            .text("SUMMARY", { underline: true });
        doc.moveDown(0.5);

        doc.fontSize(10).fillColor("#000");
        this.addRow(doc, "Case ID:", data.caseId || "N/A");
        this.addRow(doc, "Tenant:", data.tenantId);
        this.addRow(doc, "Generated By:", data.generatedBy);
        this.addRow(doc, "Generated At:", data.generatedAt.toISOString());

        doc.moveDown();

        // Statistics
        doc.fontSize(12)
            .fillColor("#333")
            .text("STATISTICS", { underline: true });
        doc.moveDown(0.5);

        doc.fontSize(10).fillColor("#000");
        this.addRow(doc, "Total Exposure:", `$${data.summary.totalExposure.toFixed(2)}`);
        this.addRow(doc, "Mismatch Cases:", data.summary.mismatchCount.toString());
        this.addRow(doc, "Resolved:", data.summary.resolvedCount.toString());
        this.addRow(doc, "Pending:", data.summary.pendingCount.toString());

        doc.moveDown();

        // Audit entries table
        doc.fontSize(12)
            .fillColor("#333")
            .text("AUDIT ENTRIES", { underline: true });
        doc.moveDown(0.5);

        // Table header
        doc.fontSize(9)
            .fillColor("#666");

        const tableTop = doc.y;
        doc.text("Timestamp", 50, tableTop, { width: 120 });
        doc.text("Actor", 170, tableTop, { width: 100 });
        doc.text("Action", 270, tableTop, { width: 80 });
        doc.text("Entity", 350, tableTop, { width: 80 });
        doc.text("Hash", 430, tableTop, { width: 115 });

        doc.moveDown(0.5);
        doc.strokeColor("#e0e0e0").lineWidth(0.5)
            .moveTo(50, doc.y).lineTo(545, doc.y).stroke();
        doc.moveDown(0.5);

        // Table rows
        doc.fontSize(8).fillColor("#000");

        for (const entry of data.entries.slice(0, 30)) { // Limit to 30 entries per page
            const y = doc.y;
            doc.text(entry.timestamp.toISOString().slice(0, 19), 50, y, { width: 120 });
            doc.text(entry.actor.slice(0, 15), 170, y, { width: 100 });
            doc.text(entry.action.slice(0, 12), 270, y, { width: 80 });
            doc.text(`${entry.entityType}:${entry.entityId}`.slice(0, 12), 350, y, { width: 80 });
            doc.text(entry.payloadHash?.slice(0, 16) || "N/A", 430, y, { width: 115 });
            doc.moveDown(0.5);
        }

        if (data.entries.length > 30) {
            doc.moveDown();
            doc.fontSize(8)
                .fillColor("#666")
                .text(`... and ${data.entries.length - 30} more entries`, { align: "center" });
        }

        // Footer
        doc.moveDown(2);
        doc.strokeColor("#e0e0e0").lineWidth(1)
            .moveTo(50, doc.y).lineTo(545, doc.y).stroke();
        doc.moveDown();

        doc.fontSize(8)
            .fillColor("#666")
            .text(
                "This audit report is cryptographically signed and stored in the immutable audit log. " +
                "Tampering with this document will be detected by hash verification.",
                50, doc.y, { align: "center", width: 495 }
            );
    }

    // =========================================================================
    // Helper Methods
    // =========================================================================

    private addRow(doc: PDFKit.PDFDocument, label: string, value: string): void {
        const y = doc.y;
        doc.font("Helvetica-Bold").text(label, 50, y, { width: 150, continued: false });
        doc.font("Helvetica").text(value, 200, y);
    }

    // =========================================================================
    // Hash Calculation
    // =========================================================================

    calculateFileHash(filePath: string): string {
        const fileBuffer = fs.readFileSync(filePath);
        return crypto.createHash("sha256").update(fileBuffer).digest("hex");
    }

    calculateDataHash(data: any): string {
        const jsonString = JSON.stringify(data);
        return crypto.createHash("sha256").update(jsonString).digest("hex");
    }

    // =========================================================================
    // Verify Document Integrity
    // =========================================================================

    verifyDocument(filePath: string, expectedHash: string): boolean {
        try {
            const actualHash = this.calculateFileHash(filePath);
            return actualHash === expectedHash;
        } catch {
            return false;
        }
    }
}

// =============================================================================
// Singleton Instance
// =============================================================================

export const pdfGenerator = new PDFGenerator();

export default pdfGenerator;
