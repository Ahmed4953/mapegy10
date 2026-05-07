type FieldKey =
  | 'role'
  | 'industry'
  | 'time_horizon'
  | 'strategic_priority'
  | 'risk_appetite'
  | 'offer'
  | 'target_customer'
  | 'customer_problem_solved'
  | 'usp'
  | 'internal_capabilities_score'
  | 'dedicated_team_exists'
  | 'budget_available';

interface AnalyzeTurnInput {
  userText: string;
  expectedField: FieldKey | null;
  context: unknown;
  resolved: Record<FieldKey, boolean>;
  recentMessages: Array<{ role: 'assistant' | 'user'; text: string }>;
}

function toRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function buildPrompt(input: AnalyzeTurnInput): string {
  return [
    'Task: classify this user turn and extract structured strategy fields.',
    'Output must be STRICT JSON only.',
    '',
    'Intents: answer | clarify | small_talk | edit | off_topic',
    'Tone: direct | supportive | friendly',
    '',
    'Hard rules:',
    '- If user input is low-information (examples: "x", "ok", "...", "test"), DO NOT extract values.',
    '- If expected field is unresolved and user asks "why" or asks for explanation, use intent "clarify".',
    '- If the user message is only a clarification or confusion cue (examples: "what?", "like what", "huh?", "what do you mean") with no real answer, use intent "clarify", leave extracted empty {}, leave confidence empty {}, and reply with a brief explanation plus the same question again.',
    '- For small talk ("hi", "thanks", "how are you"), use "small_talk".',
    '- If user says they are unsure where to start (examples: "where do i begin", "i do not know what to write"), reply with guided onboarding: briefly explain what information you need, offer 2-3 concrete example answers, then ask the next questionnaire question.',
    '- For corrections ("change", "edit", "no, update"), use "edit".',
    '- Keep reply natural and human, 1-2 short sentences.',
    '- Confidence per extracted field must be between 0 and 1.',
    '- Only use allowed field keys.',
    '- Offer field: if the user only names the type (product / service / platform), including phrases like "i said i offer product", extract only the canonical label: Product, Service, or Platform — never store the whole sentence.',
    '- Industry: never extract from meta requests such as "give me examples", "show me examples", or short confused questions.',
    '- Target customer: never extract navigation phrases ("ok next", "let\'s go", "move on") as a customer segment.',
    '- If the user asks what a label means (examples: "what\'s esg", "what is oem", "what does high mean") use intent "clarify", empty extracted {}, and do not record strategic_priority just because the message contains "esg" or risk just because it contains "high".',
    '',
    'Allowed field keys:',
    'role, industry, time_horizon, strategic_priority, risk_appetite, offer, target_customer, customer_problem_solved, usp, internal_capabilities_score, dedicated_team_exists, budget_available',
    '',
    `Expected field: ${input.expectedField ?? 'none'}`,
    `Resolved fields: ${JSON.stringify(input.resolved)}`,
    `Context: ${JSON.stringify(input.context)}`,
    `Recent messages: ${JSON.stringify((input.recentMessages ?? []).slice(-6))}`,
    `User message: ${JSON.stringify(input.userText ?? '')}`,
    '',
    'Return exactly:',
    '{',
    '  "intent": "answer|clarify|small_talk|edit|off_topic",',
    '  "tone": "direct|supportive|friendly",',
    '  "reply": "string",',
    '  "extracted": { "field_key": "value" },',
    '  "confidence": { "field_key": 0.0 }',
    '}',
  ].join('\n');
}

export default async function handler(req: any, res: any) {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  const apiKey = (process.env.OPENAI_API_KEY ?? '').trim();
  if (!apiKey) {
    res.status(500).json({ error: 'OPENAI_API_KEY is missing on server' });
    return;
  }

  const input = (req.body ?? {}) as AnalyzeTurnInput;
  if (!input || typeof input.userText !== 'string') {
    res.status(400).json({ error: 'Invalid input payload' });
    return;
  }

  console.info('[Mapegy API] OPENAI FETCH TRIGGERED');
  const prompt = buildPrompt(input);
  const upstream = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: 'gpt-4o-mini',
      temperature: 0.2,
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'system',
          content:
            'You are a strict JSON conversation router for a strategy interview assistant. Never output markdown. Never invent values when uncertain.',
        },
        { role: 'user', content: prompt },
      ],
    }),
  });

  if (!upstream.ok) {
    const t = await upstream.text();
    res.status(upstream.status).json({ error: 'OpenAI request failed', details: t.slice(0, 500) });
    return;
  }

  const raw = (await upstream.json()) as unknown;
  const record = toRecord(raw);
  const choices = Array.isArray(record?.choices) ? record.choices : [];
  const first = toRecord(choices[0]);
  const message = toRecord(first?.message);
  const content = typeof message?.content === 'string' ? message.content.trim() : '';
  if (!content) {
    res.status(502).json({ error: 'OpenAI response missing content' });
    return;
  }

  try {
    const parsed = JSON.parse(content) as Record<string, unknown>;
    res.status(200).json(parsed);
  } catch {
    res.status(502).json({ error: 'OpenAI response is not valid JSON', details: content.slice(0, 500) });
  }
}

export const strategyConversationHandler = handler;
