const express = require('express');
const router = express.Router();
const UserDashboard = require('../models/UserDashboard');
const { verifyToken } = require('../middleware/auth');

const SLOT_KEYS = [
    'company-usd',
    'company-eur',
    'company-gbp',
    'company-rub',
    'company-try',
    'market',
    'official',
    'forex',
    'crypto',
    'asset'
];

const DEFAULT_FILTERS = SLOT_KEYS.reduce((filters, key) => {
    filters[key] = key === 'company-usd';
    return filters;
}, {});

const DEFAULT_ITEMS = SLOT_KEYS.reduce((items, key) => {
    items[key] = [];
    return items;
}, {});

function normalizeWatchlistItems(items = []) {
    if (!Array.isArray(items)) return [];

    return items
        .map(item => ({
            id: String(item.id || '').trim(),
            category: String(item.category || '').trim(),
            kind: String(item.kind || '').trim(),
            title: String(item.title || '').trim(),
            subtitle: String(item.subtitle || '').trim(),
            logo: String(item.logo || '').trim(),
            value: String(item.value || '').trim(),
            buy: String(item.buy || '').trim(),
            sell: String(item.sell || '').trim(),
            spread: String(item.spread || '').trim(),
            updatedAtText: String(item.updatedAtText || '').trim(),
            change: String(item.change || '').trim(),
            changeClass: String(item.changeClass || '').trim(),
            search: String(item.search || '').trim()
        }))
        .filter(item => item.id && item.category && item.title)
        .slice(0, 120);
}

function normalizeDashboardPayload(body = {}) {
    const filters = {};
    const items = {};
    const order = Array.isArray(body.order)
        ? body.order.map(value => String(value)).filter(value => SLOT_KEYS.includes(value)).slice(0, SLOT_KEYS.length)
        : [];

    SLOT_KEYS.forEach(key => {
        filters[key] = body.filters && typeof body.filters[key] === 'boolean'
            ? body.filters[key]
            : DEFAULT_FILTERS[key];

        items[key] = Array.isArray(body.items && body.items[key])
            ? body.items[key].map(value => String(value)).filter(Boolean).slice(0, 80)
            : [];
    });

    if (!Object.values(filters).some(Boolean)) filters['company-usd'] = true;

    return { filters, items, order };
}

router.get('/', verifyToken, async (req, res) => {
    try {
        const dashboard = await UserDashboard.findOne({ userId: req.user.userId });
        if (!dashboard) {
            return res.json({
                filters: DEFAULT_FILTERS,
                items: DEFAULT_ITEMS,
                order: SLOT_KEYS,
                watchlist: []
            });
        }

        res.json({
            filters: { ...DEFAULT_FILTERS, ...(dashboard.filters || {}) },
            items: { ...DEFAULT_ITEMS, ...(dashboard.items || {}) },
            order: Array.isArray(dashboard.order) && dashboard.order.length ? dashboard.order : SLOT_KEYS,
            watchlist: normalizeWatchlistItems(dashboard.watchlist || []),
            updatedAt: dashboard.updatedAt
        });
    } catch (error) {
        console.error('დეშბორდის წამოღების შეცდომა:', error);
        res.status(500).json({ message: 'დეშბორდის წამოღება ვერ მოხერხდა' });
    }
});

router.put('/', verifyToken, async (req, res) => {
    try {
        const payload = normalizeDashboardPayload(req.body);
        const dashboard = await UserDashboard.findOneAndUpdate(
            { userId: req.user.userId },
            { userId: req.user.userId, ...payload },
            { new: true, upsert: true, setDefaultsOnInsert: true }
        );

        res.json({
            message: 'დეშბორდი შენახულია',
            dashboard: {
                filters: dashboard.filters,
                items: dashboard.items,
                order: dashboard.order,
                updatedAt: dashboard.updatedAt
            }
        });
    } catch (error) {
        console.error('დეშბორდის შენახვის შეცდომა:', error);
        res.status(500).json({ message: 'დეშბორდის შენახვა ვერ მოხერხდა' });
    }
});

router.put('/watchlist', verifyToken, async (req, res) => {
    try {
        const watchlist = normalizeWatchlistItems(req.body && req.body.watchlist);
        const dashboard = await UserDashboard.findOneAndUpdate(
            { userId: req.user.userId },
            { userId: req.user.userId, watchlist },
            { new: true, upsert: true, setDefaultsOnInsert: true }
        );

        res.json({
            message: 'Watchlist შენახულია',
            watchlist: normalizeWatchlistItems(dashboard.watchlist || []),
            updatedAt: dashboard.updatedAt
        });
    } catch (error) {
        console.error('Watchlist-ის შენახვის შეცდომა:', error);
        res.status(500).json({ message: 'Watchlist-ის შენახვა ვერ მოხერხდა' });
    }
});

module.exports = router;
