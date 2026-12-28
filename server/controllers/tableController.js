import pool from '../config/db.js';
import { recordTableStatusChange } from '../utils/dineInAudit.js';
import { resolveShiftInput, SHIFT_OVERLAP_SQL } from '../utils/reservationShifts.js';

export const getTables = async (req, res) => {
  try {
    const [rows] = await pool.query(
      'SELECT id, table_number, zone, capacity FROM `tables` ORDER BY FIELD(zone, \'Indoor\', \'Patio\', \'Bar\'), id'
    );
    res.json({ tables: rows });
  } catch (error) {
    console.error('getTables error:', error);
    res.status(500).json({ error: error.message });
  }
};

export const getTableAvailability = async (req, res) => {
  const { date, shift, time_slot: timeSlot } = req.query;
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(String(date))) {
    return res.status(400).json({ error: 'Query parameter date must use YYYY-MM-DD.' });
  }
  const { shift: shiftDef, error: shiftError } = resolveShiftInput({ shift, time_slot: timeSlot });
  if (shiftError) {
    return res.status(400).json({ error: shiftError });
  }

  try {
    const [rows] = await pool.query(
      `SELECT t.id, t.table_number, t.zone, t.capacity,
              t.assigned_waiter_id, w.name AS assigned_waiter_name,
              r.reservation_id, r.guest_name, r.reservation_time, r.reservation_end_time,
              CASE WHEN r.has_occupied = 1 THEN 'Occupied'
                   WHEN r.reservation_id IS NOT NULL THEN 'Booked' ELSE 'Free' END AS table_status
       FROM \`tables\` t
       LEFT JOIN users w ON w.id = t.assigned_waiter_id
       LEFT JOIN (
         SELECT table_id, MAX(reservation_id) AS reservation_id, MAX(guest_name) AS guest_name,
                MAX(COALESCE(start_time, TIME(time_slot))) AS reservation_time,
                MAX(COALESCE(end_time, ADDTIME(TIME(time_slot), '01:00:00'))) AS reservation_end_time,
                MAX(status = 'Seated') AS has_occupied
         FROM (
           SELECT r.id AS reservation_id, r.table_id, r.guest_name, r.time_slot, r.start_time, r.end_time, r.status
           FROM reservations r WHERE r.table_id IS NOT NULL AND r.reservation_date = ?
             AND ${SHIFT_OVERLAP_SQL}
             AND r.status IN ('Pending', 'Confirmed', 'Seated')
           UNION ALL
           SELECT r.id, rt.table_id, r.guest_name, r.time_slot, r.start_time, r.end_time, r.status
           FROM reservations r JOIN reservation_tables rt ON rt.reservation_id = r.id
           WHERE r.reservation_date = ?
             AND ${SHIFT_OVERLAP_SQL}
             AND r.status IN ('Pending', 'Confirmed', 'Seated')
         ) assigned
         GROUP BY table_id
       ) r ON r.table_id = t.id
       ORDER BY FIELD(t.zone, 'Indoor', 'Patio', 'Bar'), t.id`,
      [
        date, shiftDef.code, shiftDef.end_time, shiftDef.start_time,
        date, shiftDef.code, shiftDef.end_time, shiftDef.start_time,
      ]
    );
    res.json({
      date,
      shift: shiftDef.code,
      shift_label: shiftDef.label,
      start_time: shiftDef.start_time,
      end_time: shiftDef.end_time,
      tables: rows,
    });
  } catch (error) {
    console.error('getTableAvailability error:', error);
    res.status(500).json({ error: error.message });
  }
};

const VALID_SERVICE_STATUSES = new Set(['available', 'occupied', 'billing', 'cleaning']);

