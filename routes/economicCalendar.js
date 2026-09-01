const express = require('express');
const { fetchEconomicCalendar } = require('../services/economicCalendar');

const router = express.Router();

router.get('/', async (req, res) => {
  try {
    const days = Number(req.query.days || 14);
    const payload = await fetchEconomicCalendar({
      days,
      countries: req.query.countries,
      from: req.query.from,
      to: req.query.to,
      force: ['1', 'true', 'yes'].includes(String(req.query.force || '').toLowerCase())
    });
    res.json(payload);
  } catch (error) {
    console.error('Economic calendar fetch failed:', error.message);
    res.status(error.status || 502).json({
      message: error.message || 'ეკონომიკური კალენდრის წამოღება ვერ მოხერხდა',
      events: []
    });
  }
});

module.exports = router;
