import fs from 'fs/promises';
import path from 'path';
import { createError } from '../utils/appError.js';

const PROVIDER = (process.env.AI_PROVIDER || 'ollama').toLowerCase();

const MEDIA_TYPES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
};

const COACH = `You are an experienced, honest trading coach reviewing a trader's journal entry.
Be specific and direct. Do not flatter. If something is not visible on the chart, say so instead of guessing.
Never invent exact prices or indicator values that you cannot clearly read.
You are helping the trader learn from their own process, not giving financial advice.`;

async function loadImage(dir, name) {
  if (!name) return null;
  const file = path.join(dir, name);
  const data = await fs.readFile(file);
  return {
    base64: data.toString('base64'),
    mediaType: MEDIA_TYPES[path.extname(file).toLowerCase()] || 'image/png',
  };
}

async function loadImages(dir, names = []) {
  const list = (Array.isArray(names) ? names : [names]).filter(Boolean).slice(0, 3);
  const loaded = await Promise.all(
    list.map((name) => loadImage(dir, name).catch(() => null))
  );
  return loaded.filter(Boolean);
}

function normalizeImageList(image, images) {
  const list = Array.isArray(images) ? images.filter(Boolean) : [];
  if (image && !list.length) return [image];
  return list;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const OLLAMA_COOLDOWN_MS = 5 * 60 * 1000;
let ollamaCooldownUntil = 0;

function hasCloudFallback() {
  return Boolean(process.env.GEMINI_API_KEY || process.env.ANTHROPIC_API_KEY);
}

function getGeminiCandidateModels() {
  const configured = process.env.GEMINI_MODEL || 'gemini-flash-latest';
  return [
    ...new Set([
      configured,
      'gemini-2.5-flash',
      'gemini-2.5-flash-lite',
      'gemini-2.0-flash',
      'gemini-flash-latest',
    ]),
  ];
}

function isRetryableGeminiError(status, message = '') {
  if ([404, 429, 500, 502, 503, 504].includes(status)) return true;
  return /high demand|overloaded|temporarily|rate limit|quota|resource exhausted/i.test(message);
}

async function callOllamaOnce({ base, model, system, text, imgList, messages, maxTokens, numCtx = 3072 }) {
  const chatMessages = messages
    ? messages.map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content }))
    : [{ role: 'user', content: text, ...(imgList.length ? { images: imgList.map((i) => i.base64) } : {}) }];
  let res;
  try {
    res = await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        stream: false,
        keep_alive: '15m',
        options: { num_predict: maxTokens, num_ctx: numCtx },
        messages: [{ role: 'system', content: system }, ...chatMessages],
      }),
    });
  } catch {
    throw createError(`Cannot reach Ollama at ${base}. Make sure Ollama is running.`, 502);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw createError(
      res.status === 404
        ? `Ollama model "${model}" not found. Run: ollama pull ${model}`
        : `Ollama error: ${data.error || res.status}`,
      502
    );
  }
  return data.message?.content || '';
}