export const getAdminTableAssignments = async (_req, res) => {
  const [[rows], [waiters]] = await Promise.all([
    pool.query(
      `SELECT t.id, t.table_number, t.zone, t.capacity,
              t.assigned_waiter_id, w.name AS assigned_waiter_name,
              t.service_status, ds.id AS dining_session_id, ds.status AS session_status
       FROM \`tables\` t
       LEFT JOIN users w ON w.id = t.assigned_waiter_id
       LEFT JOIN dining_sessions ds ON ds.id = (
         SELECT ds2.id
         FROM dining_sessions ds2
         WHERE ds2.table_id = t.id AND ds2.status IN ('open', 'billing')
         ORDER BY ds2.id DESC
         LIMIT 1
       )
       ORDER BY FIELD(t.zone, 'Indoor', 'Patio', 'Bar'), t.id`
    ),
    pool.query(
      "SELECT id, name, email FROM users WHERE role = 'waiter' ORDER BY name ASC"
    ),
  ]);

  const byWaiter = new Map(waiters.map((w) => [w.id, { ...w, tables: [] }]));
  const unassignedTables = [];
  for (const table of rows) {
    if (table.assigned_waiter_id && byWaiter.has(table.assigned_waiter_id)) {
      byWaiter.get(table.assigned_waiter_id).tables.push(table);
    } else {
      unassignedTables.push(table);
    }
  }

  res.json({
    tables: rows,
    waiters: [...byWaiter.values()],
    unassigned_tables: unassignedTables,
  });
};

