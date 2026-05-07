import type { FieldKey } from '@/src/lib/strategyInterviewer';
import type { StrategyFormContext } from '@/src/types/strategyAnalysis';

export type ConversationIntent = 'answer' | 'clarify' | 'small_talk' | 'edit' | 'off_topic';
export type ConversationTone = 'direct' | 'supportive' | 'friendly';

export interface ConversationTurnAIResult {
  intent: ConversationIntent;
  tone: ConversationTone;
  reply: string;
  extracted: Partial<Record<FieldKey, string | number | boolean>>;
  confidence: Partial<Record<FieldKey, number>>;
}

interface AnalyzeTurnInput {
  userText: string;
  expectedField: FieldKey | null;
  context: StrategyFormContext;
  resolved: Record<FieldKey, boolean>;
  recentMessages: Array<{ role: 'assistant' | 'user'; text: string }>;
}

function stripCodeFence(raw: string): string {
  const t = raw.trim();
  const fenced = t.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced ? fenced[1].trim() : t;
}

function toRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function parseJsonSafe(text: string): Record<string, unknown> | null {
  const cleaned = stripCodeFence(text);
  try {
    const parsed: unknown = JSON.parse(cleaned);
    return toRecord(parsed);
  } catch {
    return null;
  }
}

function isIntent(v: unknown): v is ConversationIntent {
  return v === 'answer' || v === 'clarify' || v === 'small_talk' || v === 'edit' || v === 'off_topic';
}

function isTone(v: unknown): v is ConversationTone {
  return v === 'direct' || v === 'supportive' || v === 'friendly';
}

export async function analyzeConversationTurn(input: AnalyzeTurnInput): Promise<ConversationTurnAIResult | null> {
  console.info('[Mapegy chat] OPENAI FETCH TRIGGERED -> /api/strategy-conversation');
  const res = await fetch('/api/strategy-conversation', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });

  if (!res.ok) {
    const details = await res.text().catch(() => '');
    console.error('[Mapegy chat] Backend conversation API failed', res.status, details);
    return null;
  }
  const raw: unknown = await res.json();
  const parsed = toRecord(raw) ?? parseJsonSafe(typeof raw === 'string' ? raw : '');
  if (!parsed) return null;

  const intent = isIntent(parsed.intent) ? parsed.intent : 'answer';
  const tone = isTone(parsed.tone) ? parsed.tone : 'supportive';
  const reply = typeof parsed.reply === 'string' && parsed.reply.trim() ? parsed.reply.trim() : '';

  const extractedRaw = toRecord(parsed.extracted) ?? {};
  const confidenceRaw = toRecord(parsed.confidence) ?? {};
  const extracted: Partial<Record<FieldKey, string | number | boolean>> = {};
  const confidence: Partial<Record<FieldKey, number>> = {};

  const validKeys: FieldKey[] = [
    'role',
    'industry',
    'time_horizon',
    'strategic_priority',
    'risk_appetite',
    'offer',
    'target_customer',
    'customer_problem_solved',
    'usp',
    'internal_capabilities_score',
    'dedicated_team_exists',
    'budget_available',
  ];

  for (const key of validKeys) {
    const val = extractedRaw[key];
    if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
      extracted[key] = val;
    }
    const conf = confidenceRaw[key];
    if (typeof conf === 'number' && Number.isFinite(conf)) {
      confidence[key] = Math.max(0, Math.min(1, conf));
    }
  }

  return { intent, tone, reply, extracted, confidence };
}

