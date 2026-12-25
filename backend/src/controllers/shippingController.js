const {
  calculateEcommRates,
  createInnofulfillOrder,
  trackInnofulfillShipmentByAwb,
  getInnofulfillOrderDetails,
  generateInnofulfillShippingLabel,
  buildInnofulfillCreateOrderPayload,
  extractInnofulfillCreateOrderResult,
  mapInnofulfillStatusToShipmentStatus,
} = require('../services/innofulfillService');
const { Cart, CartItem, Product, OrderItem } = require('../models');

const { Shipment, Order, User, Wholesaler } = require('../models');

const parseShipmentLastEvent = (shipment) => {
  try {
    return shipment?.last_event ? JSON.parse(shipment.last_event) : {};
  } catch (error) {
    return {};
  }
};

const parseLocalOrderIdFromReference = (referenceValue) => {
  const raw = String(referenceValue || '').trim();
  const match = raw.match(/^ORDER-(\d+)$/i);
  if (!match) return null;
  return Number(match[1]);
};

const syncOrderStatusFromShipment = async (shipment) => {
  const order = await Order.findByPk(shipment.order_id);
  if (!order) return;

  if (shipment.status === 'delivered') order.status = 'delivered';
  else if (shipment.status === 'cancelled') order.status = 'cancelled';
  else if (order.status !== 'shipped' && order.status !== 'delivered') order.status = 'shipped';

  await order.save();
};

const refreshInnofulfillShipmentState = async (shipment) => {
  const lastEvent = parseShipmentLastEvent(shipment);
  const trackingData = await trackInnofulfillShipmentByAwb(shipment.tracking_number);
  const orderIdentifier =
    lastEvent?.courier_order_id ||
    trackingData?.orderInformation?.orderId ||
    null;
  const orderDetails = orderIdentifier
    ? await getInnofulfillOrderDetails(orderIdentifier)
    : null;

  const trackingStatuses = Array.isArray(trackingData?.statuses) ? trackingData.statuses : [];
  const latestTrackingStatus = trackingStatuses.length > 0 ? trackingStatuses[trackingStatuses.length - 1] : null;
  const orderData = orderDetails?.data || null;
  const firstShipment = Array.isArray(orderData?.shipments) ? orderData.shipments[0] || null : null;
  const mappedStatus = mapInnofulfillStatusToShipmentStatus(
    latestTrackingStatus?.status ||
    latestTrackingStatus?.provider_status ||
    firstShipment?.shipmentStatus ||
    orderData?.orderStatus ||
    trackingData?.orderInformation?.currentShipmentPhase
  );

  shipment.status = mappedStatus;
  shipment.last_event = JSON.stringify({
    action: 'tracking-sync',
    courier_order_id: orderIdentifier,
    fetched_at: new Date().toISOString(),
    innofulfill_tracking: trackingData,
    innofulfill_order: orderDetails || null,
  });
  await shipment.save();
  await syncOrderStatusFromShipment(shipment);

  return {
    shipment,
    trackingData,
    orderDetails,
  };
};


