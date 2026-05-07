/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertCircle,
  ArrowRight,
  Bot,
  Cpu,
  Layers,
  RefreshCcw,
  Send,
  Sparkles,
  User,
} from 'lucide-react';
import { StrategyResultsDashboard } from '@/src/components/StrategyResultsDashboard';
import { analyzeConversationTurn } from '@/src/lib/strategyConversationAI';
import { postStrategyAnalysis } from '@/src/lib/strategyWebhook';
import {
  allResolved,
  chooseNextRelevantField,
  EMPTY_RESOLVED,
  FIELD_BY_KEY,
  FIELD_ORDER,
  INITIAL_CONTEXT,
  explainWhyAsking,
  generateConversationalPrompt,
  isAffirmation,
  isClarificationOrMetaQuestion,
  isNegationOrEdit,
  setField,
  isTermDefinitionQuestion,
  tryParseField,
  validateExtractedField,
  type FieldKey,
} from '@/src/lib/strategyInterviewer';
import type { StrategyAnalysisResponse, StrategyFormContext } from '@/src/types/strategyAnalysis';

type ChatRole = 'assistant' | 'user';

interface ChatMessage {
  id: string;
  role: ChatRole;
  text: string;
}

function makeId(): string {
  return `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
}

function assistantMessage(text: string): ChatMessage {
  return { id: makeId(), role: 'assistant', text };
}

function userMessage(text: string): ChatMessage {
  return { id: makeId(), role: 'user', text };
}

function initialInterviewerMessage(): ChatMessage {
  return assistantMessage(
    'Hello, I am here to assist you. What role best describes you? (OEM, Supplier, Operator, Investor, Other)'
  );
}

type InterviewPhase = 'collecting' | 'confirm' | 'evaluation';

export default function App() {
  const [phase, setPhase] = useState<InterviewPhase>('collecting');
  const [chatHistory, setChatHistory] = useState<ChatMessage[]>([initialInterviewerMessage()]);
  const [context, setContext] = useState<StrategyFormContext>(INITIAL_CONTEXT);
  const [resolved, setResolved] = useState<Record<FieldKey, boolean>>(EMPTY_RESOLVED);
  const [expectedField, setExpectedField] = useState<FieldKey | null>(null);
  const [userInput, setUserInput] = useState('');
  const [techToEvaluate, setTechToEvaluate] = useState('');
  const [evaluationResponse, setEvaluationResponse] = useState<StrategyAnalysisResponse | null>(null);
  const [evaluationError, setEvaluationError] = useState<string | null>(null);
  const [isEvaluating, setIsEvaluating] = useState(false);
  const [isThinking, setIsThinking] = useState(false);
  const evaluationAbortRef = useRef<AbortController | null>(null);
  const chatScrollRef = useRef<HTMLDivElement>(null);

  const isChatVisible = phase === 'collecting' || phase === 'confirm';

  useEffect(() => {
    if (!isChatVisible) return;
    const el = chatScrollRef.current;
    if (!el) return;
    const run = () => {
      el.scrollTop = el.scrollHeight;
    };
    requestAnimationFrame(run);
    const t = window.setTimeout(run, 80);
    return () => window.clearTimeout(t);
  }, [chatHistory, isThinking, isChatVisible]);

  const expectedFieldFollowUpPrompt = (field: FieldKey): string => {
    if (field === 'internal_capabilities_score') {
      return 'What is your internal capabilities score? (1-5)';
    }
    return FIELD_BY_KEY[field].prompt;
  };

  useEffect(() => {
    setEvaluationError(null);
  }, [techToEvaluate]);

  useEffect(() => {
    return () => {
      evaluationAbortRef.current?.abort();
    };
  }, []);

  const runEvaluation = async () => {
    const tech = techToEvaluate.trim();
    if (!tech) return;

    evaluationAbortRef.current?.abort();
    const controller = new AbortController();
    evaluationAbortRef.current = controller;

    setIsEvaluating(true);
    setEvaluationError(null);

    const webhookUrl = import.meta.env.VITE_N8N_WEBHOOK_URL ?? '';

    try {
      const data = await postStrategyAnalysis(webhookUrl, context, tech, { signal: controller.signal });
      if (evaluationAbortRef.current === controller) {
        setEvaluationResponse(data);
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      const message = err instanceof Error ? err.message : 'Something went wrong while analyzing strategy.';
      setEvaluationError(message);
      setEvaluationResponse(null);
    } finally {
      if (evaluationAbortRef.current === controller) setIsEvaluating(false);
    }
  };

  const reset = () => {
    setContext(INITIAL_CONTEXT);
    setResolved(EMPTY_RESOLVED);
    setExpectedField(null);
    setPhase('collecting');
    setChatHistory([initialInterviewerMessage()]);
    setTechToEvaluate('');
    setEvaluationResponse(null);
    setEvaluationError(null);
    setUserInput('');
  };

  const handleSend = async () => {
    const text = userInput.trim();
    if (!text || !isChatVisible || isThinking) return;
    console.info('[Mapegy chat] UI submit triggered', {
      phase,
      expectedField,
      textPreview: text.slice(0, 80),
    });

    setUserInput('');
    const nextHistory: ChatMessage[] = [...chatHistory, userMessage(text)];

    if (phase === 'confirm') {
      if (isAffirmation(text)) {
        setPhase('evaluation');
        setChatHistory([
          ...nextHistory,
          assistantMessage('Perfect. Here is the structured context we will use. You can move on to technology evaluation whenever you are ready.'),
        ]);
        return;
      }
      if (isNegationOrEdit(text)) {
        setPhase('collecting');
        setResolved(EMPTY_RESOLVED);
        setExpectedField(null);
        setChatHistory([
          ...nextHistory,
          assistantMessage(
            'No problem — I have kept your draft answers in place, but I will walk through the checklist again so we can correct anything that is off. Tell me what changed first (for example industry, role, horizon, or priority), or restate the full picture in your own words.'
          ),
        ]);
        return;
      }
      setChatHistory([
        ...nextHistory,
        assistantMessage(
          'Reply **yes** to confirm the summary above, or say **no** / describe what you want to adjust. If you are adjusting, mention the field and the new value in plain language.'
        ),
      ]);
      return;
    }

    const clarifyingOnly =
      phase === 'collecting' &&
      expectedField != null &&
      !resolved[expectedField] &&
      (isClarificationOrMetaQuestion(text) || isTermDefinitionQuestion(text));

    if (clarifyingOnly) {
      const field = expectedField;
      const reply = `${explainWhyAsking(field, context)}\n\n${generateConversationalPrompt(field, context)}`;
      setChatHistory([...nextHistory, assistantMessage(reply)]);
      return;
    }

    setIsThinking(true);
    try {
      let nextContext: StrategyFormContext = {
        customer_context: { ...context.customer_context },
        value_proposition: { ...context.value_proposition },
        adoption_readiness_arl: { ...context.adoption_readiness_arl },
      };
      const nextResolved = { ...resolved };
      const captured: FieldKey[] = [];
      const expectedNow = expectedField;

      const aiTurn = await analyzeConversationTurn({
        userText: text,
        expectedField: expectedNow,
        context: nextContext,
        resolved: nextResolved,
        recentMessages: nextHistory.map((m) => ({ role: m.role, text: m.text })),
      });

      if (!aiTurn) {
        setChatHistory([
          ...nextHistory,
          assistantMessage(
            'I could not reach the AI reasoning service right now. Please try again in a moment.'
          ),
        ]);
        return;
      }

      const metaMessage = isClarificationOrMetaQuestion(text);
      const termDefinitionAsk = isTermDefinitionQuestion(text);

      if (metaMessage && !expectedNow) {
        const reply =
          aiTurn.reply.trim() ||
          'Could you say a bit more about what you mean, or answer the last question in your own words?';
        setChatHistory([...nextHistory, assistantMessage(reply)]);
        return;
      }

      const strictThreshold = expectedNow ? 0.72 : 0.68;

      if (!metaMessage && !termDefinitionAsk) {
        for (const key of FIELD_ORDER) {
          const rawValue = aiTurn.extracted[key];
          if (rawValue === undefined) continue;
          if (nextResolved[key]) continue;
          const aiConfidence = aiTurn.confidence[key] ?? 0;
          if (aiConfidence < strictThreshold) continue;
          if (typeof rawValue !== 'string' && typeof rawValue !== 'number' && typeof rawValue !== 'boolean')
            continue;

          const validated = validateExtractedField(key, rawValue, nextContext);
          if (!validated.ok) continue;

          nextContext = setField(nextContext, key, validated.value);
          nextResolved[key] = true;
          captured.push(key);
        }

        if (expectedNow && !nextResolved[expectedNow]) {
          const parsedExpected = tryParseField(expectedNow, text, nextContext);
          if (parsedExpected.ok && parsedExpected.value !== undefined) {
            nextContext = setField(nextContext, expectedNow, parsedExpected.value);
            nextResolved[expectedNow] = true;
            captured.push(expectedNow);
          }
        }
      }

      if (!metaMessage && !termDefinitionAsk && expectedNow && !nextResolved[expectedNow]) {
        const reply = expectedFieldFollowUpPrompt(expectedNow);
        setChatHistory([...nextHistory, assistantMessage(reply)]);
        setContext(nextContext);
        setResolved(nextResolved);
        return;
      }

      if (expectedField && nextResolved[expectedField]) {
        setExpectedField(null);
      }

      setContext(nextContext);
      setResolved(nextResolved);

      if (allResolved(nextResolved)) {
        setPhase('evaluation');
        setChatHistory([
          ...nextHistory,
          assistantMessage(
            'Perfect, we now have everything we need. Moving you to the technology evaluation page.'
          ),
        ]);
        setExpectedField(null);
        setIsThinking(false);
        return;
      }

      const nextField = chooseNextRelevantField(nextResolved, text, nextContext);
      if (!nextField) return;

      setExpectedField(nextField);
      setChatHistory([
        ...nextHistory,
        assistantMessage(generateConversationalPrompt(nextField, nextContext)),
      ]);
    } finally {
      setIsThinking(false);
    }
  };

  return (
    <div className="relative min-h-screen overflow-x-hidden bg-slate-950 font-sans text-slate-100 antialiased selection:bg-cyan-500/35 selection:text-white">
      <div className="pointer-events-none fixed inset-0 z-0 overflow-hidden select-none">
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_130%_90%_at_50%_-25%,rgba(139,92,246,0.35),transparent_55%)]" />
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_70%_50%_at_85%_90%,rgba(34,211,238,0.14),transparent_55%)]" />
        <div className="absolute inset-0 ma-grid-bg opacity-35" />
        <motion.div
          animate={{ x: [0, 48, 0], y: [0, -36, 0], scale: [1, 1.08, 1] }}
          transition={{ duration: 19, repeat: Infinity, ease: 'easeInOut' }}
          className="absolute -left-[18%] top-[8%] h-[58vmin] w-[58vmin] rounded-full bg-violet-600/28 blur-[110px]"
        />
        <motion.div
          animate={{ x: [0, -42, 0], y: [0, 28, 0], scale: [1, 1.06, 1] }}
          transition={{ duration: 23, repeat: Infinity, ease: 'easeInOut' }}
          className="absolute -right-[12%] top-[38%] h-[48vmin] w-[48vmin] rounded-full bg-cyan-500/22 blur-[100px]"
        />
        <motion.div
          animate={{ x: [0, 30, 0], y: [0, 44, 0] }}
          transition={{ duration: 16, repeat: Infinity, ease: 'easeInOut' }}
          className="absolute bottom-[8%] left-[22%] h-[38vmin] w-[38vmin] rounded-full bg-fuchsia-600/18 blur-[90px]"
        />
      </div>

      <div
        className={`relative z-10 mx-auto flex min-h-screen flex-col items-center px-4 py-8 transition-all duration-700 sm:px-8 ${phase === 'evaluation' ? 'max-w-6xl' : 'max-w-3xl'}`}
      >
        <main className="flex w-full flex-1 flex-col justify-center py-6 sm:py-10">
          <AnimatePresence mode="wait">
            {isChatVisible ? (
              <motion.div
                key="chat"
                initial={{ opacity: 0, y: 24 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.55, ease: [0.22, 1, 0.36, 1] }}
                className="w-full"
              >
                <div className="relative overflow-hidden rounded-[28px] border border-white/10 bg-slate-900/35 p-px shadow-[0_0_100px_-20px_rgba(139,92,246,0.45)] backdrop-blur-2xl">
                  <div className="absolute inset-x-10 top-0 h-px bg-gradient-to-r from-transparent via-cyan-400/40 to-transparent" />
                  <div className="relative rounded-[26px] bg-slate-950/55 p-5 sm:p-8">
                    <div className="mb-6 flex flex-col gap-6 sm:mb-8 sm:flex-row sm:items-start sm:justify-between">
                      <div className="min-w-0 flex-1">
                        <motion.div
                          initial={{ opacity: 0, x: -12 }}
                          animate={{ opacity: 1, x: 0 }}
                          transition={{ delay: 0.08 }}
                          className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.06] px-3 py-1.5 text-[10px] font-semibold uppercase tracking-[0.28em] text-slate-400 backdrop-blur-md"
                        >
                          <Sparkles className="h-3.5 w-3.5 shrink-0 text-cyan-400" aria-hidden />
                          Strategy context
                        </motion.div>
                        <h2 className="font-display mt-4 bg-gradient-to-br from-white via-slate-100 to-slate-500 bg-clip-text text-3xl font-bold leading-tight tracking-tight text-transparent sm:text-[2.15rem]">
                          Conversational interviewer
                        </h2>
                        {phase === 'confirm' && (
                          <p className="mt-3 max-w-lg text-sm leading-relaxed text-slate-400">
                            Review the summary below, then confirm or request edits before we continue.
                          </p>
                        )}
                      </div>
                      <motion.div
                        aria-hidden
                        className="relative mx-auto hidden h-[5.5rem] w-[5.5rem] shrink-0 sm:mx-0 sm:block"
                        animate={{ rotate: 360 }}
                        transition={{ duration: 32, repeat: Infinity, ease: 'linear' }}
                      >
                        <div className="absolute inset-0 rounded-full border border-dashed border-white/20" />
                        <motion.div
                          className="absolute inset-2 rounded-full border border-white/10"
                          animate={{ rotate: -360 }}
                          transition={{ duration: 22, repeat: Infinity, ease: 'linear' }}
                        />
                        <div className="absolute inset-[26%] rounded-full bg-gradient-to-br from-violet-500/40 to-cyan-400/30 blur-md" />
                      </motion.div>
                    </div>

                    <div
                      ref={chatScrollRef}
                      className="chat-container max-h-[52vh] space-y-4 overflow-y-auto overflow-x-hidden pr-2"
                    >
                      {chatHistory.map((msg, i) => (
                        <motion.div
                          key={msg.id}
                          layout
                          initial={{ opacity: 0, y: 16, filter: 'blur(6px)' }}
                          animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
                          transition={{
                            duration: 0.4,
                            delay: Math.min(i * 0.04, 0.2),
                            ease: [0.22, 1, 0.36, 1],
                          }}
                          className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
                        >
                          <div
                            className={`max-w-[90%] rounded-2xl px-4 py-3.5 text-sm leading-relaxed shadow-lg sm:max-w-[82%] ${
                              msg.role === 'user'
                                ? 'border border-white/10 bg-gradient-to-br from-violet-600/90 via-violet-700/85 to-fuchsia-800/80 text-white'
                                : 'border border-white/[0.08] bg-slate-900/70 text-slate-100 backdrop-blur-md'
                            }`}
                          >
                            <div
                              className={`mb-1.5 flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[0.2em] ${
                                msg.role === 'user' ? 'text-white/70' : 'text-slate-500'
                              }`}
                            >
                              {msg.role === 'user' ? (
                                <User className="h-3 w-3 opacity-90" aria-hidden />
                              ) : (
                                <Bot className="h-3 w-3 text-cyan-400/90" aria-hidden />
                              )}
                              <span>{msg.role === 'user' ? 'You' : 'Analyst'}</span>
                            </div>
                            <p className="whitespace-pre-wrap">{msg.text}</p>
                          </div>
                        </motion.div>
                      ))}
                      {isThinking && (
                        <motion.div
                          initial={{ opacity: 0 }}
                          animate={{ opacity: 1 }}
                          className="flex justify-start"
                          aria-live="polite"
                        >
                          <div className="flex items-center gap-1.5 rounded-2xl border border-white/[0.08] bg-slate-900/70 px-4 py-3 backdrop-blur-md">
                            {[0, 1, 2].map((dot) => (
                              <motion.span
                                key={dot}
                                className="h-2 w-2 rounded-full bg-cyan-400/80"
                                animate={{ opacity: [0.35, 1, 0.35], scale: [0.85, 1.05, 0.85] }}
                                transition={{
                                  duration: 1.1,
                                  repeat: Infinity,
                                  delay: dot * 0.18,
                                  ease: 'easeInOut',
                                }}
                              />
                            ))}
                          </div>
                        </motion.div>
                      )}
                    </div>

                    <div className="group mt-6 flex flex-col overflow-hidden rounded-2xl border border-white/10 bg-slate-900/55 shadow-inner backdrop-blur-xl focus-within:border-violet-500/35 focus-within:shadow-[0_0_40px_-12px_rgba(139,92,246,0.35)] sm:flex-row sm:items-center sm:p-1">
                      <input
                        autoFocus
                        type="text"
                        value={userInput}
                        onChange={(e) => setUserInput(e.target.value)}
                        onKeyDown={(e) => e.key === 'Enter' && void handleSend()}
                        disabled={isThinking}
                        placeholder={
                          phase === 'confirm'
                            ? 'Yes to confirm, or describe changes…'
                            : 'Answer naturally — press Enter to send…'
                        }
                        className="flex-1 border-none bg-transparent py-4 pl-5 pr-4 text-base outline-none placeholder:text-slate-600 focus:ring-0 disabled:opacity-50 sm:py-5 sm:pl-7 sm:text-lg"
                      />
                      <motion.button
                        type="button"
                        onClick={() => {
                          console.info('[Mapegy chat] Send button clicked');
                          void handleSend();
                        }}
                        disabled={!userInput.trim() || isThinking}
                        whileHover={{ scale: 1.03 }}
                        whileTap={{ scale: 0.97 }}
                        className="m-1 flex min-h-[52px] min-w-[52px] items-center justify-center rounded-xl bg-gradient-to-br from-violet-500 to-fuchsia-600 text-white shadow-lg shadow-violet-900/40 transition-opacity hover:opacity-[0.95] disabled:cursor-not-allowed disabled:bg-slate-800 disabled:from-slate-800 disabled:to-slate-800 disabled:text-slate-600 disabled:shadow-none sm:m-2 sm:mr-2 sm:rounded-xl sm:p-4"
                      >
                        <Send className="h-5 w-5" aria-hidden />
                      </motion.button>
                    </div>
                  </div>
                </div>
              </motion.div>
            ) : (
              <motion.div
                key="result"
                initial={{ opacity: 0, y: 28 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.55 }}
                className="w-full space-y-12 pb-24"
              >
                <header className="space-y-3 px-4 text-center">
                  <motion.div
                    initial={{ scale: 0.92, opacity: 0 }}
                    animate={{ scale: 1, opacity: 1 }}
                    transition={{ type: 'spring', stiffness: 260, damping: 22 }}
                    className="mx-auto inline-flex items-center gap-2 rounded-full border border-emerald-400/25 bg-emerald-500/10 px-4 py-1.5 text-[11px] font-semibold uppercase tracking-[0.2em] text-emerald-300"
                  >
                    <Sparkles className="h-3.5 w-3.5 text-emerald-400" aria-hidden />
                    Ready for assessment
                  </motion.div>
                  <h2 className="font-display bg-gradient-to-br from-white via-slate-100 to-slate-400 bg-clip-text text-3xl font-bold tracking-tight text-transparent sm:text-5xl">
                    Profile locked in
                  </h2>
                  <p className="mx-auto max-w-xl text-sm text-slate-400 sm:text-base">
                    Your answers shape how we score the technology below — pick something concrete to analyze.
                  </p>
                </header>

                <div className="grid grid-cols-1 gap-4 px-4 sm:gap-6 md:grid-cols-3">
                  <motion.div
                    initial={{ opacity: 0, y: 16 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: 0.06 }}
                    className="group relative overflow-hidden rounded-3xl border border-white/10 bg-slate-900/50 p-6 shadow-xl backdrop-blur-xl sm:p-8"
                  >
                    <div className="pointer-events-none absolute -right-8 -top-8 h-32 w-32 rounded-full bg-blue-500/15 blur-3xl transition-opacity group-hover:opacity-100" />
                    <div className="relative flex items-center gap-3 text-sky-400">
                      <Layers className="h-5 w-5" />
                      <h4 className="text-[10px] font-bold uppercase tracking-[0.22em] text-slate-400">Profile</h4>
                    </div>
                    <div className="relative mt-5 space-y-3 text-sm">
                      <p>
                        <span className="text-slate-500">Role:</span>{' '}
                        <span className="text-slate-100">{context.customer_context.role}</span>
                      </p>
                      <p>
                        <span className="text-slate-500">Industry:</span>{' '}
                        <span className="text-slate-100">{context.customer_context.industry}</span>
                      </p>
                      <p>
                        <span className="text-slate-500">Horizon:</span>{' '}
                        <span className="text-slate-100">{context.customer_context.time_horizon}</span>
                      </p>
                    </div>
                  </motion.div>
                  <motion.div
                    initial={{ opacity: 0, y: 16 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: 0.12 }}
                    className="group relative overflow-hidden rounded-3xl border border-white/10 bg-slate-900/50 p-6 shadow-xl backdrop-blur-xl sm:p-8"
                  >
                    <div className="pointer-events-none absolute -right-8 -top-8 h-32 w-32 rounded-full bg-violet-500/20 blur-3xl transition-opacity group-hover:opacity-100" />
                    <div className="relative flex items-center gap-3 text-violet-400">
                      <Cpu className="h-5 w-5" />
                      <h4 className="text-[10px] font-bold uppercase tracking-[0.22em] text-slate-400">Strategy</h4>
                    </div>
                    <div className="relative mt-5 space-y-3 text-sm">
                      <p>
                        <span className="text-slate-500">Priority:</span>{' '}
                        <span className="text-slate-100">{context.customer_context.strategic_priority}</span>
                      </p>
                      <p>
                        <span className="text-slate-500">Risk:</span>{' '}
                        <span className="text-slate-100">{context.customer_context.risk_appetite}</span>
                      </p>
                      <p>
                        <span className="text-slate-500">Offer:</span>{' '}
                        <span className="text-slate-100">{context.value_proposition.offer}</span>
                      </p>
                    </div>
                  </motion.div>
                  <motion.div
                    initial={{ opacity: 0, y: 16 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: 0.18 }}
                    className="group relative overflow-hidden rounded-3xl border border-white/10 bg-slate-900/50 p-6 shadow-xl backdrop-blur-xl sm:p-8"
                  >
                    <div className="pointer-events-none absolute -right-8 -top-8 h-32 w-32 rounded-full bg-emerald-500/15 blur-3xl transition-opacity group-hover:opacity-100" />
                    <div className="relative flex items-center gap-3 text-emerald-400">
                      <RefreshCcw className="h-5 w-5" />
                      <h4 className="text-[10px] font-bold uppercase tracking-[0.22em] text-slate-400">Readiness</h4>
                    </div>
                    <div className="relative mt-5 space-y-3 text-sm">
                      <p>
                        <span className="text-slate-500">Capabilities:</span>{' '}
                        <span className="text-slate-100">
                          {context.adoption_readiness_arl.internal_capabilities_score}/5
                        </span>
                      </p>
                      <p>
                        <span className="text-slate-500">Dedicated Team:</span>{' '}
                        <span className="text-slate-100">
                          {context.adoption_readiness_arl.dedicated_team_exists ? 'Yes' : 'No'}
                        </span>
                      </p>
                      <p>
                        <span className="text-slate-500">Budget:</span>{' '}
                        <span className="text-slate-100">
                          {context.adoption_readiness_arl.budget_available ? 'Yes' : 'No'}
                        </span>
                      </p>
                    </div>
                  </motion.div>
                </div>

                <section className="space-y-8">
                  {!evaluationResponse ? (
                    <div className="mx-auto max-w-xl space-y-8 px-4 pt-6">
                      <div className="space-y-2 text-center">
                        <h3 className="font-display text-xl font-semibold tracking-tight text-white sm:text-2xl">
                          Technology to evaluate
                        </h3>
                        <p className="text-sm text-slate-500">
                          Name a tech, platform, or capability — we run it against your profile.
                        </p>
                      </div>
                      <AnimatePresence>
                        {evaluationError && (
                          <motion.div
                            initial={{ opacity: 0, y: -8 }}
                            animate={{ opacity: 1, y: 0 }}
                            exit={{ opacity: 0, y: -8 }}
                            role="alert"
                            className="flex gap-3 rounded-2xl border border-red-500/30 bg-red-950/60 p-4 text-left text-sm text-red-100 backdrop-blur-md"
                          >
                            <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-red-400" />
                            <div className="space-y-1">
                              <p className="font-semibold text-red-200">Could not complete analysis</p>
                              <p className="text-red-200/85">{evaluationError}</p>
                            </div>
                          </motion.div>
                        )}
                      </AnimatePresence>
                      <div className="relative overflow-hidden rounded-[28px] border border-white/10 bg-slate-900/45 p-1 shadow-[0_0_60px_-18px_rgba(34,211,238,0.35)] backdrop-blur-xl focus-within:border-cyan-500/35">
                        <div className="flex flex-col sm:flex-row sm:items-center">
                          <input
                            autoFocus
                            type="text"
                            value={techToEvaluate}
                            onChange={(e) => setTechToEvaluate(e.target.value)}
                            onKeyDown={(e) => e.key === 'Enter' && !isEvaluating && runEvaluation()}
                            placeholder="e.g. Distributed Ledger Technology"
                            disabled={isEvaluating}
                            className="flex-1 border-none bg-transparent py-5 pl-6 pr-4 text-base outline-none placeholder:text-slate-600 disabled:opacity-60 sm:py-6 sm:pl-8 sm:text-xl"
                          />
                          <motion.button
                            type="button"
                            onClick={() => void runEvaluation()}
                            disabled={isEvaluating || !techToEvaluate.trim()}
                            whileHover={{ scale: 1.03 }}
                            whileTap={{ scale: 0.97 }}
                            className="m-2 flex min-h-[52px] min-w-[52px] shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-cyan-500 to-violet-600 text-white shadow-lg shadow-cyan-950/40 disabled:cursor-not-allowed disabled:from-slate-800 disabled:to-slate-800 disabled:text-slate-600 disabled:shadow-none sm:p-4"
                          >
                            {isEvaluating ? (
                              <RefreshCcw className="h-6 w-6 animate-spin" aria-hidden />
                            ) : (
                              <ArrowRight className="h-7 w-7" aria-hidden />
                            )}
                          </motion.button>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <StrategyResultsDashboard
                      technology={techToEvaluate.trim()}
                      result={evaluationResponse.result}
                      onEvaluateAnother={() => {
                        setEvaluationResponse(null);
                        setEvaluationError(null);
                      }}
                      onPrint={() => window.print()}
                      onResetProfiling={reset}
                    />
                  )}
                </section>

                <div className="pt-8 text-center">
                  <details className="group inline-block text-left">
                    <summary className="cursor-pointer list-none text-[10px] uppercase tracking-[0.22em] text-slate-500 transition-colors hover:text-cyan-400/90 [&::-webkit-details-marker]:hidden">
                      Raw context JSON
                    </summary>
                    <pre className="font-mono mt-4 max-h-44 overflow-auto rounded-2xl border border-white/10 bg-slate-950/90 p-5 text-left text-[11px] leading-relaxed text-emerald-400/95 shadow-inner backdrop-blur-sm">
                      {JSON.stringify(context, null, 2)}
                    </pre>
                  </details>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </main>
      </div>
    </div>
  );
}
