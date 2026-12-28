import express from 'express';
import {
  completeDineInSessionPayment,
  completeTakeoutPayment,
  confirmDeliveryPickup,
  generateDineInSessionBill,
  generateTakeoutBill,
  generateTakeoutKot,
  getDeliveryOrders,
  getDineInSessions,
  getTakeoutOrders,
  markDeliveryReady,
  markDineInItemDone,
  markTableAvailable,
} from '../controllers/operatorController.js';
import { verifyOperator } from '../middleware/authMiddleware.js';
import asyncHandler from '../middleware/asyncHandler.js';

const router = express.Router();

router.use(verifyOperator);
router.get('/takeout-orders', asyncHandler(getTakeoutOrders));
router.get('/delivery-orders', asyncHandler(getDeliveryOrders));
router.get('/dine-in-sessions', asyncHandler(getDineInSessions));
router.post('/orders/:orderId/kot', asyncHandler(generateTakeoutKot));
router.post('/orders/:orderId/bill', asyncHandler(generateTakeoutBill));
router.post('/orders/:orderId/ready', asyncHandler(markDeliveryReady));
router.post('/orders/:orderId/pickup', asyncHandler(confirmDeliveryPickup));
router.post('/orders/:orderId/complete-payment', asyncHandler(completeTakeoutPayment));
router.post('/orders/:orderId/items/:itemId/done', asyncHandler(markDineInItemDone));
router.post('/sessions/:sessionId/bill', asyncHandler(generateDineInSessionBill));
router.post('/sessions/:sessionId/complete-payment', asyncHandler(completeDineInSessionPayment));
router.post('/tables/:tableId/mark-available', asyncHandler(markTableAvailable));

export default router;