exports.quoteForCheckout = async (req, res) => {
  try {
    const shipping_address = String(
      req.body?.shipping_address || ''
    ).trim();

    const toPincode = String(
      req.body?.pincode || ''
    ).trim();
    const paymentMethod = String(
      req.body?.payment_method || ''
    ).trim().toLowerCase();
    const fromPincode = Number(process.env.INNOFULFILL_WAREHOUSE_PINCODE);

    if (!shipping_address) {
      return res.status(400).json({
        message: 'Shipping address is required'
      });
    }

    if (!/^\d{6}$/.test(toPincode)) {
      return res.status(400).json({
        message: 'Valid 6-digit delivery pincode is required'
      });
    }

    if (!Number.isInteger(fromPincode) || !/^\d{6}$/.test(String(fromPincode))) {
      return res.status(500).json({
        message: 'Valid Innofulfill warehouse pincode is missing in server configuration'
      });
    }

    // Find logged-in user's cart
    const cartWhere = req.userType === 'wholesaler'
      ? { wholesaler_id: req.user.id }
      : { customer_id: req.user.id };

    const cart = await Cart.findOne({
      where: cartWhere
    });

    if (!cart) {
      return res.status(400).json({
        message: 'Cart not found'
      });
    }

    // Fetch cart items
    const cartItems = await CartItem.findAll({
      where: { cart_id: cart.id }
    });

    if (!cartItems.length) {
      return res.status(400).json({
        message: 'Your cart is empty'
      });
    }

    let totalWeight = 0;
    let maxLength = 0;
    let maxWidth = 0;
    let maxHeight = 0;

    // Fetch product shipping measurements
    for (const item of cartItems) {
      const product = await Product.findByPk(item.product_id);

      if (!product) {
        return res.status(400).json({
          message: `Product not found: ${item.product_id}`
        });
      }

      const weight = Number(product.weight);
      const length = Number(product.length);
      const width = Number(product.width);
      const height = Number(product.height);
      const quantity = Number(item.quantity);

      if (
        !Number.isFinite(weight) || weight <= 0 ||
        !Number.isFinite(length) || length <= 0 ||
        !Number.isFinite(width) || width <= 0 ||
        !Number.isFinite(height) || height <= 0 ||
        !Number.isInteger(quantity) || quantity < 1
      ) {
        return res.status(400).json({
          message: `Valid shipping measurements are missing for product: ${product.name || product.id}`
        });
      }

      totalWeight += weight * quantity;

      maxLength = Math.max(maxLength, length);
      maxWidth = Math.max(maxWidth, width);
      maxHeight = Math.max(maxHeight, height);
    }

    // Innofulfill ECOMM rate calculation
    const payload = {
      fromPincode,
      toPincode: Number(toPincode),
      serviceType: 'ECOMM',
      productType: 'ECOMM',
      weight: Number(totalWeight.toFixed(3)),
      length: Number(maxLength.toFixed(2)),
      height: Number(maxHeight.toFixed(2)),
      width: Number(maxWidth.toFixed(2)),
      includeDefaultCharges: true,
      userOptions: {
        insurance: {
          enabled: false,
          amount: 0
        },
        cod: paymentMethod === 'cod'
      },
      filters: {
        delivery_mode: 'SURFACE'
      }
    };

    const response = await calculateEcommRates(payload);

    if (
      response?.status !== 'success' ||
      !Number.isFinite(Number(response?.data?.calculation?.totalAmount))
    ) {
      return res.status(502).json({
        message: 'Unable to calculate Innofulfill shipping rate',
        raw: response
      });
    }

    const shippingFee = Number(
      Number(response.data.calculation.totalAmount).toFixed(2)
    );

    return res.status(200).json({
      shipping_fee: shippingFee,
      base_price: Number(
        response.data.calculation.baseAmount || 0
      ),
      total_weight: payload.weight,
      dimensions: {
        length: payload.length,
        width: payload.width,
        height: payload.height
      },
      carrier: 'INNOFULFILL',
      raw: response
    });

  } catch (error) {
    console.error('Innofulfill Checkout Quote Error:', error.message);

    return res.status(500).json({
      message: error.message || 'Innofulfill shipping calculation failed'
    });
  }
};

exports.createShipment = async (req, res) => {
  try {
    const { orderId } = req.params;
    const order = await Order.findByPk(orderId, {
      include: [
        { model: User, as: 'customer', attributes: ['name', 'phone', 'email', 'address', 'city', 'state', 'pincode'] },
        { model: Wholesaler, as: 'wholesaler', attributes: ['name', 'business_name', 'phone', 'email', 'address', 'city', 'state', 'pincode'] },
        {
          model: OrderItem,
          as: 'items',
          include: [{ model: Product, as: 'product', attributes: ['id', 'name', 'sku', 'description', 'weight', 'length', 'width', 'height'] }],
        },
      ],
    });
    if (!order) {
      return res.status(404).json({ message: 'Order not found' });
    }
    if (order.status === 'cancelled') {
      return res.status(400).json({ message: 'Cannot create shipment for cancelled order' });
    }

    const existing = await Shipment.findOne({
      where: { order_id: order.id, carrier: 'INNOFULFILL' },
      order: [['created_at', 'DESC']],
    });
    if (existing?.tracking_number) {
      if (order.status !== 'shipped' && order.status !== 'delivered') {
        order.status = 'shipped';
        await order.save();
      }
      return res.status(201).json({ tracking_number: existing.tracking_number, status: existing.status });
    }

    if (!order.shipping_address) {
      return res.status(400).json({ message: 'Order shipping address is missing' });
    }

    const customerName =
      order.wholesaler?.business_name ||
      order.wholesaler?.name ||
      order.customer?.name ||
      null;
    const customerPhone = order.wholesaler?.phone || order.customer?.phone || null;
    if (!customerPhone) {
      return res.status(400).json({ message: 'Customer phone is missing' });
    }

    const customer = order.wholesaler || order.customer;
    const userType = order.wholesaler ? 'wholesaler' : 'customer';
    const payload = buildInnofulfillCreateOrderPayload({
      order,
      customer,
      userType,
      items: order.items || [],
    });
    const raw = await createInnofulfillOrder(payload);
    const createResult = extractInnofulfillCreateOrderResult(raw);

    const shipment = await Shipment.create({
      order_id: order.id,
      tracking_number: createResult.trackingNumber,
      carrier: 'INNOFULFILL',
      status: createResult.status,
      last_event: JSON.stringify({
        action: 'create-order',
        courier_order_id: createResult.remoteOrderId || createResult.trackingNumber,
        created_at: new Date().toISOString(),
        innofulfill_response: raw,
      }),
    });

    order.status = 'shipped';
    await order.save();
    res.status(201).json({ tracking_number: shipment.tracking_number, status: shipment.status });
  } catch (error) {
    const details = error?.details?.data || null;
    const message = details?.message || error?.message || 'Server error';
    const statusCode = error?.details?.statusCode >= 500 ? 500 : 400;
    res.status(statusCode).json({ message });
  }
};