async function viaOllama({ system, text, image, images, messages, maxTokens }) {
  if (hasCloudFallback() && Date.now() < ollamaCooldownUntil) {
    throw createError('Ollama temporarily skipped after recent memory/startup failure.', 502);
  }
  const base = process.env.OLLAMA_URL || 'http://localhost:11434';
  const model = process.env.OLLAMA_MODEL || 'gemma3:4b';
  const imgList = normalizeImageList(image, images);

  try {
    return await callOllamaOnce({ base, model, system, text, imgList, messages, maxTokens, numCtx: 3072 });
  } catch (err) {
    const isAllocFailure = /failed to allocate|unable to allocate|CPU_REPACK|out of memory|Cannot reach Ollama/i.test(
      err.message
    );
    if (isAllocFailure) {
      if (hasCloudFallback()) ollamaCooldownUntil = Date.now() + OLLAMA_COOLDOWN_MS;
      throw err;
    }

    const isProjectorCrash = /projector|mem_buffer|llama-server|0xc0000409/i.test(err.message);
    if (!isProjectorCrash || messages || !imgList.length) throw err;

    // Retry with a single image and smaller context only for multi-image vision projector crashes
    if (imgList.length > 1) {
      try {
        console.warn(`Ollama projector crashed with ${imgList.length} images; retrying with 1 image.`);
        return await callOllamaOnce({
          base,
          model,
          system,
          text,
          imgList: imgList.slice(0, 1),
          messages,
          maxTokens,
          numCtx: 2048,
        });
      } catch (singleErr) {
        if (hasCloudFallback()) ollamaCooldownUntil = Date.now() + OLLAMA_COOLDOWN_MS;
        if (!process.env.GEMINI_API_KEY && text) {
          console.warn(`Ollama single-image retry failed (${singleErr.message}); retrying text-only.`);
          return await callOllamaOnce({
            base,
            model,
            system,
            text: `${text}\n\n[Note: Screenshots could not be loaded by local vision model; rely on the headline and text.]`,
            imgList: [],
            messages,
            maxTokens,
            numCtx: 2048,
          });
        }
        throw singleErr;
      }
    }

    if (hasCloudFallback()) ollamaCooldownUntil = Date.now() + OLLAMA_COOLDOWN_MS;
    if (!process.env.GEMINI_API_KEY && text) {
      console.warn(`Ollama vision projector crashed (${err.message}); retrying text-only.`);
      return await callOllamaOnce({
        base,
        model,
        system,
        text: `${text}\n\n[Note: Screenshots could not be loaded by local vision model; rely on the headline and text.]`,
        imgList: [],
        messages,
        maxTokens,
        numCtx: 2048,
      });
    }
    throw err;
  }
}

async function streamOllama({ system, text, image, images, messages, maxTokens, onDelta, signal }) {
  if (hasCloudFallback() && Date.now() < ollamaCooldownUntil) {
    throw createError('Ollama temporarily skipped after recent memory/startup failure.', 502);
  }
  const base = process.env.OLLAMA_URL || 'http://localhost:11434';
  const model = process.env.OLLAMA_MODEL || 'gemma3:4b';
  const imgList = normalizeImageList(image, images);
  const chatMessages = messages
    ? messages.map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content }))
    : [{ role: 'user', content: text, ...(imgList.length ? { images: imgList.map((i) => i.base64) } : {}) }];
  let res;
  try {
    res = await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal,
      body: JSON.stringify({
        model,
        stream: true,
        keep_alive: '15m',
        options: { num_predict: maxTokens, num_ctx: 4096 },
        messages: [{ role: 'system', content: system }, ...chatMessages],
      }),
    });
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    throw createError(`Cannot reach Ollama at ${base}. Make sure Ollama is running.`, 502);
  }
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw createError(
      res.status === 404
        ? `Ollama model "${model}" not found. Run: ollama pull ${model}`
        : `Ollama error: ${data.error || res.status}`,
      502
    );
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let full = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop() || '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = JSON.parse(trimmed);
        const chunk = parsed.message?.content || '';
        if (chunk) {
          full += chunk;
          onDelta?.(chunk);
        }
      } catch {
        // ignore partial line
      }
    }
  }
  if (!full.trim()) throw createError('The AI returned an empty answer. Try again.', 502);
  return full.trim();
}

async function viaGemini({ system, text, image, images, messages, maxTokens, useSearch = false, temperature, jsonMode = false }) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw createError('GEMINI_API_KEY is missing in server/.env', 400);
  const models = getGeminiCandidateModels();
  const imgList = normalizeImageList(image, images);
  const contents = messages
    ? messages.map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
      }))
    : [
        {
          role: 'user',
          parts: [
            ...imgList.map((img) => ({ inline_data: { mime_type: img.mediaType, data: img.base64 } })),
            { text },
          ],
        },
      ];
  const generationConfig = { maxOutputTokens: maxTokens };
  if (temperature !== undefined) generationConfig.temperature = temperature;
  if (jsonMode) generationConfig.responseMimeType = 'application/json';
  const body = {
    systemInstruction: { parts: [{ text: system }] },
    contents,
    generationConfig,
  };
  if (useSearch) body.tools = [{ google_search: {} }];

  let lastErr = null;
  for (let i = 0; i < models.length; i += 1) {
    const model = models[i];
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify(body),
      }
    );
    const data = await res.json().catch(() => ({}));
    if (res.ok) {
      return (data.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('\n');
    }
    const errMsg = data.error?.message || String(res.status);
    lastErr = createError(`Gemini error (${model}): ${errMsg}`, 502);
    if (!isRetryableGeminiError(res.status, errMsg)) {
      throw lastErr;
    }
    if (i < models.length - 1) {
      console.warn(`Gemini model "${model}" unavailable (${errMsg}); trying fallback model "${models[i + 1]}".`);
      await sleep(350);
    }
  }
  throw lastErr || createError('Gemini error: Request failed.', 502);
}

