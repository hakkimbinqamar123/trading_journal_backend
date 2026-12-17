const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

function aggregateBy(closed, getKey) {
  const map = new Map();
  for (const t of closed) {
    const key = getKey(t);
    if (!map.has(key)) {
      map.set(key, { key, total: 0, wins: 0, losses: 0, breakevens: 0, total_pnl: 0 });
    }
    const g = map.get(key);
    g.total += 1;
    if (t.result === 'win') g.wins += 1;
    else if (t.result === 'loss') g.losses += 1;
    else g.breakevens += 1;
    g.total_pnl += Number(t.pnl || 0);
  }
  return [...map.values()]
    .map((g) => {
      const decisive = g.wins + g.losses;
      return {
        ...g,
        total_pnl: round2(g.total_pnl),
        avg_pnl: round2(g.total_pnl / g.total),
        win_rate: decisive ? Math.round((g.wins / decisive) * 1000) / 10 : null,
      };
    })
    .sort((a, b) => b.total_pnl - a.total_pnl);
}

export function buildDashboardAnalytics(rows) {
  const closed = rows.filter((t) => t.result !== 'open');
  const openTrades = rows.filter((t) => t.result === 'open');

  let wins = 0;
  let losses = 0;
  let breakevens = 0;
  let grossProfit = 0;
  let grossLoss = 0;
  let winSum = 0;
  let lossSum = 0;
  let running = 0;
  let peak = 0;
  let maxDrawdown = 0;

  let bestTrade = null;
  let worstTrade = null;

  let currentStreakType = 'none';
  let currentStreakCount = 0;
  let bestWinStreak = 0;
  let worstLossStreak = 0;
  let runningWinStreak = 0;
  let runningLossStreak = 0;

  const equityCurve = [];
  const dailyMap = new Map();
  const monthlyMap = new Map();

  for (const t of closed) {
    const pnl = Number(t.pnl || 0);
    if (t.result === 'win') {
      wins += 1;
      winSum += pnl;
      runningWinStreak += 1;
      runningLossStreak = 0;
      bestWinStreak = Math.max(bestWinStreak, runningWinStreak);
      currentStreakType = 'win';
      currentStreakCount = runningWinStreak;
    } else if (t.result === 'loss') {
      losses += 1;
      lossSum += pnl;
      runningLossStreak += 1;
      runningWinStreak = 0;
      worstLossStreak = Math.max(worstLossStreak, runningLossStreak);
      currentStreakType = 'loss';
      currentStreakCount = runningLossStreak;
    } else {
      breakevens += 1;
      runningWinStreak = 0;
      runningLossStreak = 0;
      currentStreakType = 'none';
      currentStreakCount = 0;
    }

    if (pnl > 0) grossProfit += pnl;
    else if (pnl < 0) grossLoss += Math.abs(pnl);

    if (!bestTrade || pnl > bestTrade.pnl) {
      bestTrade = { id: t.id, symbol: t.symbol, pnl: round2(pnl), traded_at: t.traded_at };
    }
    if (!worstTrade || pnl < worstTrade.pnl) {
      worstTrade = { id: t.id, symbol: t.symbol, pnl: round2(pnl), traded_at: t.traded_at };
    }

    running = round2(running + pnl);
    peak = Math.max(peak, running);
    const drawdown = round2(peak - running);
    maxDrawdown = Math.max(maxDrawdown, drawdown);

    const date = String(t.traded_at).slice(0, 10);
    const month = date.slice(0, 7);

    equityCurve.push({
      id: t.id,
      symbol: t.symbol,
      direction: t.direction,
      traded_at: t.traded_at,
      date,
      pnl: round2(pnl),
      cumulative_pnl: running,
      drawdown,
      setup: t.setup || null,
      result: t.result,
    });

    if (!dailyMap.has(date)) dailyMap.set(date, { date, pnl: 0, trades: 0, wins: 0, losses: 0 });
    const d = dailyMap.get(date);
    d.pnl = round2(d.pnl + pnl);
    d.trades += 1;
    if (t.result === 'win') d.wins += 1;
    if (t.result === 'loss') d.losses += 1;

    if (!monthlyMap.has(month)) monthlyMap.set(month, { month, pnl: 0, trades: 0, wins: 0, losses: 0 });
    const m = monthlyMap.get(month);
    m.pnl = round2(m.pnl + pnl);
    m.trades += 1;
    if (t.result === 'win') m.wins += 1;
    if (t.result === 'loss') m.losses += 1;
  }

  const totalPnl = round2(running);
  const decisive = wins + losses;
  const winRate = decisive ? Math.round((wins / decisive) * 1000) / 10 : null;
  const profitFactor = grossLoss > 0 ? round2(grossProfit / grossLoss) : null;
  const avgWin = wins ? round2(winSum / wins) : null;
  const avgLoss = losses ? round2(lossSum / losses) : null;
  const expectancy = closed.length ? round2(totalPnl / closed.length) : null;

  const overall = {
    total_trades: rows.length,
    closed_trades: closed.length,
    open_trades: openTrades.length,
    wins,
    losses,
    breakevens,
    win_rate: winRate,
    total_pnl: totalPnl,
    gross_profit: round2(grossProfit),
    gross_loss: round2(grossLoss),
    profit_factor: profitFactor,
    avg_win: avgWin,
    avg_loss: avgLoss,
    expectancy,
    max_drawn_profit: round2(peak),
    max_drawdown: round2(maxDrawdown),
    best_trade: bestTrade,
    worst_trade: worstTrade,
    current_streak: { type: currentStreakType, count: currentStreakCount },
    best_win_streak: bestWinStreak,
    worst_loss_streak: worstLossStreak,
  };

  return {
    overall,
    equityCurve,
    dailyPnl: [...dailyMap.values()],
    monthlyPnl: [...monthlyMap.values()],
    bySetup: aggregateBy(closed, (t) => t.setup?.trim() || '(none)').map(({ key, ...rest }) => ({ setup: key, ...rest })),
    bySymbol: aggregateBy(closed, (t) => t.symbol).map(({ key, ...rest }) => ({ symbol: key, ...rest })),
    byDirection: aggregateBy(closed, (t) => t.direction).map(({ key, ...rest }) => ({ direction: key, ...rest })),
    byEmotion: aggregateBy(closed, (t) => t.emotions?.trim() || '(not logged)').map(({ key, ...rest }) => ({ emotion: key, ...rest })),
    recentTrades: [...rows]
      .reverse()
      .slice(0, 12)
      .map((t) => ({
        id: t.id,
        symbol: t.symbol,
        direction: t.direction,
        timeframe: t.timeframe,
        traded_at: t.traded_at,
        pnl: t.pnl,
        result: t.result,
        setup: t.setup,
        screenshot_path: t.screenshot_path,
        screenshots: t.screenshots || (t.screenshot_path ? [t.screenshot_path] : []),
        analyzed: Boolean(t.ai_analysis),
      })),
    openTrades: [...openTrades]
      .reverse()
      .map((t) => ({
        id: t.id,
        exchange: t.exchange || 'NSE',
        symbol: t.symbol,
        direction: t.direction,
        timeframe: t.timeframe,
        traded_at: t.traded_at,
        entry_price: t.entry_price,
        stop_loss: t.stop_loss,
        take_profit: t.take_profit,
        position_size: t.position_size,
        invested_amount: t.invested_amount,
        risk_amount: t.risk_amount,
        setup: t.setup,
      })),
  };
}

