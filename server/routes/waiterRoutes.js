import express from 'express';
import {
  createWaiterTableOrder,
  getWaiterTableOrders,
  getWaiterTables,
  markWaiterItemServed,
  requestWaiterTableBill,
  takeoverWaiterTable,
  untakeoverWaiterTable,
  cancelWaiterOrderItem,
} from '../controllers/waiterController.js';
import { verifyWaiter } from '../middleware/authMiddleware.js';
import asyncHandler from '../middleware/asyncHandler.js';

const router = express.Router();

router.use(verifyWaiter);
router.get('/tables', asyncHandler(getWaiterTables));
router.get('/tables/:tableId/orders', asyncHandler(getWaiterTableOrders));
router.post('/tables/:tableId/orders', asyncHandler(createWaiterTableOrder));
router.put('/orders/items/:itemId/served', asyncHandler(markWaiterItemServed));
router.put('/orders/items/:itemId/cancel', asyncHandler(cancelWaiterOrderItem));
router.post('/tables/:tableId/request-bill', asyncHandler(requestWaiterTableBill));
router.post('/tables/:tableId/takeover', asyncHandler(takeoverWaiterTable));
router.post('/tables/:tableId/untakeover', asyncHandler(untakeoverWaiterTable));

export default router;
