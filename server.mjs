import express, { json } from "express";
import cors from "cors";
import dotenv from "dotenv";
import pkg from "pg";

const { Pool } = pkg;
dotenv.config({ override: true });
const pool = new Pool({ connectionString: process.env.DATABASE_URL });

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static('public'));

const port = 3000;
const OPENROUTER_BASE = process.env.OPENROUTER_BASE || "https://openrouter.ai/api/v1";

async function chat(model, systemText, userText, temperature = 0.2, jsonMode = false, maxTokens = undefined){
    const messages = [];
    if (systemText && systemText.trim() !== "") messages.push({role:"system",content:systemText});
    messages.push({role:"user", content:userText});
    const body = { model, messages, temperature, stream: false };
    if (jsonMode) body.response_format = { type: "json_object" };
    if (maxTokens) body.max_tokens = maxTokens;

    const response = await fetch(`${OPENROUTER_BASE}/chat/completions`, {
        method: "POST",
        headers: {
            "Authorization": `Bearer ${process.env.OPENROUTER_API_KEY}`,
            "Content-Type": "application/json",
            "HTTP-Referer": "http://localhost",
            "X-Title": "NewsDebateWeb"
        },
        body: JSON.stringify(body)
    });
    if (!response.ok){
        const errorText = await response.text();
        throw new Error(`OpenRouter error ${response.status}: ${errorText}`);
    }
    const data = await response.json();
    return data.choices[0].message.content;
}

async function chatWithMessages(model, messages, temperature = 0.2, jsonMode = false, maxTokens = undefined){
    const body = { model, messages, temperature, stream: false };
    if (jsonMode) body.response_format = { type: "json_object" };
    if (maxTokens) body.max_tokens = maxTokens;

    const response = await fetch(`${OPENROUTER_BASE}/chat/completions`, {
        method: "POST",
        headers: {
            "Authorization": `Bearer ${process.env.OPENROUTER_API_KEY}`,
            "Content-Type": "application/json",
            "HTTP-Referer": "http://localhost",
            "X-Title": "NewsDebateWeb"
        },
        body: JSON.stringify(body)
    });
    if (!response.ok){
        const errorText = await response.text();
        throw new Error(`OpenRouter error ${response.status}: ${errorText}`);
    }
    const data = await response.json();
    return data.choices[0].message.content;
}

async function fetchTableOccupancy() {
    const theQuery = `
      SELECT
        tableNumber AS "TABLENUMBER",
        occupancy AS "OCCUPANCY",
        seats AS "SEATS"
      FROM restaurantTable
      ORDER BY tableNumber;
    `;
    const results = await pool.query(theQuery);
    return results.rows;
}

app.get("/api/getTableOccupancy", async(req,res) => {
    try{
        const rows = await fetchTableOccupancy();
        res.json(rows);
    } catch(err){
        console.error(err);
        res.status(500).json({ error: err.message });
    }
});

app.post("/api/chat", async(req,res) => {
    try{
        const incoming = req.body?.messages;
        if (!Array.isArray(incoming)) return res.status(400).json({ error: "messages[] required" });

        const occupancyRows = await fetchTableOccupancy();
        const occSummary = occupancyRows.map(r => `Table ${r.TABLENUMBER} (Seats: ${r.SEATS}): ${r.OCCUPANCY}`).join(', ');
        const systemText = `You are a friendly booking assistant. Use the provided occupancy to answer booking questions. BE CONCISE.

        RULES (must follow exactly):
        - Use the 'Seats' information. Only suggest or book tables where the number of seats is greater than or equal to the number of people requested.
        - When suggesting tables, state their capacity. Example: "The free tables are Table 1 (X seats) and Table 3 (X seats)."

        - If user wants to book and ALL required fields are present (tableNumber, HH:MM, people) you MUST respond ONLY with:
        USER BOOK - [<tableNumber>, <HH:MM>, <people>]
        Example: USER BOOK - [3, 14:50, 8]
        (No extra text, no punctuation, single line.)

        - If ANY required field is missing, DO NOT output the USER BOOK line. Instead ask a concise follow-up for only the missing fields. Examples:
        "How many people and what time (HH:MM)?"
        "Which of the free tables would you like: Table 1, Table 3?"

        - Do NOT SAY YOU HAVE BOOKED A TABLE. Only emit the exact USER BOOK line when valid.
`;



        const occupancySystem = { role: "system", content: `Current occupancy: ${occSummary}` };

        let messages = [...incoming];

        const hasSystem = messages.some(m => m.role === 'system');
        if (!hasSystem) messages.unshift({role: 'system', content: systemText});
        messages.splice(1, 0, occupancySystem);

        const MAX_TURNS_BEFORE_SUMMARY = 8;
        if (messages.length > MAX_TURNS_BEFORE_SUMMARY + 2){
            const KEEP_RECENT = 6;
            const summarizable = messages.slice(2, Math.max(2, messages.length - KEEP_RECENT));
            const convoText = summarizable.map(m => {
                const who = m.role === 'user' ? 'User' : (m.role === 'assistant' ? 'Assistant' : m.role);
                return `${who}: ${m.content}`;
            }).join('\n');

            const summaryInstruction = "Summarize the conversation below in 2-4 short bullet points (<= 60 words) focusing on facts and user intent. Produce a short plain text summary only.";
            const summary = await chat("z-ai/glm-4.5", summaryInstruction, convoText, 0.2, false, 300);

            const recent = messages.slice(Math.max(2, messages.length - KEEP_RECENT));
            messages = [
                { role: "system", content: systemText },
                occupancySystem,
                { role: "system", content: `Conversation summary: ${summary}` },
                ...recent
            ];
        }

        const model = "z-ai/glm-4.5";
        const assistantReply = await chatWithMessages(model, messages, 0.2);

        res.json({ reply: assistantReply });
    }
    catch(err){
        console.error(err);
        res.status(500).json({ error: err.message });
    }
});

