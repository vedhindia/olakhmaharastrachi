/**
 * Wholesaler minimum-order rules (shared helper).
 *
 * Two independent limits can apply to a WHOLESALER checkout. Customers are
 * never affected by any of these rules.
 *
 *   1. Per-line minimum order quantity (MOQ)
 *        -> products.min_order_qty
 *        -> product_variants.min_order_qty  (wins when set, else product value)
 *        -> effectively 1 when both are null / <= 0  => no extra minimum
 *
 *   2. Global minimum order value (INR) for the whole order
 *        -> WHOLESALER_MIN_ORDER_VALUE in backend/.env
 *        -> 0 (or unset / invalid) disables this check
 *
 * All purchase paths (cart add/update, COD placeOrder, COD instantPurchase,
 * Razorpay cart order, Razorpay instant order) call validateWholesalerLimits()
 * so the rule can never be bypassed by switching payment method.
 */

// Minimum units required for one line: variant value wins, else product value, else 1.
const resolveMinOrderQty = (product, variant) => {
  const variantMoq =
    variant && variant.min_order_qty !== undefined && variant.min_order_qty !== null
      ? Number(variant.min_order_qty)
      : null;
  if (variantMoq !== null && Number.isFinite(variantMoq) && variantMoq >= 1) {
    return Math.floor(variantMoq);
  }
  const productMoq =
    product && product.min_order_qty !== undefined && product.min_order_qty !== null
      ? Number(product.min_order_qty)
      : null;
  if (productMoq !== null && Number.isFinite(productMoq) && productMoq >= 1) {
    return Math.floor(productMoq);
  }
  return 1;
};

// Global minimum order value (INR). Returns 0 when disabled/unset/invalid.
const getWholesalerMinOrderValue = () => {
  const raw = Number(process.env.WHOLESALER_MIN_ORDER_VALUE);
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  return raw;
};

const formatMoney = (value) => `\u20B9${Number(value || 0).toFixed(2)}`;

/**
 * Validate wholesaler limits for a set of order lines.
 *
 * @param {Object}   options
 * @param {string}   options.userType      'wholesaler' | 'customer'
 * @param {Array}    options.lines         [{ product, variant, quantity, price, name, variantName }]
 * @param {boolean}  options.checkMinValue Whether to also check the global minimum order value.
 *                                         Use false for cart add/update (cart is still incomplete).
 * @returns {{ok: true} | {ok: false, code: string, message: string, minRequired?: number}}
 */
const validateWholesalerLimits = ({ userType, lines, checkMinValue = true } = {}) => {
  // Rule gating: only wholesalers are limited.
  if (userType !== 'wholesaler') return { ok: true };

  const list = Array.isArray(lines) ? lines : [];

  // 1) Per-line minimum order quantity (MOQ)
  for (const line of list) {
    const moq = resolveMinOrderQty(line.product, line.variant);
    const qty = Math.floor(Number(line.quantity) || 0);
    if (qty < moq) {
      const label = line.variantName ? `${line.name} (${line.variantName})` : `${line.name}`;
      return {
        ok: false,
        code: 'MOQ',
        minRequired: moq,
        message: `Minimum order quantity for ${label} is ${moq}. Please set the quantity to at least ${moq}.`,
      };
    }
  }

  // 2) Global minimum order value (products sub-total, before shipping/discount)
  if (checkMinValue) {
    const minValue = getWholesalerMinOrderValue();
    if (minValue > 0) {
      const subtotal = list.reduce(
        (sum, line) =>
          sum + (Number(line.price) || 0) * (Math.floor(Number(line.quantity) || 0)),
        0
      );
      if (subtotal < minValue) {
        return {
          ok: false,
          code: 'MIN_VALUE',
          minRequired: minValue,
          subtotal,
          message: `Minimum order value for wholesalers is ${formatMoney(
            minValue
          )}. Your current order value is ${formatMoney(subtotal)}. Please add items worth ${formatMoney(
            minValue - subtotal
          )} more to continue.`,
        };
      }
    }
  }

  return { ok: true };
};

module.exports = {
  resolveMinOrderQty,
  getWholesalerMinOrderValue,
  validateWholesalerLimits,
};
