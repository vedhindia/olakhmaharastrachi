require('dotenv').config();

// Prevent crashes on unhandled errors
process.on('uncaughtException', (err) => {
  console.error('CRITICAL: Uncaught Exception:', err);
  // Keep running if possible, or exit gracefully
  // process.exit(1); 
});

process.on('unhandledRejection', (reason, promise) => {
  console.error('CRITICAL: Unhandled Rejection at:', promise, 'reason:', reason);
});

const app = require('./src/app');
const sequelize = require('./src/config/database');
const { Op, QueryTypes } = require('sequelize');
const { Coupon, Review, Product, User, Wholesaler, CommunicationLog, Category, ProductImage, Order, CartItem, OrderItem, ProductVariant } = require('./src/models');
const fixProductImages = require('./scripts/fix_product_images');

const PORT = process.env.PORT || 5003; 

let dbInitialized = false;

const startHttpServer = () => {
  if (app.locals.httpStarted) return;
  app.locals.httpStarted = true;
  app.listen(PORT, () => {
    console.log(`Server is running on port ${PORT}`);
    console.log(`Swagger docs available at http://localhost:${PORT}/api-docs`);
  });
};


// Ensures the single admin account exists, using credentials from .env.
// Only creates it when missing - never overwrites a password that was set
// later through the panel (change password / forgot password).
const ensurePrimaryAdmin = async () => {
  const email = String(process.env.PRIMARY_ADMIN_EMAIL || '').trim();
  const password = String(process.env.PRIMARY_ADMIN_PASSWORD || '');
  const name = String(process.env.PRIMARY_ADMIN_NAME || '').trim() || 'Admin';

  if (!email || !password) {
    console.log('Primary admin bootstrap skipped (PRIMARY_ADMIN_EMAIL / PRIMARY_ADMIN_PASSWORD not set).');
    return;
  }

  const existing = await AdminUser.findOne({ where: { email } });
  if (existing) {
    console.log(`Primary admin already present (${email}).`);
    return;
  }

  await AdminUser.create({ name, email, password, role: 'admin' });
  console.log(`Primary admin created from .env (${email}).`);
};

