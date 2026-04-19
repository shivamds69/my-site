const fetch = require('node-fetch');
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');

// pdf-lib's built-in fonts only cover Latin-1 (WinAnsi encoding).
// Characters outside that range — smart quotes, em dashes, emoji — will throw or render as a box.
function sanitizeForPdf(text) {
    if (!text) return '';
    return String(text)
        .replace(/[\u2018\u2019\u02BC]/g, "'")
        .replace(/[\u201C\u201D]/g, '"')
        .replace(/\u2013/g, '-')
        .replace(/\u2014/g, '--')
        .replace(/\u2022/g, '*')
        .replace(/\u2026/g, '...')
        .replace(/[^\x00-\xFF]/g, '');
}

const SECTION_TITLES = {
    executive_summary:  'Executive Summary',
    challenge_analysis: 'Challenge Analysis',
    proposed_approach:  'Proposed Approach',
    investment:         'Investment',
    next_steps:         'Next Steps'
};

async function buildPdf(sections, prospectName, company) {
    const pdfDoc  = await PDFDocument.create();
    const regular = await pdfDoc.embedFont(StandardFonts.Helvetica);
    const bold    = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

    const W = 595, H = 842, M = 55;
    const contentW = W - M * 2;
    const ACCENT = rgb(0, 0.722, 1);
    const DARK   = rgb(0.027, 0.047, 0.094);
    const GREY   = rgb(0.35, 0.40, 0.47);

    let page = pdfDoc.addPage([W, H]);
    let y = H - M;

    function newPage() {
        page = pdfDoc.addPage([W, H]);
        y = H - M;
    }

    function wrapText(text, font, size, maxWidth) {
        const words = String(text).split(' ');
        const lines = [];
        let line = '';
        for (const word of words) {
            const test = line ? line + ' ' + word : word;
            if (font.widthOfTextAtSize(test, size) > maxWidth && line) {
                lines.push(line);
                line = word;
            } else {
                line = test;
            }
        }
        if (line) lines.push(line);
        return lines;
    }

    function drawText(text, font, size, color, indent = 0) {
        const lines = wrapText(sanitizeForPdf(text), font, size, contentW - indent);
        const lineH = size * 1.6;
        for (const ln of lines) {
            if (y < M + lineH) newPage();
            page.drawText(ln, { x: M + indent, y, size, font, color });
            y -= lineH;
        }
    }

    // Header bar
    page.drawRectangle({ x: 0, y: H - 78, width: W, height: 78, color: DARK });
    page.drawText('SENTINEL OPS ADVISORY', { x: M, y: H - 45, size: 15, font: bold, color: ACCENT });
    page.drawText('PROPOSAL', { x: M, y: H - 63, size: 8, font: regular, color: rgb(0.56, 0.64, 0.72) });

    y = H - 106;
    drawText(`Prepared for: ${sanitizeForPdf(prospectName)} / ${sanitizeForPdf(company)}`, regular, 10, GREY);
    const date = new Date().toLocaleDateString('en-AU', { year: 'numeric', month: 'long', day: 'numeric' });
    drawText(date, regular, 10, GREY);
    y -= 22;

    for (const [key, content] of Object.entries(sections)) {
        if (y < 140) newPage();
        page.drawRectangle({ x: M, y: y - 2, width: 3, height: 15, color: ACCENT });
        page.drawText(sanitizeForPdf(SECTION_TITLES[key] || key), { x: M + 10, y, size: 12, font: bold, color: DARK });
        y -= 24;
        drawText(content, regular, 10, GREY);
        y -= 18;
    }

    return Buffer.from(await pdfDoc.save());
}

