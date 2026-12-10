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

async function viaOllama({ system, text, image, messages, maxTokens }) {
  const base = process.env.OLLAMA_URL || 'http://localhost:11434';
  const model = process.env.OLLAMA_MODEL || 'gemma3:4b';
  const chatMessages = messages
    ? messages.map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content }))
    : [{ role: 'user', content: text, ...(image ? { images: [image.base64] } : {}) }];
  let res;
  try {
    res = await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        stream: false,
        options: { num_predict: maxTokens },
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

async function viaGemini({ system, text, image, messages, maxTokens, useSearch = false, temperature }) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw createError('GEMINI_API_KEY is missing in server/.env', 400);
  const model = process.env.GEMINI_MODEL || 'gemini-flash-latest';
  const contents = messages
    ? messages.map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
      }))
    : [
        {
          role: 'user',
          parts: [
            ...(image ? [{ inline_data: { mime_type: image.mediaType, data: image.base64 } }] : []),
            { text },
          ],
        },
      ];
  const generationConfig = { maxOutputTokens: maxTokens };
  if (temperature !== undefined) generationConfig.temperature = temperature;
  const body = {
    systemInstruction: { parts: [{ text: system }] },
    contents,
    generationConfig,
  };
  if (useSearch) body.tools = [{ google_search: {} }];
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify(body),
    }
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw createError(`Gemini error: ${data.error?.message || res.status}`, 502);
  return (data.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('\n');
}

let claudeClient;
async function viaClaude({ system, text, image, messages, maxTokens }) {
  if (!process.env.ANTHROPIC_API_KEY) throw createError('ANTHROPIC_API_KEY is missing in server/.env', 400);
  if (!claudeClient) {
    const { default: Anthropic } = await import('@anthropic-ai/sdk');
    claudeClient = new Anthropic();
  }
  const formattedMessages = messages
    ? messages.map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content }))
    : [
        {
          role: 'user',
          content: [
            ...(image
              ? [{ type: 'image', source: { type: 'base64', media_type: image.mediaType, data: image.base64 } }]
              : []),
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
      const fallbackOut = (await viaGemini({ system, ...args })).trim();
      if (fallbackOut) return fallbackOut;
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

export const aiService = {
  analyzeTrade: async (trade, screenshotDir) => {
    const image = await loadImage(screenshotDir, trade.screenshot_path);
    const text =
      `Review this trade.\n\n${describeTrade(trade)}\n\n` +
      `Respond in Markdown with these sections:\n` +
      `## Chart read\nStructure, trend, key levels and anything notable in the screenshot${image ? '' : ' (no screenshot was provided, so skip this)'}.\n` +
      `## Entry, stop and target\nWas the entry well placed? Was the stop logical? What was the risk-to-reward?\n` +
      `## Reason vs. reality\nDoes the trader's stated reason hold up against the chart and the result?\n` +
      `## What decided the outcome\nSeparate good process from luck. A winning trade can be a bad trade and vice versa.\n` +
      `## Lessons\nTwo or three concrete takeaways, and one thing to do differently next time.`;
    return complete({ text, image, maxTokens: 1500 });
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

  chatWithCoach: async ({ messages, summaryText, trades }) => {
    const recentTradesText = trades.length
      ? trades
          .map(
            (t, i) =>
              `[${i + 1}] ${t.traded_at} | ${t.symbol} ${t.direction} | P&L: ${t.pnl ?? 'open'} (${t.result}) | Setup: ${t.setup || '-'} | Emotions: ${t.emotions || '-'}${t.reason ? ` | Reason: ${t.reason}` : ''}${t.outcome_notes ? ` | Outcome: ${t.outcome_notes}` : ''}`
          )
          .join('\n')
      : 'No trades logged yet.';

    const system =
      `${COACH}\n\n` +
      `You are answering the trader's questions inside their Trading Journal Dashboard chatbot.\n` +
      `Be concise, practical, and use Markdown formatting (bullet points, bold numbers) when helpful.\n` +
      `Ground every claim about their performance in the actual journal data below. Never invent trades or numbers.\n\n` +
      `=== JOURNAL SUMMARY ===\n${summaryText}\n\n` +
      `=== RECENT TRADES (up to 30 most recent) ===\n${recentTradesText}`;

    const cleanMessages = messages
      .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
      .slice(-16)
      .map((m) => ({ role: m.role, content: m.content.trim() }));

    return complete({ system, messages: cleanMessages, maxTokens: 1200 });
  },

  extractTradeFromScreenshot: async (screenshotDir, filename, plan = null) => {
    const image = await loadImage(screenshotDir, filename);
    if (!image) throw createError('No screenshot provided for extraction.', 400);

    const planNote = plan
      ? `\nTrader Capital Plan context: Initial Capital=${plan.initial_capital}, Capital per trade=${plan.capital_per_trade}, Max Risk per trade=${plan.risk_per_trade} (${plan.risk_percent}%), Default Risk:Reward=1:${plan.risk_reward_ratio}.`
      : '';

    const text =
      `Inspect this trading chart or broker order screenshot (Indian NSE/BSE stocks like TradingView/Zerodha/Groww/Upstox).${planNote}\n` +
      `Note: Entry Price, Exit Price, Stop Loss, Target Price, and Quantity are entered manually by the trader — DO NOT include or guess them.\n` +
      `Extract the contextual chart fields from the screenshot (stock symbol, exchange, segment, direction, timeframe, technical setup, emotions/discipline note, chart reasoning, and outcome notes).\n` +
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
      image,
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
};