export const assignTableWaiter = async (req, res) => {
  const tableId = Number(req.params.tableId);
  if (!Number.isInteger(tableId) || tableId < 1) {
    return res.status(400).json({ error: 'Invalid table ID.' });
  }

  const rawWaiterId = req.body?.waiter_id;
  const waiterId = rawWaiterId === null || rawWaiterId === undefined || String(rawWaiterId).trim() === ''
    ? null
    : String(rawWaiterId).trim();

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    const [tables] = await connection.query(
      'SELECT id, assigned_waiter_id FROM `tables` WHERE id = ? FOR UPDATE',
      [tableId]
    );
    if (!tables.length) {
      await connection.rollback();
      return res.status(404).json({ error: 'Table not found.' });
    }
    const previousWaiterId = tables[0].assigned_waiter_id || null;

    if (waiterId) {
      const [waiters] = await connection.query(
        "SELECT id, name FROM users WHERE id = ? AND role = 'waiter'",
        [waiterId]
      );
      if (!waiters.length) {
        await connection.rollback();
        return res.status(400).json({ error: 'Selected user is not a valid waiter account.' });
      }
    }

    if (previousWaiterId !== waiterId) {
      await connection.query(
        'UPDATE table_assignments SET is_active = 0, ended_at = CURRENT_TIMESTAMP WHERE table_id = ? AND is_active = 1',
        [tableId]
      );
      const action = !waiterId ? 'unassign' : previousWaiterId ? 'reassign' : 'assign';
      await connection.query(
        `INSERT INTO table_assignments (table_id, waiter_id, assigned_by_user_id, action, is_active, ended_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [
          tableId,
          waiterId || previousWaiterId,
          req.user.id,
          action,
          waiterId ? 1 : 0,
          waiterId ? null : new Date(),
        ]
      );
      await connection.query(
        'UPDATE `tables` SET assigned_waiter_id = ? WHERE id = ?',
        [waiterId, tableId]
      );
    }

    const [[updated]] = await connection.query(
      `SELECT t.id, t.table_number, t.zone, t.capacity,
              t.assigned_waiter_id, w.name AS assigned_waiter_name,
              t.service_status
       FROM \`tables\` t
       LEFT JOIN users w ON w.id = t.assigned_waiter_id
       WHERE t.id = ?`,
      [tableId]
    );

    await connection.commit();
    res.json({
      success: true,
      message: waiterId ? 'Waiter assigned to table.' : 'Waiter unassigned from table.',
      table: updated,
    });
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};

export const bulkAssignTableWaiters = async (req, res) => {
  const rawTableIds = Array.isArray(req.body?.table_ids) ? req.body.table_ids : [];
  const tableIds = [...new Set(rawTableIds.map(Number))];
  if (!tableIds.length || tableIds.some((id) => !Number.isInteger(id) || id < 1)) {
    return res.status(400).json({ error: 'table_ids must be a non-empty array of valid table IDs.' });
  }

  const rawWaiterId = req.body?.waiter_id;
  const waiterId = rawWaiterId === null || rawWaiterId === undefined || String(rawWaiterId).trim() === ''
    ? null
    : String(rawWaiterId).trim();

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    if (waiterId) {
      const [waiters] = await connection.query(
        "SELECT id FROM users WHERE id = ? AND role = 'waiter'",
        [waiterId]
      );
      if (!waiters.length) {
        await connection.rollback();
        return res.status(400).json({ error: 'Selected user is not a valid waiter account.' });
      }
    }

    const [tables] = await connection.query(
      'SELECT id, assigned_waiter_id FROM `tables` WHERE id IN (?) FOR UPDATE',
      [tableIds]
    );
    if (tables.length !== tableIds.length) {
      await connection.rollback();
      return res.status(404).json({ error: 'One or more selected tables do not exist.' });
    }

    for (const table of tables) {
      const previousWaiterId = table.assigned_waiter_id || null;
      if (previousWaiterId === waiterId) continue;

      await connection.query(
        'UPDATE table_assignments SET is_active = 0, ended_at = CURRENT_TIMESTAMP WHERE table_id = ? AND is_active = 1',
        [table.id]
      );
      await connection.query(
        `INSERT INTO table_assignments (table_id, waiter_id, assigned_by_user_id, action, is_active, ended_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [
          table.id,
          waiterId || previousWaiterId,
          req.user.id,
          waiterId ? 'bulk_assign' : 'unassign',
          waiterId ? 1 : 0,
          waiterId ? null : new Date(),
        ]
      );
      await connection.query(
        'UPDATE `tables` SET assigned_waiter_id = ? WHERE id = ?',
        [waiterId, table.id]
      );
    }

    await connection.commit();
    res.json({
      success: true,
      message: waiterId
        ? `${tableIds.length} table(s) assigned to waiter.`
        : `${tableIds.length} table(s) unassigned.`,
      table_ids: tableIds,
      waiter_id: waiterId,
    });
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};

export const getAdminAssignmentHistory = async (req, res) => {
  const requestedDate = req.query.date == null ? '' : String(req.query.date);
  if (requestedDate && (!/^\d{4}-\d{2}-\d{2}$/.test(requestedDate) || Number.isNaN(new Date(`${requestedDate}T00:00:00Z`).getTime()) || new Date(`${requestedDate}T00:00:00Z`).toISOString().slice(0, 10) !== requestedDate)) {
    return res.status(400).json({ error: 'Query parameter date must use YYYY-MM-DD.' });
  }
  const requestedShift = req.query.shift == null ? '' : String(req.query.shift).trim().toLowerCase();
  if (requestedShift && !['lunch', 'dinner'].includes(requestedShift)) {
    return res.status(400).json({ error: "Query parameter shift must be 'lunch' or 'dinner'." });
  }
  const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
  const limit = Math.min(50, Math.max(1, Number.parseInt(req.query.limit, 10) || 20));
  const offset = (page - 1) * limit;

  const conditions = [];
  const params = [];
  if (req.query.table_id) {
    const tid = Number(req.query.table_id);
    if (!Number.isInteger(tid) || tid < 1) return res.status(400).json({ error: 'Invalid table_id filter.' });
    conditions.push('ta.table_id = ?');
    params.push(tid);
  }
  if (req.query.waiter_id) {
    conditions.push('ta.waiter_id = ?');
    params.push(String(req.query.waiter_id).trim());
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

  const [[countRow]] = await pool.query(
    `SELECT COUNT(*) AS total FROM table_assignments ta ${where}`,
    params
  );
  const total = Number(countRow?.total || 0);

  const [rows] = await pool.query(
    `SELECT ta.id, ta.table_id, t.table_number, t.zone AS table_zone,
            ta.waiter_id, w.name AS waiter_name,
            ta.assigned_by_user_id, a.name AS assigned_by_name,
            ta.action, ta.is_active, ta.assigned_at, ta.ended_at,
            (SELECT r.reservation_date FROM reservations r
             WHERE r.table_id = ta.table_id AND r.reservation_date = DATE(ta.assigned_at)
             ORDER BY r.created_at DESC LIMIT 1) AS reservation_date,
            (SELECT COALESCE(r.shift_code, CASE WHEN COALESCE(r.start_time, TIME(r.time_slot)) < '16:00:00' THEN 'lunch' ELSE 'dinner' END)
             FROM reservations r WHERE r.table_id = ta.table_id AND r.reservation_date = DATE(ta.assigned_at)
             ORDER BY r.created_at DESC LIMIT 1) AS shift_code
     FROM table_assignments ta
     JOIN \`tables\` t ON t.id = ta.table_id
     LEFT JOIN users w ON w.id = ta.waiter_id
     LEFT JOIN users a ON a.id = ta.assigned_by_user_id
     ${where}
     ORDER BY ta.assigned_at DESC, ta.id DESC
     LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );

  let takeovers = [];
  if (String(req.query.include_takeovers ?? 'true').toLowerCase() !== 'false') {
    try {
      const takeoverConditions = [];
      const takeoverParams = [];
      if (req.query.table_id) { takeoverConditions.push('tl.table_id = ?'); takeoverParams.push(Number(req.query.table_id)); }
      const [logs] = await pool.query(
        `SELECT tl.id, tl.table_id, t.table_number, t.zone AS table_zone, tl.reservation_id,
                tl.reservation_date, tl.shift_code, tl.previous_waiter_id,
                pw.name AS previous_waiter_name, tl.new_waiter_id, nw.name AS waiter_name,
                tl.acted_by_user_id, au.name AS acted_by_name, tl.note, tl.created_at
         FROM table_takeover_logs tl
         LEFT JOIN \`tables\` t ON t.id = tl.table_id
         LEFT JOIN users pw ON pw.id = tl.previous_waiter_id
         LEFT JOIN users nw ON nw.id = tl.new_waiter_id
         LEFT JOIN users au ON au.id = tl.acted_by_user_id
         ${takeoverConditions.length ? `WHERE ${takeoverConditions.join(' AND ')}` : ''}
         ORDER BY tl.created_at DESC, tl.id DESC LIMIT ?`,
        [...takeoverParams, limit]
      );
      takeovers = logs.map((row) => ({ ...row, source: 'takeover', action: 'reassign', assigned_by_name: row.acted_by_name, assigned_at: row.created_at }));
    } catch (error) {
      // Older installations may not yet have the optional takeover log table.
      if (error.code !== 'ER_NO_SUCH_TABLE') throw error;
    }
  }

  let history = [...rows.map((r) => ({ ...r, is_active: Boolean(r.is_active) })), ...takeovers];
  if (requestedDate) history = history.filter((row) => String(row.reservation_date || '').slice(0, 10) === requestedDate);
  if (requestedShift) history = history.filter((row) => row.shift_code === requestedShift);
  history.sort((a, b) => new Date(b.assigned_at || b.created_at).getTime() - new Date(a.assigned_at || a.created_at).getTime());
  history = history.slice(0, limit);

  res.json({
    history,
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
  });
};