async function streamGemini({ system, text, image, images, messages, maxTokens, onDelta, signal }) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw createError('GEMINI_API_KEY is missing in server/.env', 400);
  const models = getGeminiCandidateModels();
  const imgList = normalizeImageList(image, images);
  const contents = messages
    ? messages.map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
      }))
    : [
        {
          role: 'user',
          parts: [
            ...imgList.map((img) => ({ inline_data: { mime_type: img.mediaType, data: img.base64 } })),
            { text },
          ],
        },
      ];

  let res = null;
  let lastErr = null;
  for (let i = 0; i < models.length; i += 1) {
    const model = models[i];
    res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        signal,
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          contents,
          generationConfig: { maxOutputTokens: maxTokens },
        }),
      }
    );
    if (res.ok) break;
    const data = await res.json().catch(() => ({}));
    const errMsg = data.error?.message || String(res.status);
    lastErr = createError(`Gemini error (${model}): ${errMsg}`, 502);
    if (!isRetryableGeminiError(res.status, errMsg)) {
      throw lastErr;
    }
    if (i < models.length - 1) {
      console.warn(`Gemini stream model "${model}" unavailable (${errMsg}); trying "${models[i + 1]}".`);
      await sleep(350);
    }
    res = null;
  }
  if (!res) {
    throw lastErr || createError('Gemini error: Stream unavailable.', 502);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let full = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop() || '';
    for (const line of lines) {
      if (!line.startsWith('data:')) continue;
      const raw = line.slice(5).trim();
      if (!raw || raw === '[DONE]') continue;
      try {
        const parsed = JSON.parse(raw);
        const chunk = (parsed.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('');
        if (chunk) {
          full += chunk;
          onDelta?.(chunk);
        }
      } catch {
        // ignore partial line
      }
    }
  }
  if (!full.trim()) throw createError('The AI returned an empty answer. Try again.', 502);
  return full.trim();
}

let claudeClient;
async function viaClaude({ system, text, image, images, messages, maxTokens }) {
  if (!process.env.ANTHROPIC_API_KEY) throw createError('ANTHROPIC_API_KEY is missing in server/.env', 400);
  if (!claudeClient) {
    const { default: Anthropic } = await import('@anthropic-ai/sdk');
    claudeClient = new Anthropic();
  }
  const imgList = normalizeImageList(image, images);
  const formattedMessages = messages
    ? messages.map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content }))
    : [
        {
          role: 'user',
          content: [
            ...imgList.map((img) => ({
              type: 'image',
              source: { type: 'base64', media_type: img.mediaType, data: img.base64 },
            })),
            { type: 'text', text },
          ],
        },
      ];
  try {
    const msg = await claudeClient.messages.create({
      model: process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5',
      max_tokens: maxTokens,
      system,
      messages: formattedMessages,
    });
    return msg.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
  } catch (e) {
    throw createError(`Claude error: ${e.message}`, 502);
  }
}

const PROVIDERS = { ollama: viaOllama, gemini: viaGemini, claude: viaClaude };
const STREAM_PROVIDERS = { ollama: streamOllama, gemini: streamGemini };