export function formatSummaryForAI(analytics) {
  const o = analytics.overall;
  const lines = [
    `Total trades: ${o.total_trades} (${o.closed_trades} closed, ${o.open_trades} open)`,
    `Record: ${o.wins}W / ${o.losses}L / ${o.breakevens}BE | Win rate: ${o.win_rate === null ? 'N/A' : `${o.win_rate}%`}`,
    `Net P&L: ${o.total_pnl} | Gross profit: +${o.gross_profit} | Gross loss: -${o.gross_loss}`,
    `Max drawn profit: ${o.max_drawn_profit ?? 0} | Max drawdown: ${o.max_drawdown} | Expectancy per trade: ${o.expectancy ?? 'N/A'}`,
    `Avg win: ${o.avg_win ?? 'N/A'} | Avg loss: ${o.avg_loss ?? 'N/A'}`,
    `Current streak: ${o.current_streak.count} ${o.current_streak.type} | Best win streak: ${o.best_win_streak} | Worst loss streak: ${o.worst_loss_streak}`,
  ];
  if (o.best_trade) lines.push(`Best trade: ${o.best_trade.symbol} (${o.best_trade.pnl}) on ${o.best_trade.traded_at}`);
  if (o.worst_trade) lines.push(`Worst trade: ${o.worst_trade.symbol} (${o.worst_trade.pnl}) on ${o.worst_trade.traded_at}`);
  if (analytics.bySetup.length) {
    lines.push('By setup: ' + analytics.bySetup.slice(0, 8).map((s) => `${s.setup}: ${s.total} trades, ${s.win_rate ?? 0}% WR, P&L ${s.total_pnl}`).join(' | '));
  }
  if (analytics.bySymbol.length) {
    lines.push('By symbol: ' + analytics.bySymbol.slice(0, 8).map((s) => `${s.symbol}: ${s.total} trades, ${s.win_rate ?? 0}% WR, P&L ${s.total_pnl}`).join(' | '));
  }
  if (analytics.byDirection.length) {
    lines.push('By direction: ' + analytics.byDirection.map((d) => `${d.direction}: ${d.total} trades, ${d.win_rate ?? 0}% WR, P&L ${d.total_pnl}`).join(' | '));
  }
  if (analytics.byEmotion.length) {
    lines.push('By emotion: ' + analytics.byEmotion.slice(0, 6).map((e) => `${e.emotion}: ${e.total} trades, ${e.win_rate ?? 0}% WR, P&L ${e.total_pnl}`).join(' | '));
  }
  return lines.join('\n');
}
