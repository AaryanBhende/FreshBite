import express from 'express';
import {
  getItemReviews,
  getReviewEligibility,
  createItemReview,
  getAdminReviews,
  moderateReview,
} from '../controllers/ratingController.js';
import { verifyAdmin, verifyToken } from '../middleware/authMiddleware.js';

const router = express.Router();

// Public item reviews; GET accepts ?page=N&limit=N (default page 1, 5 reviews)
router.get('/item/:itemId', getItemReviews);
router.get('/item/:itemId/eligibility', verifyToken, getReviewEligibility);

// Only authenticated users with a completed order containing this item may review it.
router.post('/item/:itemId', verifyToken, createItemReview);

// Admin moderation routes
router.get('/admin', verifyAdmin, getAdminReviews);
router.put('/admin/:id/moderate', verifyAdmin, moderateReview);

export default router;
