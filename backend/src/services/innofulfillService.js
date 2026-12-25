
const axios = require('axios');
const fs = require('fs');
const path = require('path');

const BASE_URL = process.env.INNOFULFILL_BASE_URL;
const TOKEN_FILE = path.join(__dirname, 'innofulfillTokens.json');

let tokens = {
    id_token: process.env.INNOFULFILL_ID_TOKEN,
    refresh_token: process.env.INNOFULFILL_REFRESH_TOKEN
};

// Load latest tokens saved by the backend
if (fs.existsSync(TOKEN_FILE)) {
    try {
        tokens = {
            ...tokens,
            ...JSON.parse(fs.readFileSync(TOKEN_FILE, 'utf8'))
        };
    } catch (error) {
        console.error('Unable to load Innofulfill tokens.');
    }
}

// Save new tokens securely
const saveTokens = (result) => {
    const newTokens = result.data || result;

    if (!newTokens.id_token || !newTokens.refresh_token) {
        throw new Error('Innofulfill did not return both new tokens.');
    }

    tokens = {
        id_token: newTokens.id_token,
        refresh_token: newTokens.refresh_token
    };

    fs.writeFileSync(
        TOKEN_FILE,
        JSON.stringify(tokens, null, 2),
        { mode: 0o600 }
    );
};

// Prevent multiple simultaneous refresh requests
let refreshPromise = null;

const refreshInnofulfillToken = async () => {
    if (refreshPromise) return refreshPromise;

    refreshPromise = (async () => {
        try {
            const response = await axios.post(
                `${BASE_URL}/auth/refresh-token`,
                {
                    userId: process.env.INNOFULFILL_USER_ID,
                    refreshToken: tokens.refresh_token
                },
                {
                    headers: {
                        'Content-Type': 'application/json'
                    },
                    timeout: 30000
                }
            );

            saveTokens(response.data);

            console.log('Innofulfill tokens refreshed successfully.');

            return tokens.id_token;

        } catch (error) {
            console.error(
                'Innofulfill refresh failed:',
                error.response?.data || error.message
            );

            throw new Error(
                'Innofulfill token refresh failed. Please check login credentials and refresh token.'
            );
        } finally {
            refreshPromise = null;
        }
    })();

    return refreshPromise;
};

