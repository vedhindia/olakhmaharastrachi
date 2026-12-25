const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

const Product = sequelize.define('Product', {
  id: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true,
  },
  name: {
    type: DataTypes.STRING(255),
    allowNull: false,
  },
  description: {
    type: DataTypes.TEXT,
    allowNull: true,
  },
  sku: {
    type: DataTypes.STRING(100),
    allowNull: true,
    unique: true,
  },
  category_id: {
    type: DataTypes.INTEGER,
    allowNull: false,
    references: {
        model: 'categories',
        key: 'id'
    }
  },
  customer_price: {
    type: DataTypes.DECIMAL(10, 2),
    allowNull: true,
  },
  wholesaler_price: {
    type: DataTypes.DECIMAL(10, 2),
    allowNull: true,
  },
  min_order_qty: {
    type: DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 12,
    comment: 'Minimum quantity a wholesaler must order per product',
  },
  stock: {
    type: DataTypes.INTEGER,
    defaultValue: 0,
  },

    // Shipping Details
  weight: {
    type: DataTypes.DECIMAL(10, 3),
    allowNull: true,
    comment: 'Product weight in KG',
  },
  length: {
    type: DataTypes.DECIMAL(10, 2),
    allowNull: true,
    comment: 'Product length in CM',
  },
  width: {
    type: DataTypes.DECIMAL(10, 2),
    allowNull: true,
    comment: 'Product width in CM',
  },
  height: {
    type: DataTypes.DECIMAL(10, 2),
    allowNull: true,
    comment: 'Product height in CM',
  },
  created_by: {
    type: DataTypes.INTEGER,
    allowNull: true,
    references: {
      model: 'admin_users', // Mapping to existing admin_users table instead of 'users' to prevent crash
      key: 'id'
    }
  },
  status: {
    type: DataTypes.ENUM('active', 'inactive'),
    defaultValue: 'active',
  },
}, {
  tableName: 'products',
  underscored: true,
  timestamps: true,
  createdAt: 'created_at',
  updatedAt: 'updated_at',



});


module.exports = Product;