async function complete({ system = COACH, ...args }) {
  const run = PROVIDERS[PROVIDER];
  if (!run) throw createError(`Unknown AI_PROVIDER "${PROVIDER}". Use ollama, gemini or claude.`, 400);
  try {
    const out = (await run({ system, ...args })).trim();
    if (!out) throw createError('The AI returned an empty answer. Try again.', 502);
    return out;
  } catch (primaryErr) {
    if (PROVIDER !== 'gemini' && process.env.GEMINI_API_KEY) {
      console.warn(`Primary AI provider "${PROVIDER}" failed (${primaryErr.message}); falling back to gemini.`);
      try {
        const fallbackOut = (await viaGemini({ system, ...args })).trim();
        if (fallbackOut) return fallbackOut;
      } catch (gemErr) {
        if (process.env.ANTHROPIC_API_KEY) {
          console.warn(`Gemini fallback failed (${gemErr.message}); falling back to claude.`);
          const claudeOut = (await viaClaude({ system, ...args })).trim();
          if (claudeOut) return claudeOut;
        }
        throw gemErr;
      }
    }
    if (PROVIDER !== 'claude' && process.env.ANTHROPIC_API_KEY) {
      console.warn(`Primary AI provider "${PROVIDER}" failed (${primaryErr.message}); falling back to claude.`);
      const claudeOut = (await viaClaude({ system, ...args })).trim();
      if (claudeOut) return claudeOut;
    }
    throw primaryErr;
  }
}

async function completeStream({ system = COACH, onDelta, signal, ...args }) {
  const streamFn = STREAM_PROVIDERS[PROVIDER];
  try {
    if (streamFn) {
      return await streamFn({ system, onDelta, signal, ...args });
    }
    const text = await complete({ system, ...args });
    onDelta?.(text);
    return text;
  } catch (primaryErr) {
    if (primaryErr?.name === 'AbortError') throw primaryErr;
    if (PROVIDER !== 'gemini' && process.env.GEMINI_API_KEY) {
      console.warn(`Primary AI stream "${PROVIDER}" failed (${primaryErr.message}); falling back to gemini.`);
      return await streamGemini({ system, onDelta, signal, ...args });
    }
    throw primaryErr;
  }
}

function describeTrade(t) {
  const line = (label, v) => (v === null || v === undefined || v === '' ? null : `${label}: ${v}`);
  return [
    line('Exchange', t.exchange),
    line('Symbol', t.symbol),
    line('Segment', t.segment),
    line('Direction', t.direction),
    line('Timeframe', t.timeframe),
    line('Date (IST)', t.traded_at),
    line('Sell Date (IST)', t.sell_at),
    line('Entry', t.entry_price),
    line('Exit', t.exit_price),
    line('Stop loss', t.stop_loss),
    line('Take profit', t.take_profit),
    line('Quantity', t.position_size),
    line('Invested amount', t.invested_amount),
    line('Risk amount', t.risk_amount),
    line('Risk-Reward ratio', t.risk_reward_ratio),
    line('P&L', t.pnl),
    line('Result', t.result),
    line('Setup / strategy', t.setup),
    line('Why the trader took it', t.reason),
    line("Trader's view of what decided the result", t.outcome_notes),
    line('Emotional state', t.emotions),
  ]
    .filter(Boolean)
    .join('\n');
}