exports.downloadShippingLabel = async (req, res) => {
  try {
    const { orderId } = req.params;
    const order = await Order.findByPk(orderId);
    if (!order) {
      return res.status(404).json({ message: 'Order not found' });
    }

    const shipment = await Shipment.findOne({
      where: { order_id: order.id, carrier: 'INNOFULFILL' },
      order: [['created_at', 'DESC']],
    });
    if (!shipment || !shipment.tracking_number) {
      return res.status(404).json({ message: 'No Innofulfill shipment found for this order' });
    }

    const lastEvent = parseShipmentLastEvent(shipment);
    const innofulfillOrderId = String(lastEvent?.courier_order_id || '').trim();
    if (!innofulfillOrderId) {
      return res.status(400).json({ message: 'Innofulfill order id is missing for this shipment' });
    }

    const pdfBuffer = await generateInnofulfillShippingLabel(innofulfillOrderId);

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="shipping-label-${order.id}.pdf"`);
    return res.status(200).send(pdfBuffer);
  } catch (error) {
    const details = error?.details?.data || null;
    const message = details?.message || error?.message || 'Failed to generate shipping label';
    const statusCode = error?.details?.statusCode >= 500 ? 500 : 400;
    return res.status(statusCode).json({ message });
  }
};

exports.getShipment = async (req, res) => {
  try {
    const { tracking } = req.params;
    const shipment = await Shipment.findOne({ where: { tracking_number: tracking } });
    if (!shipment) {
      return res.status(404).json({ message: 'Shipment not found' });
    }
    if ((shipment.carrier || '').toUpperCase() === 'INNOFULFILL') {
      try {
        await refreshInnofulfillShipmentState(shipment);
      } catch (e) {
        console.error('Innofulfill track shipment error:', e?.details || e);
      }
    }
    res.status(200).json(shipment);
  } catch (error) {
    res.status(500).json({ message: 'Server error', error: error.message });
  }
};

exports.calculateShippingByOrder = async (req, res) => {
  try {
    const { orderId } = req.params;
    const order = await Order.findByPk(orderId, {
      include: [
        { model: User, as: 'customer', attributes: ['name', 'phone'] },
        { model: Wholesaler, as: 'wholesaler', attributes: ['name', 'business_name', 'phone'] },
        {
          model: OrderItem,
          as: 'items',
          include: [{ model: Product, as: 'product', attributes: ['id', 'name', 'weight', 'length', 'width', 'height'] }],
        },
      ],
    });
    if (!order) {
      return res.status(404).json({ message: 'Order not found' });
    }
    if (!order.shipping_address) {
      return res.status(400).json({ message: 'Order shipping address is missing' });
    }
    if (order.status === 'cancelled') {
      return res.status(400).json({ message: 'Cannot calculate delivery for cancelled order' });
    }

    const fromPincode = Number(process.env.INNOFULFILL_WAREHOUSE_PINCODE);
    const pincodeMatch = String(order.shipping_address).match(/\b\d{6}\b/);
    const toPincode = pincodeMatch ? Number(pincodeMatch[0]) : null;

    if (!Number.isInteger(fromPincode) || !/^\d{6}$/.test(String(fromPincode))) {
      return res.status(500).json({ message: 'Valid Innofulfill warehouse pincode is missing in server configuration' });
    }
    if (!toPincode) {
      return res.status(400).json({ message: 'Valid 6-digit delivery pincode is required' });
    }

    let totalWeight = 0;
    let maxLength = 0;
    let maxWidth = 0;
    let maxHeight = 0;

    for (const item of order.items || []) {
      const product = item.product;
      if (!product) continue;

      const quantity = Number(item.quantity);
      const weight = Number(product.weight);
      const length = Number(product.length);
      const width = Number(product.width);
      const height = Number(product.height);

      if (
        !Number.isFinite(weight) || weight <= 0 ||
        !Number.isFinite(length) || length <= 0 ||
        !Number.isFinite(width) || width <= 0 ||
        !Number.isFinite(height) || height <= 0 ||
        !Number.isInteger(quantity) || quantity < 1
      ) {
        return res.status(400).json({
          message: `Valid shipping measurements are missing for product: ${product.name || product.id}`,
        });
      }

      totalWeight += weight * quantity;
      maxLength = Math.max(maxLength, length);
      maxWidth = Math.max(maxWidth, width);
      maxHeight = Math.max(maxHeight, height);
    }

    const payload = {
      fromPincode,
      toPincode,
      serviceType: 'ECOMM',
      productType: 'ECOMM',
      weight: Number(totalWeight.toFixed(3)),
      length: Number(maxLength.toFixed(2)),
      height: Number(maxHeight.toFixed(2)),
      width: Number(maxWidth.toFixed(2)),
      includeDefaultCharges: true,
      userOptions: {
        insurance: { enabled: false, amount: 0 },
        cod: String(order.payment_method || '').trim().toLowerCase() === 'cod',
      },
      filters: { delivery_mode: 'SURFACE' },
    };

    const response = await calculateEcommRates(payload);
    const price = Number(response?.data?.calculation?.totalAmount);

    if (response?.status !== 'success' || !Number.isFinite(price)) {
      return res.status(502).json({ message: 'Unable to calculate Innofulfill shipping rate', raw: response });
    }

    res.status(200).json({
      order_id: order.id,
      price: Number(price.toFixed(2)),
      raw: response,
    });
  } catch (error) {
    console.error('Calculate shipping by order error:', error?.details || error);
    res.status(error?.details?.statusCode >= 500 ? 500 : 400).json({
      message: error?.message || 'Failed to calculate shipping quote',
    });
  }
};

exports.listByOrder = async (req, res) => {
  try {
    const { orderId } = req.params;
    const shipments = await Shipment.findAll({
      where: { order_id: orderId },
      order: [['created_at', 'DESC']]
    });
    const hasInnofulfill = shipments.some((s) => String(s.carrier || '').toUpperCase() === 'INNOFULFILL');
    const filtered = hasInnofulfill
      ? shipments.filter((s) => String(s.carrier || '').toUpperCase() === 'INNOFULFILL')
      : shipments;
    res.status(200).json({ shipments: filtered });
  } catch (error) {
    res.status(500).json({ message: 'Server error', error: error.message });
  }
};

exports.webhook = async (req, res) => {
  try {
    const tenantHeader = String(req.headers['x-tenant-id'] || '').trim();
    const expectedTenant = String(process.env.INNOFULFILL_TENANT_ID || '').trim();
    const webhookEvent = String(req.headers['x-webhook-event'] || '').trim();
    const webhookId = String(req.headers['x-webhook-id'] || '').trim();
    const payload = req.body || {};
    const innofulfillData = payload?.data || null;

    if (innofulfillData) {
      if (expectedTenant && tenantHeader && tenantHeader !== expectedTenant) {
        return res.status(403).json({ message: 'Webhook tenant mismatch' });
      }

      const awbNumber = String(innofulfillData?.awbNumber || '').trim();
      const orderStatusRaw =
        innofulfillData?.orderStatus ||
        payload?.event?.eventCode ||
        webhookEvent ||
        null;

      let shipment = null;
      if (awbNumber) {
        shipment = await Shipment.findOne({ where: { tracking_number: awbNumber } });
      }

      if (!shipment) {
        const localOrderId = parseLocalOrderIdFromReference(innofulfillData?.referenceId);
        if (localOrderId) {
          shipment = await Shipment.findOne({
            where: { order_id: localOrderId },
            order: [['created_at', 'DESC']],
          });
        }
      }

      if (!shipment) {
        return res.status(404).json({ message: 'Shipment not found' });
      }

      const normalizedStatus = mapInnofulfillStatusToShipmentStatus(orderStatusRaw);
      const previousEvent = parseShipmentLastEvent(shipment);
      shipment.status = normalizedStatus;
      shipment.last_event = JSON.stringify({
        action: 'webhook',
        received_at: new Date().toISOString(),
        courier_order_id:
          innofulfillData?.orderId ||
          previousEvent?.courier_order_id ||
          null,
        webhook: {
          id: webhookId || payload?.id || null,
          event: webhookEvent || payload?.event?.triggerEventName || null,
          tenantId: tenantHeader || payload?.tenantId || null,
          timestamp: req.headers['x-webhook-timestamp'] || payload?.timestamp || null,
        },
        innofulfill_status: orderStatusRaw,
        innofulfill_payload: payload,
      });
      await shipment.save();
      await syncOrderStatusFromShipment(shipment);

      return res.status(200).json({ message: 'Webhook processed' });
    }

    return res.status(400).json({ message: 'Unsupported webhook payload' });
  } catch (error) {
    res.status(500).json({ message: 'Server error', error: error.message });
  }
};


