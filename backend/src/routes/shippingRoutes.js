
const express = require('express');
const router = express.Router();

const shippingController = require('../controllers/shippingController');
const authMiddleware = require('../middlewares/authMiddleware');
const cartAuthMiddleware = require('../middlewares/cartAuthMiddleware');

// Existing checkout shipping quote
router.post('/quote', cartAuthMiddleware, shippingController.quoteForCheckout);

// Existing admin shipping routes
router.post('/admin/:orderId/create', authMiddleware, shippingController.createShipment);

router.post('/admin/:orderId/calculate', authMiddleware, shippingController.calculateShippingByOrder);

router.get('/admin/track/:tracking', authMiddleware, shippingController.getShipment);

router.get('/admin/by-order/:orderId', authMiddleware, shippingController.listByOrder);

// Innofulfill shipping label (PDF)
router.get('/admin/:orderId/label', authMiddleware, shippingController.downloadShippingLabel);

// Webhook routes
router.get('/webhook', (req, res) => {
    res.status(200).json({ ok: true });
});

router.post('/webhook', shippingController.webhook);


// Innofulfill rate calculation test
router.post('/innofulfill/test-rate', async (req, res) => {
    try {
        const { requestInnofulfill } = require('../services/innofulfillService');

        const result = await requestInnofulfill(
            'POST',
            '/gateway/ure/api/external/rate-calculation/calculate/v2',
            req.body
        );

        res.status(200).json(result);

    } catch (error) {
        console.error('Innofulfill Rate Test Error:', error.message);

        res.status(500).json({
            success: false,
            message: error.message
        });
    }
});




module.exports = router;