function parseJsonObject(raw) {
  const cleaned = String(raw || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const match = cleaned.match(/\{[\s\S]*\}/);
  if (!match) return {};
  try {
    const parsed = JSON.parse(match[0]);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function parseRawNoteMarkdownToBlocks(raw) {
  const cleaned = String(raw || '')
    .replace(/```(?:json|markdown|md)?/gi, '')
    .trim();
  if (!cleaned || cleaned.startsWith('{')) return [];
  const blocks = [];
  let listBuf = [];
  const flushList = () => {
    if (!listBuf.length) return;
    blocks.push({ type: 'points', title: '', items: listBuf });
    listBuf = [];
  };
  for (const rawLine of cleaned.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) {
      flushList();
      continue;
    }
    const h = line.match(/^#{1,4}\s+(.+)$/);
    if (h) {
      flushList();
      blocks.push({ type: 'heading', text: h[1].replace(/\*\*/g, '').trim() });
      continue;
    }
    const li = line.match(/^(?:[-*•]|\d+[.)])\s+(.+)$/);
    if (li) {
      listBuf.push(li[1].replace(/\*\*/g, '').trim());
      continue;
    }
    flushList();
    blocks.push({ type: 'paragraph', text: line.replace(/\*\*/g, '') });
  }
  flushList();
  return blocks;
}

function buildChatPrompt({
  messages,
  summaryText,
  overallAllTimeText,
  trades = [],
  capital,
  livePnl,
  notes,
  marketStatus,
}) {
  const cur = capital?.plan?.currency || '₹';
  const sections = [`=== DASHBOARD ANALYTICS ===\n${summaryText}`];

  if (overallAllTimeText) {
    sections.push(`=== ALL-TIME PORTFOLIO SUMMARY ===\n${overallAllTimeText}`);
  }

  if (capital?.plan && capital?.summary) {
    const p = capital.plan;
    const s = capital.summary;
    sections.push(
      `=== CAPITAL & RISK PLAN ===\n` +
        `Initial Capital: ${cur}${p.initial_capital} | Current Equity: ${cur}${s.current_equity} | Available Balance: ${cur}${s.available_balance}\n` +
        `Deployed: ${cur}${s.deployed_capital} | Open Risk: ${cur}${s.open_risk} | Slots Used: ${s.slots_used}/${p.max_trades} (${s.slots_remaining} left)\n` +
        `Rules: Risk ${p.risk_percent}% (${cur}${p.risk_per_trade}/trade) | Target R:R 1:${p.risk_reward_ratio} (${cur}${p.capital_per_trade}/slot) | Total Brokerage: ${cur}${s.total_brokerage}`
    );
  }

  if (livePnl?.totals) {
    const lt = livePnl.totals;
    const liveOpenLines = Object.values(livePnl.byTradeId || {})
      .filter((x) => {
        const match = (capital?.ledger || []).find((l) => l.id === x.id);
        return match ? match.result === 'open' : x.stop_loss !== undefined;
      })
      .map(
        (x) =>
          `${x.exchange}:${x.symbol} (${x.direction}) Qty ${x.quantity} | Entry ${cur}${x.entry_price ?? '-'} | Google CMP ${x.cmp != null ? `${cur}${x.cmp}` : 'N/A'} | SL ${x.stop_loss ?? '-'} | Target ${x.take_profit ?? '-'} | Open P&L ${x.live_pnl != null ? `${cur}${x.live_pnl} (${x.live_pnl_pct}%)` : 'N/A'}`
      );
    sections.push(
      `=== LIVE GOOGLE MARKET CMP & OPEN P&L ===\n` +
        `Open Positions: ${lt.open_positions} | Open Invested: ${cur}${lt.open_invested} | Current Value: ${cur}${lt.open_current_value} | Unrealized P&L: ${cur}${lt.total_unrealized_pnl} | Net Combined P&L: ${cur}${lt.net_combined_pnl}\n` +
        (liveOpenLines.length ? liveOpenLines.join('\n') : 'No open positions.')
    );
  }

  if (marketStatus) {
    sections.push(
      `=== NSE / BSE MARKET STATUS ===\n` +
        `IST: ${marketStatus.date || ''} ${marketStatus.istTime || ''} | Status: ${marketStatus.status || ''} (${marketStatus.label || ''})` +
        (marketStatus.holiday ? ` | Holiday: ${marketStatus.holiday}` : '')
    );
  }

  if (notes && (notes.dailyGoal || notes.maxDailyLoss || notes.rules)) {
    sections.push(
      `=== TRADER GOALS & RULES ===\n` +
        `Daily Goal: ${notes.dailyGoal || '-'} | Max Daily Loss: ${notes.maxDailyLoss || '-'}\n` +
        (notes.rules ? `Rules: ${String(notes.rules).slice(0, 350)}` : '')
    );
  }

  const recentTradesText = trades.length
    ? trades
        .slice(0, 20)
        .map((t, i) => {
          const note = t.reason || t.outcome_notes || '';
          const notePart = note ? ` | Note: ${String(note).replace(/\s+/g, ' ').slice(0, 70)}` : '';
          return `[${i + 1}] ${String(t.traded_at).slice(0, 16)} | ${t.exchange || 'NSE'}:${t.symbol} ${t.direction} Qty:${t.position_size ?? '-'} | Entry:${t.entry_price ?? '-'} Exit:${t.exit_price ?? '-'} SL:${t.stop_loss ?? '-'} TP:${t.take_profit ?? '-'} | P&L:${t.pnl ?? 'open'} (${t.result}) | R:R:${t.risk_reward_ratio || '-'} | Setup:${t.setup || '-'} | Mood:${t.emotions || '-'}${notePart}`;
        })
        .join('\n')
    : 'No trades logged yet.';
  sections.push(`=== RECENT TRADES (latest ${Math.min(trades.length, 20)}) ===\n${recentTradesText}`);

  const system =
    `${COACH}\n\n` +
    `You have full read access to the trader's app below: Dashboard KPIs, Capital & Risk plan, live Google CMP & Open P&L, NSE/BSE market session, personal trading rules/goals, and recent trades.\n` +
    `Keep answers crisp and concise (under 180 words unless details are asked for) using bullet points and bold numbers.\n` +
    `Ground every claim in the app data below. Never invent trades or numbers.\n\n` +
    sections.join('\n\n');

  const cleanMessages = messages
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .slice(-8)
    .map((m) => ({
      role: m.role,
      content: m.role === 'assistant' ? m.content.trim().slice(0, 400) : m.content.trim(),
    }));

  return { system, cleanMessages };
}

export const aiService = {
  analyzeTrade: async (trade, screenshotDir) => {
    const names = trade.screenshots?.length
      ? trade.screenshots
      : trade.screenshot_path
      ? [trade.screenshot_path]
      : [];
    const images = await loadImages(screenshotDir, names);
    const text =
      `Review this trade.\n\n${describeTrade(trade)}\n\n` +
      `Respond in Markdown with these sections:\n` +
      `## Chart read\nStructure, trend, key levels and anything notable in the screenshot${images.length ? (images.length > 1 ? `s (${images.length} attached)` : '') : ' (no screenshot was provided, so skip this)'}.\n` +
      `## Entry, stop and target\nWas the entry well placed? Was the stop logical? What was the risk-to-reward?\n` +
      `## Reason vs. reality\nDoes the trader's stated reason hold up against the chart and the result?\n` +
      `## What decided the outcome\nSeparate good process from luck. A winning trade can be a bad trade and vice versa.\n` +
      `## Lessons\nTwo or three concrete takeaways, and one thing to do differently next time.`;
    return complete({ text, images, maxTokens: 1500 });
  },

  reviewTrades: async (trades) => {
    const body = trades.map((t, i) => `--- Trade ${i + 1} ---\n${describeTrade(t)}`).join('\n\n');
    const text =
      `Here are the trader's most recent trades:\n\n${body}\n\n` +
      `Find patterns across them. Respond in Markdown with: ## What is working, ## What is costing money, ` +
      `## Recurring mistakes or emotional patterns, ## Three rules to try next. ` +
      `Base every point on the trades above and mention how many trades support it. If the sample is too small to conclude something, say so.`;
    return complete({ text, maxTokens: 1800 });
  },

  chatWithCoach: async (ctx) => {
    const { system, cleanMessages } = buildChatPrompt(ctx);
    return complete({ system, messages: cleanMessages, maxTokens: 500 });
  },

  chatWithCoachStream: async ({ onDelta, signal, ...ctx }) => {
    const { system, cleanMessages } = buildChatPrompt(ctx);
    return completeStream({ system, messages: cleanMessages, maxTokens: 500, onDelta, signal });
  },

  extractTradeFromScreenshot: async (screenshotDir, filenames, plan = null) => {
    const images = await loadImages(screenshotDir, filenames);
    if (!images.length) throw createError('No screenshot provided for extraction.', 400);

    const planNote = plan
      ? `\nTrader Capital Plan context: Initial Capital=${plan.initial_capital}, Capital per trade=${plan.capital_per_trade}, Max Risk per trade=${plan.risk_per_trade} (${plan.risk_percent}%), Default Risk:Reward=1:${plan.risk_reward_ratio}.`
      : '';

    const text =
      `Inspect ${images.length > 1 ? `these ${images.length} trading chart / broker order screenshots` : 'this trading chart or broker order screenshot'} (Indian NSE/BSE stocks like TradingView/Zerodha/Groww/Upstox).${planNote}\n` +
      `Note: Entry Price, Exit Price, Stop Loss, Target Price, and Quantity are entered manually by the trader — DO NOT include or guess them.\n` +
      `Extract the contextual chart fields from the screenshot(s) (stock symbol, exchange, segment, direction, timeframe, technical setup, emotions/discipline note, chart reasoning, and outcome notes).\n` +
      `Return STRICT JSON ONLY (no markdown prose) with these keys:\n` +
      `{\n` +
      `  "exchange": "NSE" | "BSE" | null,\n` +
      `  "symbol": string | null,\n` +
      `  "segment": "Intraday" | "Swing" | "Delivery" | "F&O" | null,\n` +
      `  "direction": "long" | "short" | null,\n` +
      `  "timeframe": string | null,\n` +
      `  "traded_at": "YYYY-MM-DDTHH:MM" | null,\n` +
      `  "setup": string | null,\n` +
      `  "emotions": string | null,\n` +
      `  "reason": string | null,\n` +
      `  "outcome_notes": string | null\n` +
      `}`;

    const raw = await complete({
      system: 'You extract structured trading journal JSON from chart and broker order screenshots. Always return valid JSON.',
      text,
      images,
      maxTokens: 900,
    });
    return parseJsonObject(raw);
  },

  fetchLiveQuoteWithAI: async (symbol, exchange = 'NSE') => {
    if (!process.env.GEMINI_API_KEY) return null;
    try {
      const raw = await viaGemini({
        system:
          'You look up live stock quotes using Google Search / Google Finance. Return strictly JSON in INR. Never guess or fabricate prices; return null if unavailable.',
        text:
          `Use Google Search to find the current market price (LTP) and today's percentage change in INR for the Indian stock "${symbol}" traded on ${exchange} (Google Finance: ${exchange === 'BSE' ? 'BOM' : 'NSE'}:${symbol}). ` +
          `Return STRICT JSON ONLY: {"price": number | null, "change_percent": number | null}`,
        maxTokens: 200,
        useSearch: true,
        temperature: 0,
      });
      const parsed = parseJsonObject(raw);
      const price = Number(parsed.price);
      if (!Number.isFinite(price) || price <= 0) return null;
      return {
        price,
        change_percent: Number.isFinite(Number(parsed.change_percent)) ? Number(parsed.change_percent) : null,
        source: 'Google Search (AI)',
      };
    } catch {
      return null;
    }
  },

  summarizeLiveMarketPnl: async ({ stocks = [], openTrades = [] }) => {
    if (!stocks.length) return 'No stocks in your journal yet to review.';
    const stockLines = stocks
      .map(
        (s) =>
          `${s.exchange}:${s.symbol} | CMP: ₹${s.cmp ?? 'N/A'} | Day: ${s.day_change_pct !== null ? `${s.day_change_pct}%` : 'N/A'} | Open Qty: ${s.open_qty} | Avg Entry: ₹${s.avg_entry ?? '-'} | Unrealized P&L: ₹${s.unrealized_pnl} | Realized P&L: ₹${s.realized_pnl} | Net P&L: ₹${s.total_pnl}`
      )
      .join('\n');

    const openLines = openTrades.length
      ? openTrades
          .map(
            (t) =>
              `#${t.id} ${t.exchange}:${t.symbol} (${t.direction}) | Entry: ₹${t.entry_price} | CMP: ₹${t.cmp ?? 'N/A'} | SL: ₹${t.stop_loss ?? '-'} | Target: ₹${t.take_profit ?? '-'} | Qty: ${t.quantity} | Live P&L: ₹${t.live_pnl ?? 'N/A'}`
          )
          .join('\n')
      : 'No open positions.';

    const text =
      `Review these live stock positions and current market prices:\n\n` +
      `=== STOCK SUMMARY ===\n${stockLines}\n\n` +
      `=== OPEN POSITIONS ===\n${openLines}\n\n` +
      `Give a concise, direct Markdown summary with:\n` +
      `- Per-stock status (current price, live P&L, and distance to Stop Loss / Target)\n` +
      `- Practical risk/trailing SL suggestions (without giving financial advice).`;

    return complete({ text, maxTokens: 900 });
  },

  assistNote: async ({
    action = 'draft',
    headline = '',
    category = '',
    blocks = [],
    prompt = '',
    screenshotDir,
    filenames = [],
  }) => {
    const images = filenames.length && screenshotDir ? await loadImages(screenshotDir, filenames) : [];
    const blockSummary = (Array.isArray(blocks) ? blocks : [])
      .map((b, i) => {
        if (b.type === 'points') return `${i + 1}. [POINTS] ${b.title ? `${b.title}: ` : ''}${(b.items || []).join('; ')}`;
        if (b.type === 'highlight') return `${i + 1}. [HIGHLIGHT:${b.tone || 'accent'}] ${b.title ? `${b.title}: ` : ''}${b.text || ''}`;
        if (b.type === 'heading') return `${i + 1}. [HEADLINE] ${b.text || ''}`;
        return `${i + 1}. [PARAGRAPH] ${b.text || ''}`;
      })
      .join('\n');

    const actionGuides = {
      draft: 'Draft a well-structured trading note with clear sub-headlines, concise paragraphs, actionable bullet points, and 1-2 key highlights.',
      points: 'Distill the content and/or screenshots into crisp bullet points and key highlight takeaways.',
      polish: 'Polish and reorganize the existing content into clear sub-headlines, clean paragraphs, structured bullet points, and highlights without losing meaning.',
      read_screenshots: 'Inspect the attached chart/order/research screenshots carefully and extract key levels, setup observations, bullet points, and highlights.',
      custom: prompt || 'Improve and expand this note with helpful structure, points, and highlights.',
    };

    const text =
      `Task: ${actionGuides[action] || actionGuides.draft}\n` +
      `Headline: ${headline || '(none yet — suggest a crisp headline)'}\n` +
      (category ? `Category: ${category}\n` : '') +
      (prompt && action !== 'custom' ? `User instruction: ${prompt}\n` : '') +
      (blockSummary ? `Existing note blocks:\n${blockSummary}\n` : '') +
      (images.length ? `Attached screenshots: ${images.length} image(s).\n` : '') +
      `\nWrite clearly (matching the note's language if non-English, or English trading terms). Return STRICT JSON ONLY (no markdown fences) matching this schema:\n` +
      `{\n` +
      `  "headline": string,\n` +
      `  "summary": string,\n` +
      `  "blocks": [\n` +
      `    { "type": "heading", "text": string },\n` +
      `    { "type": "paragraph", "text": string },\n` +
      `    { "type": "points", "title": string, "items": [string] },\n` +
      `    { "type": "highlight", "tone": "accent" | "win" | "warn" | "loss", "title": string, "text": string }\n` +
      `  ]\n` +
      `}`;

    const raw = await complete({
      system:
        'You are an intelligent trading journal notes assistant. Help the trader write crisp, structured research/strategy/psychology notes with headlines, paragraphs, bullet points, and key highlights. Always return valid JSON.',
      text,
      images,
      jsonMode: true,
      maxTokens: 2400,
    });
    const parsed = parseJsonObject(raw);
    if (Array.isArray(parsed.blocks) && parsed.blocks.length > 0) {
      return parsed;
    }
    const fallbackBlocks = parseRawNoteMarkdownToBlocks(raw);
    if (fallbackBlocks.length > 0) {
      return {
        headline: parsed.headline || headline,
        summary: parsed.summary || '',
        blocks: fallbackBlocks,
      };
    }
    if (parsed.summary) {
      return parsed;
    }
    throw createError('AI returned an empty or unreadable note structure. Please click Generate AI Notes again.', 502);
  },
};
