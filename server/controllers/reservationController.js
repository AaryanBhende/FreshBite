import pool from '../config/db.js';
import {
  SHIFT_LIST,
  SHIFT_OVERLAP_SQL,
  deriveShiftFromReservation,
  resolveShiftInput,
} from '../utils/reservationShifts.js';
import { evaluateMultiTableMinimums, getRecommendedTables, isValidGuestCount } from '../utils/reservationRules.js';

const toMinutes = (timeStr) => {
  const parts = String(timeStr || '00:00').split(':').map(Number);
  return (parts[0] || 0) * 60 + (parts[1] || 0);
};

const enrichReservationShift = (row) => {
  const shiftDef = deriveShiftFromReservation(row);
  if (shiftDef) {
    row.shift_code = row.shift_code || shiftDef.code;
    row.shift = shiftDef.code;
    row.shift_label = shiftDef.label;
    row.start_time = row.start_time || shiftDef.start_time;
    row.end_time = row.end_time || shiftDef.end_time;
    row.time_slot = row.time_slot || shiftDef.time_slot;
  } else {
    row.shift_code = row.shift_code || null;
    row.shift = row.shift_code;
    row.shift_label = null;
  }
  return row;
};

const parseTableIds = (table_ids, table_id) => {
  const raw = Array.isArray(table_ids) ? table_ids : (table_id == null || table_id === '' ? [] : [table_id]);
  const ids = [...new Set(raw.map(Number))].sort((a, b) => a - b);
  return ids.length && ids.every((id) => Number.isInteger(id) && id > 0) ? ids : null;
};

const saveReservationTables = async (connection, reservationId, tableIds) => {
  for (const tableId of tableIds) {
    await connection.query('INSERT INTO reservation_tables (reservation_id, table_id) VALUES (?, ?)', [reservationId, tableId]);
  }
};

const findConflictingReservation = async (connection, tableIds, reservationDate, shiftDef) => {
  for (const tableId of tableIds) {
    const [conflicts] = await connection.query(
      `SELECT r.id FROM reservations r LEFT JOIN reservation_tables rt ON rt.reservation_id = r.id
       WHERE (r.table_id = ? OR rt.table_id = ?) AND r.reservation_date = ?
       AND ${SHIFT_OVERLAP_SQL}
       AND r.status IN ('Pending', 'Confirmed', 'Seated') FOR UPDATE`,
      [tableId, tableId, reservationDate, shiftDef.code, shiftDef.end_time, shiftDef.start_time]
    );
    if (conflicts.length) return true;
  }
  return false;
};

/**
 * GET /api/reservations/availability?date=YYYY-MM-DD
 * Returns shift-level table availability for lunch and dinner on a date.
 */
