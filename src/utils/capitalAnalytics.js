const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const round1 = (n) => Math.round((Number(n) || 0) * 10) / 10;

export function computeTradeDerived(t) {
  const entry = t.entry_price !== null && t.entry_price !== undefined ? Number(t.entry_price) : null;
  const exit = t.exit_price !== null && t.exit_price !== undefined ? Number(t.exit_price) : null;
  const sl = t.stop_loss !== null && t.stop_loss !== undefined ? Number(t.stop_loss) : null;
  const tp = t.take_profit !== null && t.take_profit !== undefined ? Number(t.take_profit) : null;
  const qty = t.position_size !== null && t.position_size !== undefined ? Number(t.position_size) : null;

  const invested =
    t.invested_amount !== null && t.invested_amount !== undefined
      ? round2(t.invested_amount)
      : entry !== null && qty !== null
      ? round2(entry * qty)
      : null;

  const risk =
    t.risk_amount !== null && t.risk_amount !== undefined
      ? round2(t.risk_amount)
      : entry !== null && sl !== null && qty !== null
      ? round2(Math.abs(entry - sl) * qty)
      : null;

  let rr = t.risk_reward_ratio || null;
  if (!rr && entry !== null && sl !== null && tp !== null && Math.abs(entry - sl) > 0) {
    const ratio = round2(Math.abs(tp - entry) / Math.abs(entry - sl));
    rr = `1:${ratio}`;
  } else if (!rr && t.result !== 'open' && risk && risk > 0 && t.pnl !== null && t.pnl !== undefined) {
    rr = `1:${round2(Number(t.pnl) / risk)}`;
  }

  return { entry, exit, sl, tp, qty, invested, risk, rr };
}

const approxEqual = (a, b) => {
  if ((a === null || a === undefined) && (b === null || b === undefined)) return true;
  if (a === null || a === undefined || b === null || b === undefined) return false;
  return Math.abs(Number(a) - Number(b)) < 1e-4;
};

export function recalculateUserLedger({ plan, trades = [] }) {
  const initialCapital = Number(plan?.initial_capital ?? 100000);
  let realizedPnl = 0;
  let deployedCapital = 0;

  const patches = [];
  const recalculated = [];

  for (const t of trades) {
    const entry = t.entry_price !== null && t.entry_price !== undefined ? Number(t.entry_price) : null;
    const exit = t.exit_price !== null && t.exit_price !== undefined ? Number(t.exit_price) : null;
    const sl = t.stop_loss !== null && t.stop_loss !== undefined ? Number(t.stop_loss) : null;
    const tp = t.take_profit !== null && t.take_profit !== undefined ? Number(t.take_profit) : null;
    const qty = t.position_size !== null && t.position_size !== undefined ? Number(t.position_size) : null;
    const brokerage = t.brokerage !== null && t.brokerage !== undefined ? Number(t.brokerage) : 0;

    const nextInvested =
      entry !== null && qty !== null && qty > 0
        ? round2(entry * qty)
        : t.invested_amount !== null && t.invested_amount !== undefined
        ? round2(t.invested_amount)
        : null;

    let nextRisk =
      t.risk_amount !== null && t.risk_amount !== undefined ? round2(t.risk_amount) : null;
    if (entry !== null && sl !== null && qty !== null && qty > 0) {
      const inProfit =
        t.result === 'open' && (t.direction === 'short' ? sl <= entry : sl >= entry);
      nextRisk = inProfit ? 0 : round2(Math.abs(entry - sl) * qty);
    }

    let nextPnl = t.pnl !== null && t.pnl !== undefined ? round2(t.pnl) : null;
    let nextResult = t.result || 'open';
    if (nextResult !== 'open' && entry !== null && exit !== null && qty !== null && qty > 0) {
      const diff = t.direction === 'short' ? entry - exit : exit - entry;
      nextPnl = round2(diff * qty);
      nextResult = nextPnl > 0 ? 'win' : nextPnl < 0 ? 'loss' : 'breakeven';
    } else if (nextResult === 'open') {
      nextPnl = null;
    }

    let nextRr = t.risk_reward_ratio || null;
    if (entry !== null && sl !== null && tp !== null && Math.abs(entry - sl) > 0) {
      nextRr = `1:${round2(Math.abs(tp - entry) / Math.abs(entry - sl))}`;
    } else if (nextResult !== 'open' && nextRisk && nextRisk > 0 && nextPnl !== null) {
      nextRr = `1:${round2(nextPnl / nextRisk)}`;
    }

    if (nextResult === 'open') {
      deployedCapital = round2(deployedCapital + (nextInvested || 0));
    } else {
      const netPnl = round2(Number(nextPnl || 0) - brokerage);
      realizedPnl = round2(realizedPnl + netPnl);
    }

    const nextBalance = round2(initialCapital + realizedPnl - deployedCapital);

    const data = {};
    if (!approxEqual(t.invested_amount, nextInvested)) data.invested_amount = nextInvested;
    if (!approxEqual(t.risk_amount, nextRisk)) data.risk_amount = nextRisk;
    if ((t.risk_reward_ratio || null) !== nextRr) data.risk_reward_ratio = nextRr;
    if (!approxEqual(t.pnl, nextPnl)) data.pnl = nextPnl;
    if (t.result !== nextResult) data.result = nextResult;
    if (!approxEqual(t.balance_amount, nextBalance)) data.balance_amount = nextBalance;

    if (Object.keys(data).length > 0) {
      patches.push({ id: t.id, data });
    }

    recalculated.push({
      ...t,
      invested_amount: nextInvested,
      risk_amount: nextRisk,
      risk_reward_ratio: nextRr,
      pnl: nextPnl,
      result: nextResult,
      balance_amount: nextBalance,
    });
  }

  return { patches, trades: recalculated };
}