app.listen(port, () => {
    console.log(`Server running on port ${port}.`);
});

app.post('/api/forceUpdate', async (req, res) => {
    try{
        const {table, occupancy} = req.body;
        if(table === undefined || occupancy === undefined){
            return res.status(400).json({ error: 'Missing table number or occupancy.' });
        }
        await pool.query(`UPDATE restaurantTable set occupancy = $1 WHERE tableNumber = $2`, [occupancy, table]);
        res.status(200).json({ message: `Table ${table} occupancy updated to ${occupancy}.` });

    }
    catch(err){
        console.warn(err.message);
        res.status(500).json({ error: 'An internal server error occurred.' });
    }
})

// Corrected Code
app.post('/api/forceUpdateSeats', async (req, res) => {
    try {
        const { table, seats } = req.body;
        if (table === undefined || seats === undefined) {
            return res.status(400).json({ error: 'Missing table number or seat count.' });
        }
        await pool.query(`UPDATE restaurantTable SET seats = $1 WHERE tableNumber = $2`, [seats, table]);
        res.status(200).json({ message: `Table ${table} seats updated to ${seats}.` });

    } catch (err) {
        console.error('Error updating seats:', err.message); // Use console.error for errors
        res.status(500).json({ error: 'An internal server error occurred.' });
    }
});

app.post('/api/bookFromModel', async (req, res) => {
    try {
        const modelResponse = (req.body && req.body.modelResponse) ? String(req.body.modelResponse).trim() : null;
        if (!modelResponse) return res.status(400).json({ error: 'missing modelResponse' });

        const exactRegex = /^USER BOOK - \[(\d+),\s*([01]\d|2[0-3]):[0-5]\d,\s*(\d+)\]$/;
        const m = modelResponse.match(exactRegex);
        if (!m) {
        return res.status(400).json({
            error: 'modelResponse must exactly match: USER BOOK - [X, XX:XX, X]'
        });
        }

        const interim = "Wait a moment. We're getting to it.";
        const tableNumber = parseInt(m[1], 10);
        const timeBooked = m[2];
        const people = parseInt(m[3], 10);
        const sel = await pool.query('SELECT occupancy FROM restaurantTable WHERE tableNumber = $1', [tableNumber]);
        if (sel.rowCount === 0) {
        return res.status(404).json({ interim, final: 'Sorry, table not found' });
        }

        const current = String(sel.rows[0].occupancy || '').trim().toLowerCase();
        if (current !== 'free') {
        return res.json({ interim, final: 'Sorry, table is already occupied' });
        }

        const occupancyText = 'occupied';
        const upd = await pool.query(
        'UPDATE restaurantTable SET occupancy = $1 WHERE tableNumber = $2 RETURNING *;',
        [occupancyText, tableNumber]
        );

        if (upd.rowCount === 0) {
        return res.json({ interim, final: 'Sorry, table is already occupied' });
        }

        return res.json({
        interim,
        final: `Done! Table ${tableNumber} has been successfully booked for ${people} at ${timeBooked}.`,
        updated: upd.rows[0]
        });

    } catch (err) {
      console.error(err);
      return res.status(500).json({ error: err.message || 'server error' });
    }
  });
  