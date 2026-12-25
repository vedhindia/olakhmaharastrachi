const mysql = require("mysql2/promise");
(async () => {
  const conn = await mysql.createConnection({ host: "localhost", user: "root", password: "StrongPassword123", database: "ecommerce_ashoka" });
  const [rows] = await conn.execute("SELECT c.id AS cart_id, c.customer_id, c.wholesaler_id, ci.id AS cart_item_id, ci.product_id, ci.quantity, p.name, p.weight, p.length, p.width, p.height FROM carts c LEFT JOIN cart_items ci ON ci.cart_id = c.id LEFT JOIN products p ON p.id = ci.product_id ORDER BY c.id ASC, ci.id ASC LIMIT 100");
  console.log(JSON.stringify(rows, null, 2));
  await conn.end();
})().catch((error) => { console.error(error.message); process.exit(1); });
