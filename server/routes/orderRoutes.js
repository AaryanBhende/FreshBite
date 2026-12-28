import express from 'express';
import {
  getOrders,
  createOrder,
  updateOrder,
  deleteOrder,
  getUserOrders,
  getOrderStatus,
  markDeliveryFailureRead, markDeliveryPickedUp, getDriverOrders, getDriverOrderHistory, getDriverAnalytics, updateDriverDelivery,
  generateDeliveryOtp, verifyDeliveryOtp, verifyDeliveryOtpByDriver, getDriverAvailability, updateDriverAvailability,
  submitDeliveryFeedback,
} from '../controllers/orderController.js';
import { verifyToken, verifyAdmin, verifyDriver, optionalAuth } from '../middleware/authMiddleware.js';
import asyncHandler from '../middleware/asyncHandler.js';

const router = express.Router();

// Admin order management and delivery failure notifications
router.get('/', verifyAdmin, getOrders);
router.put('/:orderId/failure-read', verifyAdmin, markDeliveryFailureRead);
router.put('/:orderId/picked-up', verifyAdmin, asyncHandler(markDeliveryPickedUp));
router.get('/driver/analytics', verifyDriver, getDriverAnalytics);
router.get('/driver/history', verifyDriver, getDriverOrderHistory);
router.get('/driver/assigned', verifyDriver, getDriverOrders);
router.get('/driver/availability', verifyDriver, getDriverAvailability);
router.put('/driver/availability', verifyDriver, updateDriverAvailability);
router.post('/driver/:orderId/delivery-otp', verifyDriver, asyncHandler(generateDeliveryOtp));
router.post('/driver/:orderId/verify-delivery-otp', verifyDriver, asyncHandler(verifyDeliveryOtpByDriver));
router.put('/driver/:orderId/status', verifyDriver, asyncHandler(updateDriverDelivery));
router.post('/', optionalAuth, asyncHandler(createOrder));
router.put('/:id', verifyAdmin, updateOrder);
router.delete('/:id', verifyAdmin, deleteOrder);

// Authenticated user routes — MUST be before '/:id' wildcard
router.get('/user', verifyToken, getUserOrders);
router.get('/status/:orderId', verifyToken, getOrderStatus);
router.post('/:orderId/verify-delivery-otp', verifyToken, asyncHandler(verifyDeliveryOtp));
router.post('/:orderId/delivery-feedback', verifyToken, asyncHandler(submitDeliveryFeedback));

export default router;