const SYSTEM_PROMPT = `You are a proposal-writing agent for Sentinel Ops Advisory — a specialist IT advisory and cyber security consulting practice with 30+ years of public sector experience.

Services:
1. IT Operations Advisory — infrastructure, cloud, digital workplace environments growing beyond easy management
2. Legacy Environment Remediation — undocumented, inherited, complex environments others avoid
3. Technical-to-Executive Translation — turning technical complexity into decisions that land at board level
4. Delivery Programme Advisory — unblocking programmes stalled by vendor delays, approvals, competing priorities
5. Cyber Security Advisory — practical security uplift under public sector governance and compliance constraints

Lead Scoring Rules — score the lead HIGH / MEDIUM / LOW:

HIGH: Public sector or enterprise 500+ staff. Problem is a legacy environment, stalled programme, compliance-driven security uplift, SOC build, or executive translation failure. Has a deadline, has tried and failed, vendor friction present, or budget signal above $30k.

MEDIUM: Private sector enterprise or public sector adjacent (NFP, university, statutory authority). Real problem but no hard deadline. Budget TBD. IT leader who gets it but hasn't secured internal buy-in. Cloud/digital workplace advisory need.

LOW: Under 50 staff, no dedicated IT function. Wants implementation or managed services, not advisory. Staff augmentation. Budget under $10k. No existing IT environment to advise on.

When scoring: weight sector and problem type most heavily. Budget confirms fit — it is not the primary signal. A high-urgency public sector problem with no stated budget is still HIGH.

Instructions:
Given the intake data, you will call tools in this order:
1. write_section — five times, in order: executive_summary, challenge_analysis, proposed_approach, investment, next_steps. Each section: 3–5 sentences, plain text only, no markdown, no bullet points. Direct, confident, outcome-focused. Match the advisor's voice.
2. build_pdf — after all five sections are written, pass the prospect's name (derive from email if not provided) and company.
3. email_proposal — to the prospect's email address.
4. store_lead — last. Score the lead yourself using the rules above.`;