const initDbAndSeed = async () => {
  await sequelize.authenticate();
  console.log('Database connected successfully.');

  // Ensure products.min_order_qty column exists (wholesaler minimum order quantity).
  // Guarded + idempotent: only adds the column when it is missing.
  try {
    const existingCols = await sequelize.query(
      `SELECT COLUMN_NAME AS name
       FROM INFORMATION_SCHEMA.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'products' AND COLUMN_NAME = 'min_order_qty'`,
      { type: QueryTypes.SELECT }
    );
    if (!existingCols.length) {
      await sequelize.query(
        `ALTER TABLE products ADD COLUMN min_order_qty INT NOT NULL DEFAULT 12`
      );
      console.log('products.min_order_qty column added.');
    }
  } catch (minQtyError) {
    console.error('Error ensuring products.min_order_qty column:', minQtyError.message);
  }

  // Single-admin bootstrap runs in every environment (dev + production).
  try {
    await ensurePrimaryAdmin();
  } catch (adminError) {
    console.error('Primary admin bootstrap failed:', adminError.message);
  }

  if (process.env.NODE_ENV === 'production') {
    console.log(
      'Production mode: skipping automatic schema sync and demo seed tasks.'
    );

    dbInitialized = true;
    app.locals.dbReady = true;
    return;
  }

  // Sync Category model specifically to add the new image column
  try {
    await Category.sync({ alter: true });
    console.log('Category table synced.');
  } catch (catError) {
    console.error('Error syncing Category table:', catError.message);
  }

  try {
    await Order.sync({ alter: true });
    console.log('Order table synced.');
  } catch (orderError) {
    console.error('Error syncing Order table:', orderError.message);
  }

  try {
   await User.sync();
    console.log('User table synced.');
  } catch (userError) {
    console.error('Error syncing User table:', userError.message);
  }

  try {
    await Wholesaler.sync();
    console.log('Wholesaler table synced.');
  } catch (wholesalerError) {
    console.error('Error syncing Wholesaler table:', wholesalerError.message);
  }

  try {
    await CartItem.sync({ alter: true });
    console.log('CartItem table synced (variant_id + variant_name columns ensured).');
  } catch (cartItemError) {
    console.error('Error syncing CartItem table:', cartItemError.message);
  }

  try {
    await OrderItem.sync({ alter: true });
    console.log('OrderItem table synced (variant_id + variant_name columns ensured).');
  } catch (orderItemError) {
    console.error('Error syncing OrderItem table:', orderItemError.message);
  }

  try {
    await ProductVariant.sync({ alter: true });
    console.log('ProductVariant table synced.');
  } catch (productVariantError) {
    console.error('Error syncing ProductVariant table:', productVariantError.message);
  }

  // Sync Product model specifically to add the min_order_qty column (wholesaler MOQ)
  try {
    await Product.sync({ alter: true });
    console.log('Product table synced (min_order_qty column ensured).');
  } catch (productError) {
    console.error('Error syncing Product table:', productError.message);
  }

  // Sync other models (non-destructive, no alter) to avoid User table index issues
  await sequelize.sync();
  console.log('Database synced.');

  // Set DB ready flag immediately after sync to allow API access
  dbInitialized = true;
  app.locals.dbReady = true;

  // Run fixProductImages to correct any mismatched images in the database
  // This ensures that even if seed data was wrong, it gets corrected on startup
  try {
    await fixProductImages();
  } catch (fixError) {
    console.error('Image fix script failed:', fixError);
  }

  // Seed dummy coupons if none exist
  try {
    const count = await Coupon.count();
      if (count === 0) {
        await Coupon.bulkCreate([
          {
            code: 'SAVE10',
            discount_type: 'percentage',
            discount_value: 10,
            min_order_value: 500,
            usage_limit: 100,
            start_date: new Date(),
            end_date: null,
            active: true
          },
          {
            code: 'FLAT100',
            discount_type: 'fixed',
            discount_value: 100,
            min_order_value: 800,
            usage_limit: 50,
            start_date: new Date(),
            end_date: null,
            active: true
          },
          {
            code: 'NEWUSER15',
            discount_type: 'percentage',
            discount_value: 15,
            min_order_value: 0,
            usage_limit: 1000,
            start_date: new Date(),
            end_date: null,
            active: true
          },
          {
            code: 'BIGSAVE25',
            discount_type: 'percentage',
            discount_value: 25,
            min_order_value: 2000,
            usage_limit: 25,
            start_date: new Date(),
            end_date: null,
            active: false
          }
        ]);
        console.log('Seeded dummy coupons.');
      } else {
        console.log(`Coupons already present (${count}), skipping seed.`);
      }
    } catch (seedErr) {
      console.log('Coupon seed failed:', seedErr.message);
    }

    // Seed dummy reviews if none exist
    try {
      const reviewCount = await Review.count();
      if (reviewCount === 0) {
        const products = await Product.findAll({ limit: 3, order: [['id', 'ASC']] });
        const customers = await User.findAll({ limit: 3, order: [['id', 'ASC']] });
        const wholesalers = await Wholesaler.findAll({ limit: 2, order: [['id', 'ASC']] });

        if (products.length === 0) {
          console.log('No products found, skipping review seed.');
        } else {
          const data = [];
          // Customer reviews
          if (customers.length > 0) {
            data.push({
              product_id: products[0].id,
              customer_id: customers[0].id,
              rating: 5,
              comment: 'Excellent product quality and fast delivery!',
              status: 'approved'
            });
            if (products[1]) {
              data.push({
                product_id: products[1].id,
                customer_id: customers[0].id,
                rating: 4,
                comment: 'Good value for money.',
                status: 'pending'
              });
            }
            if (products[2] && customers[1]) {
              data.push({
                product_id: products[2].id,
                customer_id: customers[1].id,
                rating: 2,
                comment: 'Packaging was damaged on arrival.',
                status: 'rejected'
              });
            }
          }
          // Wholesaler reviews
          if (wholesalers.length > 0) {
            data.push({
              product_id: products[0].id,
              wholesaler_id: wholesalers[0].id,
              rating: 5,
              comment: 'Bulk order went smoothly, consistent quality.',
              status: 'approved'
            });
            if (products[1] && wholesalers[1]) {
              data.push({
                product_id: products[1].id,
                wholesaler_id: wholesalers[1].id,
                rating: 3,
                comment: 'Average experience, stock levels should improve.',
                status: 'pending'
              });
            }
          }

          if (data.length > 0) {
            await Review.bulkCreate(data);
            console.log(`Seeded ${data.length} dummy reviews.`);
          } else {
            console.log('No users/wholesalers found to attach reviews, skipping review seed.');
          }
        }
      } else {
        console.log(`Reviews already present (${reviewCount}), skipping seed.`);
      }
    } catch (seedErr) {
      console.log('Review seed failed:', seedErr.message);
    }

    // Seed dummy besan products if fewer than 10 exist
    try {
      const besanCount = await Product.count({
        where: {
          name: { [Op.like]: '%Besan%' }
        }
      });

      if (besanCount < 10) {
        const [besanCategory] = await Category.findOrCreate({
          where: { category_name: 'Besan & Gram Flour' },
          defaults: {
            slug: 'besan-gram-flour',
            status: true
          }
        });

        const existingBesanProducts = await Product.findAll({
          where: {
            name: { [Op.like]: '%Besan%' }
          }
        });
        const existingNames = new Set(existingBesanProducts.map(p => p.name));

        const besanProductsData = [
          { name: 'Premium Chana Besan 500g', sku: 'BESAN-500', customer_price: 60.0, wholesaler_price: 50.0, stock: 120 },
          { name: 'Premium Chana Besan 1kg', sku: 'BESAN-1KG', customer_price: 110.0, wholesaler_price: 95.0, stock: 100 },
          { name: 'Fine Gram Flour 500g', sku: 'GRAM-500', customer_price: 55.0, wholesaler_price: 46.0, stock: 90 },
          { name: 'Fine Gram Flour 1kg', sku: 'GRAM-1KG', customer_price: 105.0, wholesaler_price: 90.0, stock: 85 },
          { name: 'Roasted Besan 500g', sku: 'RBESAN-500', customer_price: 65.0, wholesaler_price: 54.0, stock: 80 },
          { name: 'Roasted Besan 1kg', sku: 'RBESAN-1KG', customer_price: 120.0, wholesaler_price: 100.0, stock: 70 },
          { name: 'Superfine Besan for Sweets 500g', sku: 'SBESAN-500', customer_price: 75.0, wholesaler_price: 62.0, stock: 60 },
          { name: 'Superfine Besan for Sweets 1kg', sku: 'SBESAN-1KG', customer_price: 135.0, wholesaler_price: 115.0, stock: 55 },
          { name: 'Low Oil Absorb Besan 500g', sku: 'LOBESAN-500', customer_price: 70.0, wholesaler_price: 58.0, stock: 65 },
          { name: 'Low Oil Absorb Besan 1kg', sku: 'LOBESAN-1KG', customer_price: 130.0, wholesaler_price: 112.0, stock: 50 }
        ];

        const productsToCreate = besanProductsData.filter(p => !existingNames.has(p.name));

        if (productsToCreate.length > 0) {
          const createdProducts = await Product.bulkCreate(
            productsToCreate.map(p => ({
              ...p,
              category_id: besanCategory.id,
              description: 'High-quality besan made from select chana dal, ideal for snacks and sweets.',
              status: 'active'
            }))
          );

const imageUrls = [
  'uploads/premium-besan.jpg',
  'uploads/fine-gram-flour.jpg',
  'uploads/roasted-besan.jpg',
  'uploads/superfine-besan.jpg',
  'uploads/low-oil-besan.jpg'
];

          for (let i = 0; i < createdProducts.length; i++) {
            const product = createdProducts[i];
            // Find correct image based on product name
            let imageUrl = imageUrls[0]; // Default
            if (product.name.includes('Premium')) imageUrl = 'uploads/premium-besan.jpg';
            else if (product.name.includes('Fine Gram')) imageUrl = 'uploads/fine-gram-flour.jpg';
            else if (product.name.includes('Roasted')) imageUrl = 'uploads/roasted-besan.jpg';
            else if (product.name.includes('Superfine')) imageUrl = 'uploads/superfine-besan.jpg';
            else if (product.name.includes('Low Oil')) imageUrl = 'uploads/low-oil-besan.jpg';

            await ProductImage.create({
              product_id: product.id,
              image_url: imageUrl,
              is_primary: true,
              sort_order: 0
            });
          }

          console.log(`Seeded ${createdProducts.length} besan products with images.`);
        } else {
          console.log('Besan products already present, skipping seed.');
        }
      } else {
        console.log(`Besan products already present (${besanCount}), skipping seed.`);
      }
    } catch (seedErr) {
      console.log('Besan products seed failed:', seedErr.message);
    }

    // Seed communication logs (dummy)
    try {
      const logsCount = await CommunicationLog.count();
      if (logsCount === 0) {
        const someUsers = await User.findAll({ limit: 2, order: [['id', 'ASC']] });
        const someWholesalers = await Wholesaler.findAll({ limit: 2, order: [['id', 'ASC']] });
        const logs = [];
        if (someUsers[0]) {
          logs.push({
            entity_type: 'user',
            entity_id: someUsers[0].id,
            channel: 'email',
            subject: 'Welcome to Ashoka',
            message: 'Your account has been created.',
            status: 'sent',
            meta: { category: 'onboarding' }
          });
        }
        if (someUsers[1]) {
          logs.push({
            entity_type: 'user',
            entity_id: someUsers[1].id,
            channel: 'sms',
            subject: null,
            message: 'Your OTP is 123456',
            status: 'sent',
            meta: { category: 'otp' }
          });
        }
        if (someWholesalers[0]) {
          logs.push({
            entity_type: 'wholesaler',
            entity_id: someWholesalers[0].id,
            channel: 'email',
            subject: 'Verification Pending',
            message: 'Please provide GST documentation.',
            status: 'sent',
            meta: { category: 'verification' }
          });
        }
        if (logs.length > 0) {
          await CommunicationLog.bulkCreate(logs);
          console.log(`Seeded ${logs.length} communication logs.`);
        } else {
          console.log('No users/wholesalers to seed communication logs.');
        }
      } else {
        console.log(`Communication logs already present (${logsCount}), skipping seed.`);
      }
    } catch (seedErr) {
      console.log('Communication logs seed failed:', seedErr.message);
    }

  dbInitialized = true;
  app.locals.dbReady = true;
};

const startServer = async () => {
  startHttpServer();
  app.locals.dbReady = false;

  while (!dbInitialized) {
    try {
      await initDbAndSeed();
    } catch (error) {
      app.locals.dbReady = false;
      console.error('Database init failed:', error.message || error);
      await new Promise((resolve) => setTimeout(resolve, 10000));
    }
  }
};

startServer();