export const getTableAuditLogs = async (req, res) => {
  const tableId = req.params.tableId || req.query.table_id;
  const sessionId = req.query.session_id;
  const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit, 10) || 40));

  const statusWhere = [];
  const statusParams = [];
  const activityWhere = [];
  const activityParams = [];
  const takeoverWhere = [];
  const takeoverParams = [];

  if (tableId) {
    const tid = Number(tableId);
    if (!Number.isInteger(tid) || tid < 1) return res.status(400).json({ error: 'Invalid table_id.' });
    statusWhere.push('tsh.table_id = ?');
    statusParams.push(tid);
    activityWhere.push('oa.table_id = ?');
    activityParams.push(tid);
    takeoverWhere.push('tl.table_id = ?');
    takeoverParams.push(tid);
  }
  if (sessionId) {
    const sid = Number(sessionId);
    if (!Number.isInteger(sid) || sid < 1) return res.status(400).json({ error: 'Invalid session_id.' });
    statusWhere.push('tsh.dining_session_id = ?');
    statusParams.push(sid);
    activityWhere.push('oa.dining_session_id = ?');
    activityParams.push(sid);
  }

  const [statusHistory, orderActivity, takeoverLogs] = await Promise.all([
    pool.query(
      `SELECT tsh.id, tsh.table_id, t.table_number, t.zone AS table_zone,
              tsh.dining_session_id, tsh.previous_status, tsh.new_status,
              tsh.changed_by_user_id, u.name AS changed_by_name, u.role AS changed_by_role,
              tsh.reason, tsh.changed_at
       FROM table_status_history tsh
       JOIN \`tables\` t ON t.id = tsh.table_id
       LEFT JOIN users u ON u.id = tsh.changed_by_user_id
       ${statusWhere.length ? `WHERE ${statusWhere.join(' AND ')}` : ''}
       ORDER BY tsh.changed_at DESC, tsh.id DESC
       LIMIT ?`,
      [...statusParams, limit]
    ).then((r) => r[0]),
    pool.query(
      `SELECT oa.id, oa.order_id, oa.dining_session_id, oa.table_id,
              t.table_number, t.zone AS table_zone,
              oa.actor_user_id, u.name AS actor_name, oa.actor_role,
              oa.event_type, oa.metadata_json, oa.created_at
       FROM order_activity oa
       LEFT JOIN \`tables\` t ON t.id = oa.table_id
       LEFT JOIN users u ON u.id = oa.actor_user_id
       ${activityWhere.length ? `WHERE ${activityWhere.join(' AND ')}` : ''}
       ORDER BY oa.created_at DESC, oa.id DESC
       LIMIT ?`,
      [...activityParams, limit]
    ).then((r) => r[0]),
    pool.query(
      `SELECT tl.id, tl.reservation_id, tl.table_id, tl.reservation_date, tl.shift_code,
              tl.previous_waiter_id, pw.name AS previous_waiter_name,
              tl.new_waiter_id, nw.name AS new_waiter_name,
              tl.acted_by_user_id, au.name AS acted_by_name, tl.note, tl.created_at
       FROM table_takeover_logs tl
       LEFT JOIN users pw ON pw.id = tl.previous_waiter_id
       LEFT JOIN users nw ON nw.id = tl.new_waiter_id
       LEFT JOIN users au ON au.id = tl.acted_by_user_id
       ${takeoverWhere.length ? `WHERE ${takeoverWhere.join(' AND ')}` : ''}
       ORDER BY tl.created_at DESC, tl.id DESC
       LIMIT ?`,
      [...takeoverParams, limit]
    ).then((r) => r[0]),
  ]);

  res.json({
    status_history: statusHistory,
    order_activity: orderActivity,
    takeover_logs: takeoverLogs,
  });
};