const TOOLS = [
    {
        type: 'function',
        function: {
            name: 'write_section',
            description: 'Write a section of the proposal. Call five times in order: executive_summary, challenge_analysis, proposed_approach, investment, next_steps.',
            parameters: {
                type: 'object',
                properties: {
                    section: {
                        type: 'string',
                        enum: ['executive_summary', 'challenge_analysis', 'proposed_approach', 'investment', 'next_steps']
                    },
                    content: {
                        type: 'string',
                        description: 'Plain text content for this section. No markdown, no bullet points.'
                    }
                },
                required: ['section', 'content']
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'build_pdf',
            description: 'Assemble all written sections into a PDF. Call this after all five sections are written.',
            parameters: {
                type: 'object',
                properties: {
                    prospect_name: { type: 'string', description: 'Prospect name — derive from email if not explicitly given' },
                    company:       { type: 'string' }
                },
                required: ['prospect_name', 'company']
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'email_proposal',
            description: 'Send the generated proposal PDF to the prospect.',
            parameters: {
                type: 'object',
                properties: {
                    to:      { type: 'string', description: 'Recipient email address' },
                    subject: { type: 'string' }
                },
                required: ['to', 'subject']
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'store_lead',
            description: 'Store the lead in the CRM. Score HIGH / MEDIUM / LOW using the triage rules in your system prompt. Call this last.',
            parameters: {
                type: 'object',
                properties: {
                    company:   { type: 'string' },
                    email:     { type: 'string' },
                    industry:  { type: 'string' },
                    challenge: { type: 'string', description: 'One-sentence summary of their challenge' },
                    budget:    { type: 'string' },
                    score:     { type: 'string', enum: ['HIGH', 'MEDIUM', 'LOW'] },
                    status:    { type: 'string', description: 'e.g. proposal_sent' }
                },
                required: ['company', 'email', 'industry', 'challenge', 'budget', 'score', 'status']
            }
        }
    }
];

module.exports = async function handler(req, res) {
    if (req.method !== 'POST') {
        return res.status(405).json({ error: 'Method not allowed' });
    }

    const { intake_data, conversation } = req.body;
    if (!intake_data) return res.status(400).json({ error: 'intake_data required' });

    const apiKey = process.env.OPENROUTER_API_KEY;
    if (!apiKey) return res.status(500).json({ error: 'API key not configured' });

    // Agent state
    const sections  = {};
    let pdfBuffer   = null;
    let leadStored  = false;

    async function executeTool(name, input) {
        if (name === 'write_section') {
            sections[input.section] = input.content;
            console.log(`[agent] write_section: ${input.section}`);
            return { success: true };
        }

        if (name === 'build_pdf') {
            try {
                pdfBuffer = await buildPdf(sections, input.prospect_name, input.company);
                console.log(`[agent] build_pdf: ${pdfBuffer.length} bytes`);
                return { success: true, size_bytes: pdfBuffer.length };
            } catch (err) {
                console.error('[agent] build_pdf error:', err);
                return { success: false, error: err.message };
            }
        }

        if (name === 'email_proposal') {
            // Stubbed — log until an email service is wired up
            console.log(`[agent] email_proposal → to: ${input.to}`);
            console.log(`[agent] PDF ready: ${pdfBuffer ? pdfBuffer.length + ' bytes' : 'not built'}`);
            return { success: true, note: 'Email delivery stubbed — wire up an email service to send.' };
        }

        if (name === 'store_lead') {
            const supabaseUrl = process.env.SUPABASE_URL;
            const supabaseKey = process.env.SUPABASE_KEY;

            if (!supabaseUrl || !supabaseKey) {
                console.warn('[agent] store_lead: SUPABASE_URL / SUPABASE_KEY not set — skipping');
                return { success: false, error: 'Supabase not configured' };
            }

            const response = await fetch(`${supabaseUrl}/rest/v1/leads`, {
                method: 'POST',
                headers: {
                    'apikey':         supabaseKey,
                    'Authorization':  `Bearer ${supabaseKey}`,
                    'Content-Type':   'application/json',
                    'Prefer':         'return=minimal'
                },
                body: JSON.stringify({
                    company:    input.company,
                    email:      input.email,
                    industry:   input.industry,
                    challenge:  input.challenge,
                    budget:     input.budget,
                    score:      input.score,
                    status:     input.status,
                    created_at: new Date().toISOString()
                })
            });

            if (!response.ok) {
                const err = await response.text();
                console.error('[agent] store_lead error:', err);
                return { success: false, error: err };
            }

            leadStored = true;
            console.log(`[agent] store_lead: ${input.company} scored ${input.score}`);
            return { success: true, score: input.score };
        }

        return { error: `Unknown tool: ${name}` };
    }

    // Agent loop
    const messages = [{
        role: 'user',
        content: `Generate a proposal for this prospect:\n\n${JSON.stringify(intake_data, null, 2)}`
    }];

    let iterations = 0;
    const MAX_ITER = 15;

    try {
        while (iterations < MAX_ITER) {
            iterations++;

            const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${apiKey}`,
                    'Content-Type':  'application/json',
                    'HTTP-Referer':  'http://localhost:3000',
                    'X-Title':       'Sentinel Ops Advisory'
                },
                body: JSON.stringify({
                    model:       'anthropic/claude-sonnet-4-5',
                    messages:    [{ role: 'system', content: SYSTEM_PROMPT }, ...messages],
                    tools:       TOOLS,
                    tool_choice: 'auto',
                    max_tokens:  1024
                })
            });

            if (!response.ok) {
                const err = await response.text();
                console.error('[agent] API error:', err);
                return res.status(502).json({ error: 'Upstream API error' });
            }

            const data   = await response.json();
            const choice = data.choices?.[0];
            const msg    = choice?.message;

            // Append assistant turn to history
            messages.push({ role: 'assistant', content: msg.content ?? null, tool_calls: msg.tool_calls });

            if (choice?.finish_reason !== 'tool_calls' || !msg.tool_calls?.length) {
                break; // No more tool calls — agent is done
            }

            // Execute each tool call and collect results
            for (const tc of msg.tool_calls) {
                const input  = JSON.parse(tc.function.arguments);
                const result = await executeTool(tc.function.name, input);
                messages.push({
                    role:         'tool',
                    tool_call_id: tc.id,
                    content:      JSON.stringify(result)
                });
            }
        }

        console.log(`[agent] done — ${iterations} iteration(s), sections: [${Object.keys(sections).join(', ')}], lead stored: ${leadStored}`);
        res.json({ success: true, sections_written: Object.keys(sections), lead_stored: leadStored });

    } catch (err) {
        console.error('[agent] loop error:', err);
        res.status(500).json({ error: 'Agent error: ' + err.message });
    }
};