export const getAvailability = async (req, res) => {
  const { date } = req.query;

  if (!date) {
    return res.status(400).json({ error: 'Query parameter date (YYYY-MM-DD) is required.' });
  }

  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date))) {
    return res.status(400).json({ error: 'Invalid date format. Use YYYY-MM-DD.' });
  }

  try {
    const [[tableCountRow]] = await pool.query('SELECT COUNT(*) AS total_tables FROM `tables`');
    const totalTables = Number(tableCountRow.total_tables);
    const [rows] = await pool.query(
      `SELECT DISTINCT assigned.table_id, assigned.shift_code, assigned.time_slot, assigned.start_time, assigned.end_time FROM (
         SELECT r.table_id, r.shift_code, r.time_slot, r.start_time, r.end_time
         FROM reservations r
         WHERE r.table_id IS NOT NULL
           AND r.reservation_date = ?
           AND r.status IN ('Pending', 'Confirmed', 'Seated')
         UNION ALL
         SELECT rt.table_id, r.shift_code, r.time_slot, r.start_time, r.end_time
         FROM reservations r
         JOIN reservation_tables rt ON rt.reservation_id = r.id
         WHERE r.reservation_date = ?
           AND r.status IN ('Pending', 'Confirmed', 'Seated')
       ) assigned`,
      [date, date]
    );

    const shifts = SHIFT_LIST.map((shiftDef) => {
      const shiftStart = toMinutes(shiftDef.start_time);
      const shiftEnd = toMinutes(shiftDef.end_time);

      const reserved = new Set(
        rows
          .filter((row) => {
            if (row.shift_code) {
              return row.shift_code === shiftDef.code;
            }
            const reservationStart = toMinutes(row.start_time || row.time_slot);
            const reservationEnd = row.end_time ? toMinutes(row.end_time) : reservationStart + 60;
            return reservationStart < shiftEnd && reservationEnd > shiftStart;
          })
          .map((row) => Number(row.table_id))
      ).size;

      const availableTables = Math.max(0, totalTables - reserved);
      return {
        code: shiftDef.code,
        label: shiftDef.label,
        start_time: shiftDef.start_time,
        end_time: shiftDef.end_time,
        available_tables: availableTables,
        total_tables: totalTables,
      };
    });

    res.json({
      date,
      capacity: totalTables,
      shifts,
    });
  } catch (error) {
    console.error('getAvailability error:', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * POST /api/reservations
 * Creates a full-shift reservation against one or more selected tables.
 */
export const createReservation = async (req, res) => {
  const {
    guest_name,
    guest_email,
    reservation_date,
    shift,
    time_slot,
    party_size,
    special_requests = '',
    table_id,
    table_ids,
  } = req.body;

  const hasPartySize = party_size !== undefined && party_size !== null && String(party_size).trim() !== '';
  if (!guest_name || !guest_email || !reservation_date || !hasPartySize || !(table_ids || table_id)) {
    return res.status(400).json({
      error: 'guest_name, guest_email, reservation_date, shift, party_size, and table_ids are required.',
    });
  }

  const { shift: shiftDef, error: shiftError } = resolveShiftInput({ shift, time_slot });
  if (shiftError) {
    return res.status(400).json({ error: shiftError });
  }

  const cleanName = String(guest_name).trim();
  const cleanEmail = String(guest_email).trim().toLowerCase();
  const numPartySize = Number(party_size);

  if (!isValidGuestCount(numPartySize)) {
    return res.status(400).json({
      error: 'Party size must be a non-negative whole number.',
    });
  }

  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(reservation_date))) {
    return res.status(400).json({ error: 'Invalid reservation_date format (YYYY-MM-DD).' });
  }

  const todayStr = new Date().toISOString().split('T')[0];
  if (reservation_date < todayStr) {
    return res.status(400).json({ error: 'Cannot book reservations in the past.' });
  }

  const userId = req.user ? req.user.id : null;
  const tableIds = parseTableIds(table_ids, table_id);
  if (!tableIds) return res.status(400).json({ error: 'table_ids must contain valid table IDs.' });

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    const [tableRows] = await connection.query(
      'SELECT id, table_number, zone, capacity FROM `tables` WHERE id IN (?) ORDER BY id FOR UPDATE',
      [tableIds]
    );
    if (tableRows.length !== tableIds.length) {
      await connection.rollback();
      return res.status(400).json({ error: 'One or more selected tables do not exist.' });
    }
    const combinedCapacity = tableRows.reduce((sum, table) => sum + Number(table.capacity), 0);
    if (numPartySize > combinedCapacity) {
      await connection.rollback();
      return res.status(400).json({ error: `Selected tables seat up to ${combinedCapacity} guests.` });
    }

    const hasConflict = await findConflictingReservation(connection, tableIds, reservation_date, shiftDef);
    if (hasConflict) {
      await connection.rollback();
      return res.status(409).json({ error: 'That table was just booked for this shift. Please choose another table.' });
    }

    // Fill selected tables in ascending table ID order, then place the remainder on
    // the next table. Every table must meet its own minimum under that allocation.
    const minimumEvaluation = evaluateMultiTableMinimums(tableRows, numPartySize);
    if (!minimumEvaluation.valid) {
      const [candidateRows] = await connection.query(
        `SELECT t.id, t.table_number, t.zone, t.capacity,
                CASE WHEN r.table_id IS NULL THEN 'Free' ELSE 'Booked' END AS table_status
         FROM \`tables\` t LEFT JOIN (
           SELECT assigned.table_id FROM (
             SELECT r.table_id FROM reservations r WHERE r.table_id IS NOT NULL AND r.reservation_date = ?
               AND ${SHIFT_OVERLAP_SQL} AND r.status IN ('Pending', 'Confirmed', 'Seated')
             UNION SELECT rt.table_id FROM reservations r JOIN reservation_tables rt ON rt.reservation_id = r.id
               WHERE r.reservation_date = ? AND ${SHIFT_OVERLAP_SQL} AND r.status IN ('Pending', 'Confirmed', 'Seated')
           ) assigned GROUP BY assigned.table_id
         ) r ON r.table_id = t.id
         ORDER BY FIELD(t.zone, 'Indoor', 'Patio', 'Bar'), t.id`,
        [reservation_date, shiftDef.code, shiftDef.end_time, shiftDef.start_time,
          reservation_date, shiftDef.code, shiftDef.end_time, shiftDef.start_time]
      );
      const recommended = getRecommendedTables(candidateRows, numPartySize);
      await connection.rollback();
      return res.status(400).json({
        error: `At least ${minimumEvaluation.min_guests_required} guests are required for the selected table${tableRows.length > 1 ? 's' : ''}.`,
        code: 'BELOW_MIN_SEATS',
        min_guests_required: minimumEvaluation.min_guests_required,
        below_minimum_table_ids: minimumEvaluation.below_minimum_table_ids,
        table_minimum_shortfalls: minimumEvaluation.table_minimum_shortfalls.map(({ table_id, assigned_guests, min_guests_required, shortfall }) => ({
          table_id: Number(table_id), assigned_guests, min_guests_required, shortfall,
        })),
        recommended_table_ids: recommended.map((table) => Number(table.id)),
      });
    }

    const reservationId = `res-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
    const status = 'Confirmed';

    await connection.query(
      `INSERT INTO reservations
       (id, user_id, guest_name, guest_email, reservation_date, time_slot, start_time, end_time, shift_code, party_size, seating_pref, special_requests, status, table_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        reservationId,
        userId,
        cleanName,
        cleanEmail,
        reservation_date,
        shiftDef.time_slot,
        shiftDef.start_time,
        shiftDef.end_time,
        shiftDef.code,
        numPartySize,
        'No Preference',
        special_requests ? String(special_requests).trim() : null,
        status,
        tableIds[0],
      ]
    );
    await saveReservationTables(connection, reservationId, tableIds);

    await connection.commit();

    res.status(201).json({
      success: true,
      message: 'Reservation booked successfully!',
      reservation: {
        id: reservationId,
        user_id: userId,
        guest_name: cleanName,
        guest_email: cleanEmail,
        reservation_date,
        shift: shiftDef.code,
        shift_code: shiftDef.code,
        shift_label: shiftDef.label,
        time_slot: shiftDef.time_slot,
        start_time: shiftDef.start_time,
        end_time: shiftDef.end_time,
        party_size: numPartySize,
        seating_pref: 'No Preference',
        special_requests,
        status,
        table_id: tableIds[0],
        table_ids: tableIds,
        table_capacity: combinedCapacity,
        tables: tableRows.map((table) => ({
          table_id: Number(table.id),
          table_number: table.table_number,
          zone: table.zone,
          capacity: Number(table.capacity),
        })),
      },
    });
  } catch (error) {
    await connection.rollback();
    console.error('createReservation error:', error);
    res.status(500).json({ error: error.message });
  } finally {
    connection.release();
  }
};