// Common authenticated API request
const requestInnofulfill = async (
    method,
    endpoint,
    data = null,
    retry = true
) => {
    try {
        const response = await axios({
            method,
            url: `${BASE_URL}${endpoint}`,
            data,
            timeout: 30000,
            headers: {
                'Accept': 'application/json',
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${tokens.id_token}`,
                'tenantid': process.env.INNOFULFILL_TENANT_ID,
                'api-key': process.env.INNOFULFILL_API_KEY
            }
        });

        return response.data;

    } catch (error) {
        if (error.response?.status === 401 && retry) {
            await refreshInnofulfillToken();

            return requestInnofulfill(
                method,
                endpoint,
                data,
                false
            );
        }

        console.error('Innofulfill API Error:', {
            status: error.response?.status,
            data: error.response?.data
        });

        const requestError = new Error(
            error.response?.data?.message ||
            error.message ||
            'Innofulfill API request failed'
        );
        requestError.details = {
            statusCode: error.response?.status || 0,
            data: error.response?.data || null
        };
        throw requestError;
    }
};

const normalizePhoneForInnofulfill = (rawPhone, defaultCountryCode = '91') => {
    const digits = String(rawPhone || '').replace(/\D/g, '');
    if (!digits) return '';
    if (digits.length === 10) return `${defaultCountryCode}${digits}`;
    if (digits.length === 11 && digits.startsWith('0')) {
        return `${defaultCountryCode}${digits.slice(1)}`;
    }
    return digits;
};

const resolveAddressParts = ({
    fullAddress,
    fallbackCity = '',
    fallbackState = '',
    fallbackPincode = ''
}) => {
    const addressName = String(fullAddress || '').trim();
    const parts = addressName
        .split(',')
        .map((part) => String(part || '').trim())
        .filter(Boolean);

    const pincodeMatch = addressName.match(/\b\d{6}\b/);
    const zip = String(fallbackPincode || (pincodeMatch ? pincodeMatch[0] : '')).trim();

    let state = String(fallbackState || '').trim();
    let city = String(fallbackCity || '').trim();

    for (let i = parts.length - 1; i >= 0; i -= 1) {
        const part = parts[i];
        if (!state) {
            const candidate = part.replace(/\b\d{6}\b/g, '').trim();
            if (candidate && /^[A-Za-z\s]+$/.test(candidate)) {
                state = candidate;
                continue;
            }
        }
        if (!city && part && !/\b\d{6}\b/.test(part)) {
            city = part;
        }
    }

    return {
        addressName,
        zip,
        city: city || '',
        state: state || '',
    };
};

const buildInnofulfillPackageMetrics = (items = []) => {
    let totalWeight = 0;
    let maxLength = 0;
    let maxWidth = 0;
    let maxHeight = 0;

    for (const item of items) {
        const product = item?.product || {};
        const quantity = Number(item?.quantity ?? 1);
        const weight = Number(product?.weight);
        const length = Number(product?.length);
        const width = Number(product?.width);
        const height = Number(product?.height);

        if (
            !Number.isFinite(weight) || weight <= 0 ||
            !Number.isFinite(length) || length <= 0 ||
            !Number.isFinite(width) || width <= 0 ||
            !Number.isFinite(height) || height <= 0 ||
            !Number.isInteger(quantity) || quantity < 1
        ) {
            throw new Error(
                `Valid shipping measurements are missing for product: ${product?.name || item?.product_name || item?.product_id || 'Unknown'}`
            );
        }

        totalWeight += weight * quantity;
        maxLength = Math.max(maxLength, length);
        maxWidth = Math.max(maxWidth, width);
        maxHeight = Math.max(maxHeight, height);
    }

    return {
        physicalWeight: Number(totalWeight.toFixed(3)),
        length: Number(maxLength.toFixed(2)),
        width: Number(maxWidth.toFixed(2)),
        height: Number(maxHeight.toFixed(2)),
    };
};

const buildInnofulfillCreateOrderPayload = ({
    order,
    customer,
    userType,
    items = []
}) => {
    if (!order?.shipping_address) {
        throw new Error('Order shipping address is missing');
    }

    const warehouseAddress = String(process.env.INNOFULFILL_WAREHOUSE_ADDRESS || '').trim();
    const warehousePincode = String(process.env.INNOFULFILL_WAREHOUSE_PINCODE || '').trim();
    const warehouseName = String(process.env.INNOFULFILL_WAREHOUSE_NAME || 'Warehouse').trim() || 'Warehouse';
    const warehousePhone = normalizePhoneForInnofulfill(
        process.env.INNOFULFILL_WAREHOUSE_PHONE,
        process.env.INNOFULFILL_DEFAULT_COUNTRY_CODE || '91'
    );
    const warehouseEmail = String(
        process.env.INNOFULFILL_WAREHOUSE_EMAIL ||
        process.env.ADMIN_EMAIL ||
        process.env.MAIL_USER ||
        ''
    ).trim();
    const warehouseBrandName = String(
        process.env.INNOFULFILL_WAREHOUSE_BRAND_NAME ||
        process.env.INNOFULFILL_WAREHOUSE_NAME ||
        'Warehouse'
    ).trim();
    const carrierId = String(process.env.INNOFULFILL_CARRIER_ID || '').trim();
    const carrierName = String(
        process.env.INNOFULFILL_CARRIER_NAME ||
        process.env.INNOFULFILL_DEFAULT_CARRIER ||
        ''
    ).trim();

    if (!warehouseAddress) {
        throw new Error('INNOFULFILL_WAREHOUSE_ADDRESS is missing');
    }
    if (!/^\d{6}$/.test(warehousePincode)) {
        throw new Error('INNOFULFILL_WAREHOUSE_PINCODE is missing or invalid');
    }
    if (!warehousePhone) {
        throw new Error('INNOFULFILL_WAREHOUSE_PHONE is missing');
    }

    const packageMetrics = buildInnofulfillPackageMetrics(items);
    const paymentType = String(order.payment_method || '').trim().toLowerCase() === 'cod' ? 'COD' : 'PREPAID';
    const paymentMethod = paymentType === 'COD' ? 'COD' : 'ONLINE';
    const customerName =
        userType === 'wholesaler'
            ? customer?.business_name || customer?.name || 'Customer'
            : customer?.name || 'Customer';
    const customerPhone = normalizePhoneForInnofulfill(
        customer?.phone,
        process.env.INNOFULFILL_DEFAULT_COUNTRY_CODE || '91'
    );
    const customerEmail = String(customer?.email || '').trim();

    if (!customerPhone) {
        throw new Error('Customer phone is missing for Innofulfill shipment creation');
    }

    const pickupAddress = resolveAddressParts({
        fullAddress: warehouseAddress,
        fallbackCity: process.env.INNOFULFILL_WAREHOUSE_CITY || '',
        fallbackState: process.env.INNOFULFILL_WAREHOUSE_STATE || '',
        fallbackPincode: warehousePincode
    });

    const deliveryAddress = resolveAddressParts({
        fullAddress: order.shipping_address,
        fallbackCity: customer?.city || '',
        fallbackState: customer?.state || '',
        fallbackPincode: customer?.pincode || ''
    });

    if (!/^\d{6}$/.test(deliveryAddress.zip)) {
        throw new Error('Valid delivery pincode is missing for Innofulfill shipment creation');
    }

    const shipmentItems = items.map((item) => ({
        name: String(item?.product_name || item?.product?.name || `Item ${item?.product_id || ''}`).trim(),
        quantity: Number(item?.quantity || 0),
        unitPrice: Number(item?.price || 0),
        sku: String(item?.product?.sku || '').trim(),
        hsnCode: '',
        description: String(item?.product?.description || '').trim().slice(0, 255),
    }));

    const payload = {
        referenceId: `ORDER-${order.id}`,
        amount: Number(Number(order.total_amount || 0).toFixed(2)),
        orderDate: new Date(order.created_at || Date.now()).toISOString(),
        orderType: 'FORWARD',
        orderStatus: 'CONFIRMED',
        parcelCategory: 'ECOMM',
        autoManifest: true,
        deliveryPromise: 'ECOMM',
        deliveryMode: 'SURFACE',
        taxes: [],
        discounts: [],
        metadata: {
            source: 'innofulfill_v2',
            orderId: order.id,
        },
        addresses: [
            {
                type: 'PICKUP',
                zip: pickupAddress.zip,
                name: warehouseName,
                brandName: warehouseBrandName,
                phone: warehousePhone,
                email: warehouseEmail,
                street: '',
                landmark: '',
                city: pickupAddress.city,
                state: pickupAddress.state,
                country: 'India',
                addressName: pickupAddress.addressName,
                GSTNumber: '',
            },
            {
                type: 'DELIVERY',
                zip: deliveryAddress.zip,
                name: customerName,
                phone: customerPhone,
                email: customerEmail,
                street: '',
                landmark: '',
                city: deliveryAddress.city,
                state: deliveryAddress.state,
                country: 'India',
                addressName: deliveryAddress.addressName,
            },
            {
                type: 'BILLING',
                zip: deliveryAddress.zip,
                name: customerName,
                phone: customerPhone,
                email: customerEmail,
                street: '',
                landmark: '',
                city: deliveryAddress.city,
                state: deliveryAddress.state,
                country: 'India',
                addressName: deliveryAddress.addressName,
            },
            {
                type: 'RETURN',
                zip: pickupAddress.zip,
                name: warehouseName,
                brandName: warehouseBrandName,
                phone: warehousePhone,
                email: warehouseEmail,
                street: '',
                landmark: '',
                city: pickupAddress.city,
                state: pickupAddress.state,
                country: 'India',
                addressName: pickupAddress.addressName,
            }
        ],
        shipments: [
            {
                dimensions: {
                    length: packageMetrics.length,
                    width: packageMetrics.width,
                    height: packageMetrics.height,
                },
                shipmentStatus: 'CONFIRMED',
                physicalWeight: packageMetrics.physicalWeight,
                physicalWeightUnit: 'KG',
                note: String(order.notes || '').trim(),
                items: shipmentItems,
            }
        ],
        payment: {
            type: paymentType,
            currency: 'INR',
            paymentMethod,
        }
    };

    if (carrierId) {
        payload.carrierId = carrierId;
    }
    if (carrierName) {
        payload.carrierName = carrierName;
    }

    return payload;
};

const mapInnofulfillStatusToShipmentStatus = (status) => {
    const normalized = String(status || '').trim().toUpperCase();
    if (!normalized) return 'created';
    if (normalized.includes('DELIVER')) return 'delivered';
    if (normalized.includes('CANCEL') || normalized.includes('RTO')) return 'cancelled';
    if (
        normalized.includes('SHIP') ||
        normalized.includes('TRANSIT') ||
        normalized.includes('OUT_FOR_DELIVERY') ||
        normalized.includes('PROCESSING')
    ) {
        return 'in_transit';
    }
    return 'created';
};

const extractInnofulfillCreateOrderResult = (result) => {
    const orderData = result?.data || {};
    const shipment = Array.isArray(orderData?.shipments) ? orderData.shipments[0] || null : null;
    const trackingNumber =
        shipment?.awbNumber ||
        orderData?.orderId ||
        orderData?.referenceId ||
        orderData?.id ||
        null;

    if (!trackingNumber) {
        throw new Error('Innofulfill create order did not return tracking or order identifier');
    }

    return {
        trackingNumber: String(trackingNumber),
        remoteOrderId: orderData?.orderId ? String(orderData.orderId) : null,
        carrierDisplayName: orderData?.carrierDisplayName || orderData?.carrierName || null,
        status: mapInnofulfillStatusToShipmentStatus(
            shipment?.shipmentStatus || orderData?.orderStatus
        ),
        raw: result,
    };
};

const trackInnofulfillShipmentByAwb = async (awbNumber) => {
    const normalizedAwb = encodeURIComponent(String(awbNumber || '').trim());
    if (!normalizedAwb) {
        throw new Error('AWB number is required for Innofulfill tracking');
    }

    return requestInnofulfill(
        'GET',
        `/gateway/tracking-v2/api/tracking/awb/${normalizedAwb}`
    );
};

const getInnofulfillOrderDetails = async (orderId) => {
    const normalizedOrderId = encodeURIComponent(String(orderId || '').trim());
    if (!normalizedOrderId) {
        throw new Error('Innofulfill order id is required');
    }

    return requestInnofulfill(
        'GET',
        `/gateway/booking-service/orders/${normalizedOrderId}`
    );
};

const cancelInnofulfillOrdersBulk = async (orders) => {
    if (!Array.isArray(orders) || orders.length === 0) {
        throw new Error('At least one Innofulfill order is required for cancellation');
    }

    return requestInnofulfill(
        'POST',
        '/gateway/booking-service/orders/cancel/bulk',
        { orders }
    );
};

// Calculate ECOMM rates
const calculateEcommRates = async (payload) => {
    return requestInnofulfill(
        'POST',
        '/gateway/ure/api/external/rate-calculation/calculate/v2',
        payload
    );
};
const createInnofulfillOrder = async (payload) => {
    return requestInnofulfill(
        'POST',
        '/gateway/booking-service/orders',
        payload
    );
};

// Innofulfill returns the shipping label either as a raw PDF stream or as a
// JSON envelope ({ status, statusCode, message, data }). The `data` field can
// hold the PDF as base64, as a latin1/binary string, as a data URI, inside a
// nested object, or as a URL. Normalise every variant into a PDF Buffer.

const LABEL_BASE64_KEYS = [
    'fileContent', 'base64', 'label', 'labelContent', 'content', 'file', 'pdf', 'data'
];

const toPdfBuffer = (value) => {
    if (typeof value !== 'string' || !value.trim()) return null;
    let text = value.trim();
    if (text.startsWith('data:')) {
        const comma = text.indexOf(',');
        if (comma === -1) return null;
        text = text.slice(comma + 1);
    }
    const asBase64 = Buffer.from(text, 'base64');
    if (asBase64.slice(0, 4).toString('ascii') === '%PDF') return asBase64;
    const asBinary = Buffer.from(text, 'binary');
    if (asBinary.slice(0, 4).toString('ascii') === '%PDF') return asBinary;
    return null;
};

const downloadInnofulfillLabelFromUrl = async (url) => {
    const response = await axios({
        method: 'GET',
        url,
        timeout: 30000,
        responseType: 'arraybuffer'
    });
    const buffer = Buffer.isBuffer(response.data)
        ? response.data
        : Buffer.from(response.data || '');
    if (buffer.slice(0, 4).toString('ascii') !== '%PDF') {
        throw new Error('Downloaded Innofulfill shipping label is not a valid PDF');
    }
    return buffer;
};

const extractInnofulfillLabelBuffer = async (response) => {
    const buffer = Buffer.isBuffer(response.data)
        ? response.data
        : Buffer.from(response.data || '');

    const contentType = String(response.headers?.['content-type'] || '').toLowerCase();

    if (contentType.includes('application/pdf') || buffer.slice(0, 4).toString('ascii') === '%PDF') {
        return buffer;
    }

    let parsed = null;
    try {
        parsed = JSON.parse(buffer.toString('utf8'));
    } catch (error) {
        parsed = null;
    }

    if (!parsed) {
        console.error('Innofulfill label: response is neither a PDF nor valid JSON', {
            contentType,
            preview: buffer.slice(0, 300).toString('utf8')
        });
        throw new Error('Innofulfill shipping label response is not a valid PDF');
    }

    const payload = parsed.data !== undefined && parsed.data !== null ? parsed.data : parsed;

    const direct = toPdfBuffer(payload);
    if (direct) return direct;

    // Any string value that is an http(s) URL points to the generated PDF
    // (Innofulfill currently returns { data: { shippingLabelUrl } }).
    const toUrl = (value) => {
        if (typeof value !== 'string') return null;
        const cleaned = value.replace(/[\s`"']/g, '');
        return /^https?:\/\//i.test(cleaned) ? cleaned : null;
    };

    if (payload && typeof payload === 'object') {
        for (const key of LABEL_BASE64_KEYS) {
            const decoded = toPdfBuffer(payload[key]);
            if (decoded) return decoded;
        }
        for (const value of Object.values(payload)) {
            const url = toUrl(value);
            if (url) return downloadInnofulfillLabelFromUrl(url);
            const decoded = toPdfBuffer(value);
            if (decoded) return decoded;
        }
    }

    const payloadUrl = toUrl(payload);
    if (payloadUrl) return downloadInnofulfillLabelFromUrl(payloadUrl);

    console.error('Innofulfill label: PDF not found in response', {
        contentType,
        preview: buffer.slice(0, 500).toString('utf8')
    });
    throw new Error('Innofulfill shipping label response did not contain a downloadable PDF');
};

const generateInnofulfillShippingLabel = async (orderId, userId, retry = true) => {
    const normalizedOrderId = String(orderId || '').trim();
    if (!normalizedOrderId) {
        throw new Error('Innofulfill order id is required to generate a shipping label');
    }

    const tenantId = String(process.env.INNOFULFILL_TENANT_ID || '').trim();
    const labelUserId = String(userId || process.env.INNOFULFILL_USER_ID || '').trim();

    try {
        const response = await axios({
            method: 'POST',
            url: `${BASE_URL}/gateway/pdf-generator/shipping-label`,
            data: {
                orderId: normalizedOrderId,
                tenantId,
                userId: labelUserId
            },
            timeout: 30000,
            responseType: 'arraybuffer',
            headers: {
                'Accept': 'application/pdf, application/json',
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${tokens.id_token}`,
                'tenantid': tenantId,
                'api-key': process.env.INNOFULFILL_API_KEY
            }
        });

        return await extractInnofulfillLabelBuffer(response);
    } catch (error) {
        if (error.response?.status === 401 && retry) {
            await refreshInnofulfillToken();
            return generateInnofulfillShippingLabel(normalizedOrderId, labelUserId, false);
        }

        console.error('Innofulfill Shipping Label Error:', {
            status: error.response?.status,
            data: error.response?.data
        });

        const requestError = new Error(
            error.response?.data?.message ||
            error.message ||
            'Innofulfill shipping label request failed'
        );
        requestError.details = {
            statusCode: error.response?.status || 0,
            data: error.response?.data || null
        };
        throw requestError;
    }
};

module.exports = {
    requestInnofulfill,
    calculateEcommRates,
    refreshInnofulfillToken,
    createInnofulfillOrder,
    trackInnofulfillShipmentByAwb,
    getInnofulfillOrderDetails,
    cancelInnofulfillOrdersBulk,
    generateInnofulfillShippingLabel,
    buildInnofulfillCreateOrderPayload,
    extractInnofulfillCreateOrderResult,
    mapInnofulfillStatusToShipmentStatus
};
