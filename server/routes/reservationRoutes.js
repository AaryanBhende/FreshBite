import express from 'express';
import {
  getAvailability,
  createReservation,
  getUserReservations,
  cancelUserReservation,
  getAdminReservations,
  updateReservationStatus,
  createWalkInReservation,
  takeoverReservation,
} from '../controllers/reservationController.js';
import { verifyToken, verifyAdmin, optionalAuth } from '../middleware/authMiddleware.js';
import asyncHandler from '../middleware/asyncHandler.js';

// Staff-only guard (admin/operator/waiter) that preserves the existing 401/403 Bearer contract.
const verifyStaff = (req, res, next) => {
  verifyToken(req, res, () => {
    if (req.user && ['admin', 'operator', 'waiter'].includes(req.user.role)) return next();
    return res.status(403).json({ error: 'Access denied. Staff privileges required.' });
  });
};

// Operator management guard (operator/admin) mirroring the admin reservation contract:
// verifyToken supplies the 401 (no token) / 403 (invalid token) contract, and roles outside
// operator/admin are rejected with the same { error } JSON shape as verifyAdmin/verifyOperator.
const verifyOperatorAccess = (req, res, next) => {
  verifyToken(req, res, () => {
    if (req.user && ['admin', 'operator'].includes(req.user.role)) return next();
    return res.status(403).json({ error: 'Access denied. Operator privileges required.' });
  });
};

const router = express.Router();

// 1. Availability check endpoint (public, used by customer booking form)
router.get('/availability', getAvailability);

// 2. Customer booking endpoint (optional JWT: logs user_id if authenticated, or allows guest booking)
router.post('/', optionalAuth, asyncHandler(createReservation));

// 3. Authenticated customer reservation history
router.get('/user', verifyToken, getUserReservations);
router.put('/:id/cancel', verifyToken, cancelUserReservation);

// 3b. Table takeover (staff): reassign an active booking/table to the caller with an audit trail.
router.post('/:id/takeover', verifyStaff, asyncHandler(takeoverReservation));

// 4. Admin Management Endpoints
router.get('/admin', verifyAdmin, getAdminReservations);
router.post('/admin/walkin', verifyAdmin, asyncHandler(createWalkInReservation));
router.put('/admin/:id/status', verifyAdmin, updateReservationStatus);

// 5. Operator Management Endpoints (operator/admin) reusing the admin controller logic
// so operators get identical reservation reads/mutations without weakening the /admin guards.
router.get('/operator', verifyOperatorAccess, getAdminReservations);
router.post('/operator/walkin', verifyOperatorAccess, asyncHandler(createWalkInReservation));
router.put('/operator/:id/status', verifyOperatorAccess, updateReservationStatus);

export default router;