/**
 * GET /api/reservations/user
 * Returns list of reservations for the logged-in user.
 */
export const getUserReservations = async (req, res) => {
  const userId = req.user.id;
  try {
    const [rows] = await pool.query(
      `SELECT r.*, aw.name AS assigned_waiter_name
       FROM reservations r
       LEFT JOIN users aw ON aw.id = r.assigned_waiter_id
       WHERE r.user_id = ?
       ORDER BY r.reservation_date DESC, COALESCE(r.start_time, TIME(r.time_slot)) DESC, r.created_at DESC`,
      [userId]
    );
    rows.forEach(enrichReservationShift);
    if (rows.length) {
      const [assigned] = await pool.query(
        `SELECT rt.reservation_id, t.id AS table_id, t.table_number, t.zone, t.capacity
         FROM reservation_tables rt JOIN \`tables\` t ON t.id = rt.table_id
         WHERE rt.reservation_id IN (?) ORDER BY t.id`,
        [rows.map((row) => row.id)]
      );
      const assignedByReservation = new Map();
      for (const table of assigned) {
        assignedByReservation.set(table.reservation_id, [...(assignedByReservation.get(table.reservation_id) || []), table]);
      }
      rows.forEach((row) => {
        row.tables = assignedByReservation.get(row.id) || (row.table_id ? [{ table_id: row.table_id }] : []);
        row.table_ids = row.tables.map((table) => Number(table.table_id));
      });
    }
    res.json(rows);
  } catch (error) {
    console.error('getUserReservations error:', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * PUT /api/reservations/:id/cancel
 * Allows an authenticated customer to cancel their own pending/confirmed reservation.
 */
export const cancelUserReservation = async (req, res) => {
  const { id } = req.params;
  const userId = req.user.id;
  try {
    const [rows] = await pool.query(
      'SELECT id, status FROM reservations WHERE id = ? AND user_id = ?',
      [id, userId]
    );
    if (!rows.length) {
      return res.status(404).json({ error: 'Reservation not found.' });
    }
    if (!['Pending', 'Confirmed'].includes(rows[0].status)) {
      return res.status(409).json({ error: 'Only pending or confirmed reservations can be cancelled.' });
    }

    const [updateResult] = await pool.query(
      "UPDATE reservations SET status = 'Cancelled' WHERE id = ? AND user_id = ? AND status IN ('Pending', 'Confirmed')",
      [id, userId]
    );
    if (updateResult.affectedRows === 0) {
      return res.status(409).json({ error: 'This reservation can no longer be cancelled.' });
    }
    const [reservationRows] = await pool.query(
      `SELECT r.*, t.table_number, t.zone AS table_zone
       FROM reservations r LEFT JOIN \`tables\` t ON r.table_id = t.id
       WHERE r.id = ? AND r.user_id = ?`,
      [id, userId]
    );
    res.json({
      success: true,
      message: 'Reservation cancelled.',
      reservation: reservationRows[0] ? enrichReservationShift(reservationRows[0]) : null,
    });
  } catch (error) {
    console.error('cancelUserReservation error:', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * GET /api/reservations/admin (Admin only)
 * Filter by date (optional), status (optional), search text (guest_name or email).
 */
export const getAdminReservations = async (req, res) => {
  const { date, status, search } = req.query;

  try {
    let sql = `
      SELECT r.*, t.table_number, t.zone AS table_zone, t.capacity AS table_capacity,
             u.name AS account_name, u.email AS account_email,
             aw.name AS assigned_waiter_name
      FROM reservations r
      LEFT JOIN users u ON r.user_id = u.id
      LEFT JOIN \`tables\` t ON r.table_id = t.id
      LEFT JOIN users aw ON aw.id = r.assigned_waiter_id
      WHERE 1=1
    `;
    const params = [];

    if (date) {
      sql += ' AND r.reservation_date = ?';
      params.push(date);
    }

    if (status && status !== 'All') {
      sql += ' AND r.status = ?';
      params.push(status);
    }

    if (search && search.trim()) {
      sql += ' AND (r.guest_name LIKE ? OR r.guest_email LIKE ? OR r.id LIKE ?)';
      const term = `%${search.trim()}%`;
      params.push(term, term, term);
    }

    sql += ' ORDER BY r.reservation_date DESC, COALESCE(r.start_time, TIME(r.time_slot)) ASC, r.created_at DESC';

    const [rows] = await pool.query(sql, params);
    rows.forEach(enrichReservationShift);

    if (rows.length) {
      const reservationIds = rows.map((row) => row.id);
      const [assigned, takeovers] = await Promise.all([
        pool.query(
          `SELECT rt.reservation_id, t.id AS table_id, t.table_number, t.zone, t.capacity
           FROM reservation_tables rt JOIN \`tables\` t ON t.id = rt.table_id
           WHERE rt.reservation_id IN (?) ORDER BY t.id`,
          [reservationIds]
        ).then((r) => r[0]),
        pool.query(
          `SELECT tl.id, tl.reservation_id, tl.table_id, tl.previous_waiter_id, pw.name AS previous_waiter_name,
                  tl.new_waiter_id, nw.name AS new_waiter_name, tl.acted_by_user_id, au.name AS acted_by_name,
                  tl.shift_code, tl.note, tl.created_at
           FROM table_takeover_logs tl
           LEFT JOIN users pw ON pw.id = tl.previous_waiter_id
           LEFT JOIN users nw ON nw.id = tl.new_waiter_id
           LEFT JOIN users au ON au.id = tl.acted_by_user_id
           WHERE tl.reservation_id IN (?)
           ORDER BY tl.created_at DESC, tl.id DESC`,
          [reservationIds]
        ).then((r) => r[0]),
      ]);
      const assignedByReservation = new Map();
      for (const table of assigned) {
        assignedByReservation.set(table.reservation_id, [...(assignedByReservation.get(table.reservation_id) || []), table]);
      }
      const takeoversByReservation = new Map();
      for (const log of takeovers) {
        takeoversByReservation.set(log.reservation_id, [...(takeoversByReservation.get(log.reservation_id) || []), log]);
      }
      rows.forEach((row) => {
        row.tables = assignedByReservation.get(row.id) || (row.table_id
          ? [{ table_id: row.table_id, table_number: row.table_number, zone: row.table_zone, capacity: row.table_capacity }]
          : []);
        row.table_ids = row.tables.map((table) => Number(table.table_id));
        row.assigned_waiter_name = row.assigned_waiter_name || null;
        row.takeover_history = (takeoversByReservation.get(row.id) || []).slice(0, 5);
      });
    }
    res.json(rows);
  } catch (error) {
    console.error('getAdminReservations error:', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * POST /api/reservations/:id/takeover (staff: admin/operator/waiter)
 * A waiter/staff member takes over another waiter's active shift/table so the table is
 * reassigned to the caller and the handover is written to table_takeover_logs.
 * Transactional: locks the reservation + its tables, verifies the booking is active,
 * and rejects no-op self-takeovers unless an admin explicitly authorizes an override.
 * Historical order attribution (orders.taken_by_user_id) is never touched here.
 */
export const takeoverReservation = async (req, res) => {
  const reservationId = String(req.params.id || '').trim();
  if (!reservationId) {
    return res.status(400).json({ error: 'Reservation ID is required.' });
  }

  const actorId = req.user.id;
  const isAdmin = req.user.role === 'admin';
  const wantsOverride = req.body?.override === true || req.body?.force === true;
  const adminOverride = isAdmin && wantsOverride;
  const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 255) : null;

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    const [reservations] = await connection.query(
      `SELECT id, status, reservation_date, shift_code, table_id, assigned_waiter_id
       FROM reservations WHERE id = ? FOR UPDATE`,
      [reservationId]
    );
    if (!reservations.length) {
      await connection.rollback();
      return res.status(404).json({ error: 'Reservation not found.' });
    }
    const reservation = reservations[0];
    if (['Cancelled', 'Completed'].includes(reservation.status)) {
      await connection.rollback();
      return res.status(409).json({ error: `This booking is ${reservation.status} and can no longer be taken over.` });
    }

    // Resolve every linked table (fall back to the reservation's primary table).
    const [linked] = await connection.query(
      'SELECT table_id FROM reservation_tables WHERE reservation_id = ? ORDER BY table_id',
      [reservationId]
    );
    const tableIds = [...new Set([
      ...linked.map((row) => Number(row.table_id)),
      ...(reservation.table_id ? [Number(reservation.table_id)] : []),
    ])].filter((id) => Number.isInteger(id) && id > 0);
    if (!tableIds.length) {
      await connection.rollback();
      return res.status(409).json({ error: 'This booking has no table to take over.' });
    }

    const [tableRows] = await connection.query(
      'SELECT id, table_number, zone, assigned_waiter_id, is_temp_takeover FROM `tables` WHERE id IN (?) ORDER BY id FOR UPDATE',
      [tableIds]
    );
    if (!tableRows.length) {
      await connection.rollback();
      return res.status(409).json({ error: 'The booking table could not be located.' });
    }

    const primaryTable = tableRows.find((t) => Number(t.id) === Number(reservation.table_id)) || tableRows[0];
    const previousWaiterId = reservation.assigned_waiter_id || primaryTable.assigned_waiter_id || null;

    if (previousWaiterId === actorId && !adminOverride) {
      await connection.rollback();
      return res.status(409).json({ error: 'You already own this table. An admin override is required to force a takeover.' });
    }

    for (const table of tableRows) {
      const prevWaiterId = table.assigned_waiter_id || null;
      if (prevWaiterId === actorId) continue; // nothing to reassign for this table
      if (req.user.role === 'waiter') {
        await connection.query('UPDATE `tables` SET temp_previous_waiter_id = assigned_waiter_id, is_temp_takeover = 1, assigned_waiter_id = ? WHERE id = ?', [actorId, table.id]);
      } else {
        await connection.query('UPDATE `tables` SET assigned_waiter_id = ?, is_temp_takeover = 0, temp_previous_waiter_id = NULL WHERE id = ?', [actorId, table.id]);
      }
      await connection.query(
        'UPDATE table_assignments SET is_active = 0, ended_at = CURRENT_TIMESTAMP WHERE table_id = ? AND is_active = 1',
        [table.id]
      );
      await connection.query(
        `INSERT INTO table_assignments (table_id, waiter_id, assigned_by_user_id, action, is_active, ended_at)
         VALUES (?, ?, ?, ?, 1, NULL)`,
        [table.id, actorId, actorId, prevWaiterId ? 'reassign' : 'assign']
      );
    }

    await connection.query(
      'UPDATE reservations SET assigned_waiter_id = ? WHERE id = ?',
      [actorId, reservationId]
    );

    const [logResult] = await connection.query(
      `INSERT INTO table_takeover_logs
       (reservation_id, table_id, reservation_date, shift_code, previous_waiter_id, new_waiter_id, acted_by_user_id, note)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        reservationId,
        primaryTable.id,
        reservation.reservation_date,
        reservation.shift_code,
        previousWaiterId,
        actorId,
        actorId,
        note,
      ]
    );

    const [[previousWaiter]] = await connection.query('SELECT id, name FROM users WHERE id = ? LIMIT 1', [previousWaiterId]);
    const [[newWaiter]] = await connection.query('SELECT id, name, role FROM users WHERE id = ? LIMIT 1', [actorId]);

    await connection.commit();

    res.json({
      success: true,
      message: 'Table taken over successfully.',
      takeover: {
        id: logResult.insertId,
        reservation_id: reservationId,
        table_id: primaryTable.id,
        table_number: primaryTable.table_number,
        table_zone: primaryTable.zone,
        reservation_date: reservation.reservation_date,
        shift_code: reservation.shift_code,
        status: reservation.status,
        previous_waiter_id: previousWaiterId,
        previous_waiter_name: previousWaiter?.name || null,
        new_waiter_id: actorId,
        new_waiter_name: newWaiter?.name || null,
        acted_by_user_id: actorId,
        note,
      },
      reservation: {
        id: reservationId,
        assigned_waiter_id: actorId,
        assigned_waiter_name: newWaiter?.name || null,
        table_ids: tableIds,
      },
    });
  } catch (error) {
    await connection.rollback();
    console.error('takeoverReservation error:', error);
    res.status(500).json({ error: error.message });
  } finally {
    connection.release();
  }
};

/**
 * PUT /api/reservations/admin/:id/status (Admin only)
 * Updates reservation status (Pending, Confirmed, Seated, Completed, Cancelled).
 */
export const updateReservationStatus = async (req, res) => {
  const { id } = req.params;
  const { status } = req.body;

  const validStatuses = ['Pending', 'Confirmed', 'Seated', 'Completed', 'Cancelled'];
  if (!validStatuses.includes(status)) {
    return res.status(400).json({
      error: `Invalid status. Must be one of: ${validStatuses.join(', ')}`,
    });
  }

  try {
    const [result] = await pool.query(
      'UPDATE reservations SET status = ? WHERE id = ?',
      [status, id]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ error: 'Reservation not found.' });
    }

    const [rows] = await pool.query(
      `SELECT r.*, t.table_number, t.zone AS table_zone, t.capacity AS table_capacity
       FROM reservations r LEFT JOIN \`tables\` t ON r.table_id = t.id WHERE r.id = ?`,
      [id]
    );
    res.json({
      success: true,
      message: `Reservation status updated to ${status}.`,
      reservation: rows[0] ? enrichReservationShift(rows[0]) : null,
    });
  } catch (error) {
    console.error('updateReservationStatus error:', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * POST /api/reservations/admin/walkin (Admin only)
 * Manually records a full-shift walk-in party directly as 'Seated' or 'Confirmed'.
 */
export const createWalkInReservation = async (req, res) => {
  const {
    guest_name = 'Walk-in Guest',
    guest_email = 'walkin@freshbite.cafe',
    reservation_date,
    shift,
    time_slot,
    party_size,
    table_id,
    table_ids,
    special_requests = 'Walk-in party',
    status = 'Seated',
  } = req.body;

  if (!reservation_date || !party_size || !(table_ids || table_id)) {
    return res.status(400).json({
      error: 'reservation_date, shift, party_size, and table_ids are required.',
    });
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(reservation_date))) {
    return res.status(400).json({ error: 'Invalid reservation_date format (YYYY-MM-DD).' });
  }

  const { shift: shiftDef, error: shiftError } = resolveShiftInput({ shift, time_slot });
  if (shiftError) {
    return res.status(400).json({ error: shiftError });
  }

  const numPartySize = Number(party_size);
  if (!Number.isInteger(numPartySize) || numPartySize < 1) {
    return res.status(400).json({ error: 'Party size must be a positive number.' });
  }

  const tableIds = parseTableIds(table_ids, table_id);
  if (!tableIds) return res.status(400).json({ error: 'table_ids must contain valid table IDs.' });

  const todayStr = new Date().toISOString().split('T')[0];
  if (reservation_date < todayStr) {
    return res.status(400).json({ error: 'Cannot record a walk-in for a past date.' });
  }

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    const [tableRows] = await connection.query(
      'SELECT id, capacity FROM `tables` WHERE id IN (?) ORDER BY id FOR UPDATE',
      [tableIds]
    );
    if (tableRows.length !== tableIds.length) {
      await connection.rollback();
      return res.status(400).json({ error: 'One or more selected tables do not exist.' });
    }
    const combinedCapacity = tableRows.reduce((sum, table) => sum + Number(table.capacity), 0);
    if (numPartySize > combinedCapacity) {
      await connection.rollback();
      return res.status(400).json({ error: `Selected tables seat up to ${combinedCapacity} guests.` });
    }

    const hasConflict = await findConflictingReservation(connection, tableIds, reservation_date, shiftDef);
    if (hasConflict) {
      await connection.rollback();
      return res.status(409).json({ error: 'That table is already booked for this shift.' });
    }

    const reservationId = `walkin-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;

    await connection.query(
      `INSERT INTO reservations
       (id, user_id, guest_name, guest_email, reservation_date, time_slot, start_time, end_time, shift_code, party_size, seating_pref, special_requests, status, table_id)
       VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, 'No Preference', ?, ?, ?)`,
      [
        reservationId,
        String(guest_name).trim(),
        String(guest_email).trim().toLowerCase(),
        reservation_date,
        shiftDef.time_slot,
        shiftDef.start_time,
        shiftDef.end_time,
        shiftDef.code,
        numPartySize,
        special_requests,
        status,
        tableIds[0],
      ]
    );
    await saveReservationTables(connection, reservationId, tableIds);

    await connection.commit();

    res.status(201).json({
      success: true,
      message: 'Walk-in party recorded successfully!',
      reservation_id: reservationId,
      table_id: tableIds[0],
      table_ids: tableIds,
      shift: shiftDef.code,
      shift_code: shiftDef.code,
      shift_label: shiftDef.label,
      time_slot: shiftDef.time_slot,
      start_time: shiftDef.start_time,
      end_time: shiftDef.end_time,
      table_capacity: combinedCapacity,
    });
  } catch (error) {
    await connection.rollback();
    console.error('createWalkInReservation error:', error);
    res.status(500).json({ error: error.message });
  } finally {
    connection.release();
  }
};