export const updateTableServiceStatus = async (req, res) => {
  const tableId = Number(req.params.tableId);
  if (!Number.isInteger(tableId) || tableId < 1) {
    return res.status(400).json({ error: 'Invalid table ID.' });
  }

  const serviceStatus = String(req.body?.service_status || '').trim().toLowerCase();
  if (!VALID_SERVICE_STATUSES.has(serviceStatus)) {
    return res.status(400).json({ error: 'service_status must be available, occupied, billing, or cleaning.' });
  }

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [tables] = await connection.query(
      'SELECT id, service_status FROM `tables` WHERE id = ? FOR UPDATE',
      [tableId]
    );
    if (!tables.length) {
      await connection.rollback();
      return res.status(404).json({ error: 'Table not found.' });
    }
    const previousStatus = tables[0].service_status;

    await connection.query(
      'UPDATE `tables` SET service_status = ? WHERE id = ?',
      [serviceStatus, tableId]
    );
    await recordTableStatusChange(connection, {
      tableId,
      previousStatus,
      newStatus: serviceStatus,
      changedByUserId: req.user.id,
      reason: req.body?.reason ? String(req.body.reason).slice(0, 255) : 'admin_manual_update',
    });

    const [[updated]] = await connection.query(
      `SELECT t.id, t.table_number, t.zone, t.capacity,
              t.assigned_waiter_id, w.name AS assigned_waiter_name,
              t.service_status
       FROM \`tables\` t
       LEFT JOIN users w ON w.id = t.assigned_waiter_id
       WHERE t.id = ?`,
      [tableId]
    );

    await connection.commit();
    res.json({
      success: true,
      message: 'Table service status updated.',
      table: updated,
    });
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};