export function buildCapitalAnalytics({ plan, trades = [] }) {
  const initialCapital = Number(plan?.initial_capital ?? 100000);
  const riskPercent = Number(plan?.risk_percent ?? 1);
  const rrTarget = Number(plan?.risk_reward_ratio ?? 2);
  const maxTrades = Math.max(1, Number(plan?.max_trades ?? 5));

  const riskPerTrade = round2(initialCapital * (riskPercent / 100));
  const rewardPerTrade = round2(riskPerTrade * rrTarget);
  const capitalPerTrade = round2(initialCapital / maxTrades);
  const totalRiskExposure = round2(riskPerTrade * maxTrades);
  const totalRiskPercent = round2(riskPercent * maxTrades);
  const breakevenWinRate = round1((1 / (1 + rrTarget)) * 100);

  let realizedPnl = 0;
  let totalBrokerage = 0;
  let deployedCapital = 0;
  let openRisk = 0;
  let winSum = 0;
  let winCount = 0;
  let lossSum = 0;
  let lossCount = 0;

  const openTrades = [];
  const ledger = [];
  const capitalCurve = [{ label: 'Initial', date: null, equity: round2(initialCapital), pnl: 0 }];

  let tradeIndex = 0;
  for (const t of trades) {
    tradeIndex += 1;
    const d = computeTradeDerived(t);
    const brokerage = t.brokerage !== null && t.brokerage !== undefined ? Number(t.brokerage) : 0;
    totalBrokerage = round2(totalBrokerage + brokerage);

    if (t.result === 'open') {
      deployedCapital = round2(deployedCapital + (d.invested || 0));
      openRisk = round2(openRisk + (d.risk ?? riskPerTrade));
      openTrades.push({
        id: t.id,
        exchange: t.exchange || 'NSE',
        symbol: t.symbol,
        direction: t.direction,
        traded_at: t.traded_at,
        quantity: d.qty,
        invested_amount: d.invested,
        risk_amount: d.risk ?? riskPerTrade,
        risk_reward_ratio: d.rr || `1:${rrTarget}`,
      });
    } else {
      const pnl = Number(t.pnl || 0);
      const netPnl = round2(pnl - brokerage);
      realizedPnl = round2(realizedPnl + netPnl);
      if (t.result === 'win') {
        winCount += 1;
        winSum += pnl;
      } else if (t.result === 'loss') {
        lossCount += 1;
        lossSum += Math.abs(pnl);
      }
      capitalCurve.push({
        id: t.id,
        symbol: t.symbol,
        label: String(t.traded_at).slice(0, 10),
        date: String(t.traded_at).slice(0, 10),
        equity: round2(initialCapital + realizedPnl),
        pnl: netPnl,
      });
    }

    const computedBalance = round2(initialCapital + realizedPnl - deployedCapital);
    ledger.push({
      id: t.id,
      trade_number: tradeIndex,
      exchange: t.exchange || 'NSE',
      symbol: t.symbol,
      segment: t.segment || null,
      direction: t.direction,
      timeframe: t.timeframe || null,
      traded_at: t.traded_at,
      sell_at: t.sell_at || null,
      entry_price: d.entry,
      exit_price: d.exit,
      stop_loss: d.sl,
      take_profit: d.tp,
      quantity: d.qty,
      invested_amount: d.invested,
      risk_amount: d.risk,
      target_amount: d.risk !== null ? round2(d.risk * rrTarget) : null,
      risk_reward_ratio: d.rr,
      brokerage: brokerage || null,
      pnl: t.pnl,
      result: t.result,
      setup: t.setup || null,
      screenshot_path: t.screenshot_path || null,
      screenshots: t.screenshots || (t.screenshot_path ? [t.screenshot_path] : []),
      analyzed: Boolean(t.ai_analysis),
      balance_amount:
        t.balance_amount !== null && t.balance_amount !== undefined
          ? round2(t.balance_amount)
          : computedBalance,
    });
  }

  const currentEquity = round2(initialCapital + realizedPnl);
  const availableBalance = round2(currentEquity - deployedCapital);

  const slots = [];
  for (let i = 1; i <= maxTrades; i += 1) {
    const cumAllocated = round2(capitalPerTrade * i);
    slots.push({
      slot: i,
      allocated_capital: capitalPerTrade,
      max_risk: riskPerTrade,
      target_reward: rewardPerTrade,
      cumulative_allocated: cumAllocated,
      remaining_balance: round2(Math.max(0, initialCapital - cumAllocated)),
      active_trade: openTrades[i - 1] || null,
    });
  }

  const actualAvgWin = winCount ? round2(winSum / winCount) : 0;
  const actualAvgLoss = lossCount ? round2(lossSum / lossCount) : 0;
  const actualRr = actualAvgLoss > 0 ? round2(actualAvgWin / actualAvgLoss) : null;

  return {
    plan: {
      initial_capital: round2(initialCapital),
      risk_percent: round2(riskPercent),
      risk_reward_ratio: round2(rrTarget),
      max_trades: maxTrades,
      currency: plan?.currency || '₹',
      risk_per_trade: riskPerTrade,
      reward_per_trade: rewardPerTrade,
      capital_per_trade: capitalPerTrade,
      total_risk_exposure: totalRiskExposure,
      total_risk_percent: totalRiskPercent,
      breakeven_win_rate: breakevenWinRate,
    },
    summary: {
      current_equity: currentEquity,
      realized_pnl: realizedPnl,
      total_brokerage: totalBrokerage,
      deployed_capital: deployedCapital,
      available_balance: availableBalance,
      open_risk: openRisk,
      slots_used: openTrades.length,
      slots_remaining: Math.max(0, maxTrades - openTrades.length),
      actual_avg_win: actualAvgWin,
      actual_avg_loss: actualAvgLoss,
      actual_rr: actualRr,
    },
    slots,
    capitalCurve,
    ledger: [...ledger].reverse(),
  };
}
