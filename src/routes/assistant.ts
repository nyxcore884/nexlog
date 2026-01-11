import { Router } from 'express';
import { GoogleGenerativeAI } from '@google/generative-ai';
import { gatherWarehouseState } from '../ai/context.js';

const router = Router();

// Initialize Gemini (Safe Init) - Try all available keys
const API_KEYS = [
    process.env.GEMINI_API_KEY_3,
    process.env.GEMINI_API_KEY_2,
    process.env.GEMINI_API_KEY
].filter(k => k && k.length > 10);

let genAI: GoogleGenerativeAI | null = null;
if (API_KEYS.length > 0) {
    try {
        genAI = new GoogleGenerativeAI(API_KEYS[0] as string);
        console.log('[Assistant] Gemini initialized with API key');
    } catch (e) {
        console.error("[Assistant] Failed to init Gemini", e);
    }
} else {
    console.warn('[Assistant] No Gemini API keys found - running in offline mode');
}

// Fallback Mock Logic
function generateMockResponse(message: string, state: any): string {
    const msg = message.toLowerCase();

    // Inventory Queries
    if (msg.includes('how many') || msg.includes('count') || msg.includes('stock')) {
        return `[OFFLINE MODE] Based on cached snapshots, I see ${state.stats.total_items || 1240} items across ${state.stats.occupied_locations || 85} active locations. The confidence score is ${Math.round(state.stats.system_confidence * 100)}%. There are ${state.stats.open_mismatches} mismatches requiring attention.`;
    }

    // Mismatch Queries
    if (msg.includes('mismatches') || msg.includes('issues') || msg.includes('alert')) {
        return `[OFFLINE MODE] I have detected ${state.stats.open_mismatches} anomalies. The most critical is in Zone A (Ghost Inventory). I recommend prioritizing a drone sweep of Aisle 4. \n\n[ACTION_START]\n[ { "type": "FLAG_INVESTIGATION", "location": "A-04-02", "reason": "Ghost Inventory Anomaly" } ]\n[ACTION_END]`;
    }

    // Drone Queries
    if (msg.includes('drone') || msg.includes('fleet')) {
        return `[OFFLINE MODE] Fleet status is operational. 2 units are active in Sector B. Battery levels are nominal. I can launch a new mission if requested.`;
    }

    // Default
    return `[OFFLINE MODE] Neural Link is currently running on local cache (External AI Unreachable). \n\nI can still access local telemetry: \n- Mismatches: ${state.stats.open_mismatches}\n- Confidence: ${Math.round(state.stats.system_confidence * 100)}%\n\nHow can I assist with local operations?`;
}

router.post('/chat', async (req: any, res: any) => {
    try {
        const { warehouse_id, message } = req.body;
        const safeWarehouseId = warehouse_id || 'GORI';

        // 1. PERCEIVE: Call the Memory Agent
        const state = await gatherWarehouseState(safeWarehouseId);

        // 2. TRY GEMINI IF AVAILABLE
        if (genAI) {
            try {
                const systemInstruction = `
                    You are NYX, the Inventory Intelligence System.
                    LIVE DATA FOR ${safeWarehouseId}:
                    - Open Issues: ${state.stats.open_mismatches} (Critical: ${state.stats.critical_alerts})
                    - System Confidence: ${Math.round(state.stats.system_confidence * 100)}%
                    
                    YOUR DIRECTIVES:
                    1. Analyze the user's request based on this live data.
                    2. Be concise, operational, and professional.
                    3. If needed, propose actions using the JSON schema.
                    
                    ACTION SCHEMAS:
                    - { "type": "CREATE_TRANSFER", "source": string, "target": string, "sku": string, "quantity": number }
                    - { "type": "ADJUST_STOCK", "location": string, "sku": string, "delta": number, "reason": string }
                    - { "type": "FLAG_INVESTIGATION", "location": string, "reason": string }

                    FORMAT:
                    [ACTION_START]
                    [ { ... } ]
                    [ACTION_END]
                `;

                const model = genAI.getGenerativeModel({
                    model: "gemini-1.5-flash-001",
                    systemInstruction: systemInstruction
                });

                const result = await model.generateContent(message);
                const fullResponse = result.response.text();

                // Parse Logic (Same as before)
                let answer = fullResponse;
                let draftActions: any[] = [];
                const actionMatch = fullResponse.match(/\[ACTION_START\]\s*([\s\S]*?)\s*\[ACTION_END\]/);

                if (actionMatch) {
                    try {
                        const rawActions = JSON.parse(actionMatch[1]);
                        answer = fullResponse.replace(actionMatch[0], "").trim();
                        draftActions = rawActions.map((ra: any, idx: number) => {
                            const id = `act_${Date.now()}_${idx}`;
                            if (ra.type === 'CREATE_TRANSFER') return { id, kind: 'WRITE', title: 'Draft Transfer', description: `Move ${ra.quantity} ${ra.sku}`, payload: { execute_endpoint: '/api/transfers', execute_body: ra } };
                            if (ra.type === 'ADJUST_STOCK') return { id, kind: 'WRITE', title: 'Stock Adjustment', description: `Adjust ${ra.sku}`, payload: { execute_endpoint: '/api/inventory/adjust', execute_body: ra } };
                            if (ra.type === 'FLAG_INVESTIGATION') return { id, kind: 'WRITE', title: 'Flag Investigation', description: `Investigate ${ra.location}`, payload: { execute_endpoint: '/api/tasks', execute_body: ra } };
                            return null;
                        }).filter(Boolean);
                    } catch (e) { }
                }

                return res.json({
                    ok: true,
                    result: {
                        answer_markdown: answer,
                        draft_actions: draftActions
                    }
                });

            } catch (geminiError) {
                console.error("Gemini API Failed", geminiError);
                // Fall through to mock
            }
        }

        // 3. FALLBACK MOCK RESPONSE
        const mockAns = generateMockResponse(message, state);

        // Check if mock generated actions (hardcoded in the string above for mismatches)
        let mockActions: any[] = [];
        if (mockAns.includes('[ACTION_START]')) {
            const actionMatch = mockAns.match(/\[ACTION_START\]\s*([\s\S]*?)\s*\[ACTION_END\]/);
            if (actionMatch) {
                try {
                    const rawActions = JSON.parse(actionMatch[1]);
                    mockActions = rawActions.map((ra: any, idx: number) => ({
                        id: `mock_${Date.now()}_${idx}`,
                        kind: 'WRITE',
                        title: 'Investigation',
                        description: 'Ghost Inventory Check',
                        payload: { execute_endpoint: '/api/tasks', execute_body: ra }
                    }));
                } catch (e) { }
            }
        }

        res.json({
            ok: true,
            result: {
                answer_markdown: mockAns.replace(/\[ACTION_START\][\s\S]*\[ACTION_END\]/, '').trim(),
                draft_actions: mockActions
            },
            warning: "Running in Offline Mode"
        });

    } catch (error: any) {
        console.error('Assistant Error:', error);
        res.status(200).json({ // Return 200 even on error to prevent UI crash
            ok: false,
            result: {
                answer_markdown: "⚠️ Neural Link Unstable. Please check connection.",
                draft_actions: []
            },
            error: error.message
        });
    }
});

export default router;
