const express = require('express');
const Rate = require('../models/Rate');

const router = express.Router();
const PAIRS = {
  usdgel: { buy: 'usdBuy', sell: 'usdSell', min: 1, max: 5 },
  eurgel: { buy: 'eurBuy', sell: 'eurSell', min: 1, max: 6 },
  gbpgel: { buy: 'gbpBuy', sell: 'gbpSell', min: 1, max: 8 },
  rubgel: { buy: 'rubBuy', sell: 'rubSell', min: 0.005, max: 0.2 },
  trygel: { buy: 'tryBuy', sell: 'trySell', min: 0.005, max: 0.5 }
};

function boundedDays(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return 30;
  return Math.min(Math.max(Math.round(parsed), 1), 365);
}

router.get('/:pair', async (req, res) => {
  const pair = String(req.params.pair || '').toLowerCase().replace(/[^a-z]/g, '');
  const config = PAIRS[pair];
  if (!config) {
    return res.status(404).json({ error: 'Unsupported pair', supported: Object.keys(PAIRS) });
  }

  const days = boundedDays(req.query.days);
  const from = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const unit = days <= 7 ? 'hour' : days <= 90 ? 'day' : 'week';

  try {
    const aggregateBy = aggregationUnit => Rate.aggregate([
      {
        $match: {
          createdAt: { $gte: from },
          [config.buy]: { $gt: config.min, $lt: config.max },
          [config.sell]: { $gt: config.min, $lt: config.max }
        }
      },
      {
        $match: {
          $expr: { $gt: [`$${config.sell}`, `$${config.buy}`] }
        }
      },
      {
        $group: {
          _id: {
            $dateTrunc: {
              date: '$createdAt',
              unit: aggregationUnit,
              timezone: 'Asia/Tbilisi'
            }
          },
          buy: { $avg: `$${config.buy}` },
          sell: { $avg: `$${config.sell}` },
          companies: { $addToSet: '$company' }
        }
      },
      { $sort: { _id: 1 } },
      {
        $project: {
          _id: 0,
          timestamp: '$_id',
          buy: { $round: ['$buy', 6] },
          sell: { $round: ['$sell', 6] },
          spread: { $round: [{ $subtract: ['$sell', '$buy'] }, 6] },
          companyCount: { $size: '$companies' }
        }
      }
    ]);

    let interval = unit;
    let points = await aggregateBy(unit);

    // A new site may not yet have enough calendar days for a daily/weekly
    // series. Preserve the real requested-range data, but use hourly buckets
    // until at least two coarse-grained points exist so the chart remains useful.
    if (points.length < 2 && unit !== 'hour') {
      points = await aggregateBy('hour');
      interval = 'hour';
    }

    res.set('Cache-Control', 'public, max-age=300, stale-while-revalidate=600');
    res.json({
      pair: pair.toUpperCase(),
      rateType: 'market',
      timezone: 'Asia/Tbilisi',
      from: from.toISOString(),
      days,
      interval,
      count: points.length,
      points
    });
  } catch (error) {
    console.error(`Pair history error (${pair}):`, error);
    res.status(500).json({ error: 'Pair history is unavailable' });
  }
});

module.exports = router;
