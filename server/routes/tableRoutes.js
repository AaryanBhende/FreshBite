import express from 'express';
import {
  assignTableWaiter,
  bulkAssignTableWaiters,
  getAdminAssignmentHistory,
  getAdminTableAssignments,
  getTableAuditLogs,
  getTableAvailability,
  getTables,
  updateTableServiceStatus,
} from '../controllers/tableController.js';
import { verifyAdmin, verifyToken } from '../middleware/authMiddleware.js';
import asyncHandler from '../middleware/asyncHandler.js';

const verifyStaffAudit = (req, res, next) => {
  verifyToken(req, res, () => {
    if (req.user && ['admin', 'operator', 'waiter'].includes(req.user.role)) return next();
    return res.status(403).json({ error: 'Access denied. Staff privileges required.' });
  });
};

const router = express.Router();
router.get('/', getTables);
router.get('/availability', getTableAvailability);
router.get('/admin/assignments', verifyAdmin, asyncHandler(getAdminTableAssignments));
router.put('/admin/assignments/bulk', verifyAdmin, asyncHandler(bulkAssignTableWaiters));
router.get('/admin/assignment-history', verifyAdmin, asyncHandler(getAdminAssignmentHistory));
router.get('/admin/audit', verifyAdmin, asyncHandler(getTableAuditLogs));
router.get('/:tableId/audit', verifyStaffAudit, asyncHandler(getTableAuditLogs));
router.put('/:tableId/assign-waiter', verifyAdmin, asyncHandler(assignTableWaiter));
router.put('/:tableId/service-status', verifyAdmin, asyncHandler(updateTableServiceStatus));
export default router;
