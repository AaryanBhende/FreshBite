import { randomUUID } from 'node:crypto';
import pool from '../config/db.js';
import { recordOrderActivity, recordTableStatusChange } from '../utils/dineInAudit.js';

const parsePositiveInt = (value) => {
  const num = Number(value);
  return Number.isInteger(num) && num > 0 ? num : null;
};

const deriveOrderStatus = (items) => {
  if (!items.length) return null;
  if (items.every((item) => item.completed)) return 'completed';
  if (items.some((item) => item.item_status === 'ready')) return 'ready';
  if (items.some((item) => item.item_status === 'preparing' || item.kitchen_status === 'preparing')) return 'preparing';
  if (items.some((item) => item.item_status === 'sent_to_kitchen' || item.kot_generated)) return 'sent_to_kitchen';
  if (items.every((item) => item.item_status === 'served')) return 'served';
  return 'placed';
};

export const getWaiterTables = async (req, res) => {
  const scope = req.query.scope === undefined ? 'mine' : String(req.query.scope).trim().toLowerCase();
  if (!['mine', 'other', 'all'].includes(scope)) {
    return res.status(400).json({ error: 'Query parameter scope must be mine, other, or all.' });
  }

  const params = [];
  const whereClause = scope === 'mine' ? 'WHERE t.assigned_waiter_id = ?'
    : scope === 'other' ? 'WHERE t.assigned_waiter_id IS NULL OR t.assigned_waiter_id <> ?' : '';
  if (scope !== 'all') params.push(req.user.id);

  const [tables] = await pool.query(
    `SELECT t.id, t.table_number, t.zone, t.capacity, t.service_status,
            t.assigned_waiter_id, w.name AS assigned_waiter_name,
            t.is_temp_takeover, pw.name AS temp_previous_waiter_name,
            ds.id AS dining_session_id, ds.status AS session_status,
            ds.opened_at, ds.bill_requested_at, ds.bill_requested_by_waiter_id
     FROM \`tables\` t
     LEFT JOIN users w ON w.id = t.assigned_waiter_id
     LEFT JOIN users pw ON pw.id = t.temp_previous_waiter_id
     LEFT JOIN dining_sessions ds ON ds.id = (
       SELECT ds2.id
       FROM dining_sessions ds2
       WHERE ds2.table_id = t.id AND ds2.status IN ('open', 'billing')
       ORDER BY ds2.id DESC
       LIMIT 1
     )
     ${whereClause}
     ORDER BY FIELD(t.zone, 'Indoor', 'Patio', 'Bar'), t.id`,
    params
  );

  const sessionIds = tables.map((row) => row.dining_session_id).filter(Boolean);
  const summaryBySession = new Map();
  if (sessionIds.length) {
    const [orderRows] = await pool.query(
      `SELECT dining_session_id, order_id, quantity, item_status, kitchen_status, kot_generated, completed
       FROM orders
       WHERE dining_session_id IN (?) AND item_status <> 'cancelled' AND is_cancelled = 0`,
      [sessionIds]
    );
    for (const row of orderRows) {
      if (!summaryBySession.has(row.dining_session_id)) {
        summaryBySession.set(row.dining_session_id, {
          orderIds: new Set(),
          items: [],
          itemCount: 0,
          readyItemCount: 0,
        });
      }
      const entry = summaryBySession.get(row.dining_session_id);
      entry.orderIds.add(row.order_id);
      entry.items.push(row);
      entry.itemCount += Number(row.quantity) || 1;
      if (row.item_status === 'ready') entry.readyItemCount += 1;
    }
  }

  res.json({
    scope,
    tables: tables.map((t) => {
      const summary = t.dining_session_id ? summaryBySession.get(t.dining_session_id) : null;
      return {
        id: t.id,
        table_number: t.table_number,
        zone: t.zone,
        capacity: t.capacity,
        service_status: t.service_status,
        assigned_waiter_id: t.assigned_waiter_id,
        assigned_waiter_name: t.assigned_waiter_name || null,
        is_temp_takeover: Boolean(t.is_temp_takeover),
        temp_previous_waiter_name: t.temp_previous_waiter_name || null,
        dining_session_id: t.dining_session_id || null,
        session_status: t.session_status || null,
        opened_at: t.opened_at || null,
        bill_requested_at: t.bill_requested_at || null,
        bill_requested_by_waiter_id: t.bill_requested_by_waiter_id || null,
        round_count: summary ? summary.orderIds.size : 0,
        item_count: summary ? summary.itemCount : 0,
        ready_item_count: summary ? summary.readyItemCount : 0,
        current_order_status: summary ? deriveOrderStatus(summary.items) : null,
      };
    }),
  });
};

const groupSessionOrders = (rows) => {
  const groups = new Map();
  for (const row of rows) {
    if (!groups.has(row.order_id)) {
      groups.set(row.order_id, {
        order_id: row.order_id,
        dining_session_id: row.dining_session_id,
        created_at: row.created_at,
        placed_by_waiter_id: row.placed_by_waiter_id || null,
        placed_by_waiter_name: row.placed_by_waiter_name || null,
        taken_by_user_id: row.taken_by_user_id || null,
        taken_by_name: row.taken_by_name || null,
        taken_by_role: row.taken_by_role || null,
        table_owner_waiter_id: row.table_owner_waiter_id || null,
        table_owner_waiter_name: row.table_owner_waiter_name || null,
        is_on_behalf: Boolean(row.taken_by_role === 'waiter' && row.table_owner_waiter_id
          && row.taken_by_user_id && row.taken_by_user_id !== row.table_owner_waiter_id),
        kitchen_status: row.kitchen_status,
        kot_generated: Boolean(row.kot_generated),
        kot_generated_at: row.kot_generated_at,
        bill_generated_at: row.bill_generated_at,
        operator_closed_at: row.operator_closed_at,
        completed: Boolean(row.completed),
        payment_status: row.payment_status,
        payment_channel: row.payment_channel,
        subtotal: 0,
        items: [],
      });
    }
    const group = groups.get(row.order_id);
    const lineTotal = Number(row.price) * Number(row.quantity);
      if (row.item_status !== 'cancelled' && !row.is_cancelled) {
      group.subtotal += lineTotal;
    }
    group.items.push({
      id: row.id,
      menu_item_id: row.menu_item_id,
      title: row.title,
      category: row.category,
      price: Number(row.price),
      quantity: Number(row.quantity),
      notes: row.notes || '',
      item_status: row.item_status,
      item_done_at: row.item_done_at,
      served_at: row.served_at,
      is_cooked: Boolean(row.is_cooked),
      kitchen_status: row.kitchen_status,
      kot_generated: Boolean(row.kot_generated),
      completed: Boolean(row.completed),
      is_cancelled: Boolean(row.is_cancelled),
      cancelled_at: row.cancelled_at,
      cancel_reason: row.cancel_reason,
      cancelled_by_name: row.cancelled_by_name || null,
    });
  }
  return [...groups.values()].map((group) => ({
    ...group,
    subtotal: Number(group.subtotal.toFixed(2)),
    order_status: deriveOrderStatus(group.items),
  }));
};

export const getWaiterTableOrders = async (req, res) => {
  const tableId = parsePositiveInt(req.params.tableId);
  if (!tableId) return res.status(400).json({ error: 'Invalid table ID.' });

  const [[table]] = await pool.query(
    `SELECT t.id, t.table_number, t.zone, t.capacity, t.service_status,
            t.assigned_waiter_id, w.name AS assigned_waiter_name,
            t.is_temp_takeover, pw.name AS temp_previous_waiter_name
     FROM \`tables\` t
     LEFT JOIN users w ON w.id = t.assigned_waiter_id
     LEFT JOIN users pw ON pw.id = t.temp_previous_waiter_id
     WHERE t.id = ?`,
    [tableId]
  );
  if (!table) return res.status(404).json({ error: 'Table not found.' });

  const [sessions] = await pool.query(
    `SELECT id, table_id, reservation_id, status, opened_at, bill_requested_at, bill_requested_by_waiter_id, closed_at
     FROM dining_sessions
     WHERE table_id = ? AND status IN ('open', 'billing')
     ORDER BY id DESC
     LIMIT 1`,
    [tableId]
  );
  const activeSession = sessions[0] || null;

  const [closedSessions] = await pool.query(
    `SELECT id, table_id, reservation_id, status, opened_at, bill_requested_at, bill_requested_by_waiter_id, closed_at
     FROM dining_sessions
     WHERE table_id = ? AND status = 'closed'
     ORDER BY closed_at DESC, id DESC
     LIMIT 5`,
    [tableId]
  );

  const sessionIdsToLoad = [
    ...(activeSession ? [activeSession.id] : []),
    ...closedSessions.map((s) => s.id),
  ];

  let allGroupedOrders = [];
  if (sessionIdsToLoad.length) {
    const [rows] = await pool.query(
      `SELECT o.id, o.order_id, o.dining_session_id, o.created_at, o.placed_by_waiter_id,
              w.name AS placed_by_waiter_name, o.taken_by_user_id, tb.name AS taken_by_name,
              tb.role AS taken_by_role, o.table_owner_waiter_id, ow.name AS table_owner_waiter_name,
              o.menu_item_id, o.title, o.category,
              o.price, o.quantity, o.notes, o.kitchen_status, o.item_status,
              o.item_done_at, o.served_at, o.is_cooked, o.kot_generated, o.kot_generated_at,
              o.bill_generated_at, o.operator_closed_at, o.completed,
              o.payment_status, o.payment_channel, o.is_cancelled, o.cancelled_at, o.cancel_reason,
              cb.name AS cancelled_by_name
       FROM orders o
       LEFT JOIN users w ON w.id = o.placed_by_waiter_id
       LEFT JOIN users tb ON tb.id = o.taken_by_user_id
       LEFT JOIN users ow ON ow.id = o.table_owner_waiter_id
       LEFT JOIN users cb ON cb.id = o.cancelled_by_user_id
       WHERE o.dining_session_id IN (?)
       ORDER BY o.created_at ASC, o.order_id ASC, o.id ASC`,
      [sessionIdsToLoad]
    );
    allGroupedOrders = groupSessionOrders(rows);
  }

  const orders = activeSession
    ? allGroupedOrders.filter((o) => o.dining_session_id === activeSession.id)
    : [];
  const completedSessions = closedSessions.map((session) => ({
    ...session,
    orders: allGroupedOrders.filter((o) => o.dining_session_id === session.id),
  }));

  const [takeoverHistory] = await pool.query(
    `SELECT tl.id, tl.table_id, tl.reservation_id, tl.reservation_date, tl.shift_code,
            tl.previous_waiter_id, pw.name AS previous_waiter_name,
            tl.new_waiter_id, nw.name AS new_waiter_name,
            tl.acted_by_user_id, au.name AS acted_by_name, tl.note, tl.created_at
     FROM table_takeover_logs tl
     LEFT JOIN users pw ON pw.id = tl.previous_waiter_id
     LEFT JOIN users nw ON nw.id = tl.new_waiter_id
     LEFT JOIN users au ON au.id = tl.acted_by_user_id
     WHERE tl.table_id = ?
     ORDER BY tl.created_at DESC, tl.id DESC
     LIMIT 5`,
    [tableId]
  );

  res.json({
    table,
    active_session: activeSession,
    orders,
    completed_sessions: completedSessions,
    takeover_history: takeoverHistory,
  });
};

// Waiter table-level takeover: claim/reassign ANY table (with or without an active booking).
// Locks the table row, rejects no-op self-takeovers, reassigns tables.assigned_waiter_id,
// mirrors the change into an active reservation when one exists, and appends an audit row to
// table_takeover_logs. Historical order attribution (orders.taken_by_user_id) is never touched.
export const takeoverWaiterTable = async (req, res) => {
  const tableId = parsePositiveInt(req.params.tableId);
  if (!tableId) return res.status(400).json({ error: 'Invalid table ID.' });

  const actorId = req.user.id;
  const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 255) : null;

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    const [tableRows] = await connection.query(
      'SELECT id, table_number, zone, service_status, assigned_waiter_id FROM `tables` WHERE id = ? FOR UPDATE',
      [tableId]
    );
    if (!tableRows.length) {
      await connection.rollback();
      return res.status(404).json({ error: 'Table not found.' });
    }
    const table = tableRows[0];
    const previousWaiterId = table.assigned_waiter_id || null;
    if (previousWaiterId === actorId) {
      await connection.rollback();
      return res.status(409).json({ error: 'You already own this table.' });
    }

    // Best-effort active booking: today's Pending/Confirmed/Seated reservation for this table.
    const [activeReservations] = await connection.query(
      `SELECT r.id, r.reservation_date, r.shift_code
       FROM reservations r
       WHERE r.status IN ('Pending', 'Confirmed', 'Seated')
         AND r.reservation_date = CURDATE()
         AND (r.table_id = ? OR EXISTS (
               SELECT 1 FROM reservation_tables rt
               WHERE rt.reservation_id = r.id AND rt.table_id = ?
             ))
       ORDER BY (r.status = 'Seated') DESC, r.start_time ASC, r.id ASC
       LIMIT 1
       FOR UPDATE`,
      [tableId, tableId]
    );
    const activeReservation = activeReservations[0] || null;

    await connection.query('UPDATE `tables` SET temp_previous_waiter_id = assigned_waiter_id, is_temp_takeover = 1, assigned_waiter_id = ? WHERE id = ?', [actorId, tableId]);
    await connection.query(
      'UPDATE table_assignments SET is_active = 0, ended_at = CURRENT_TIMESTAMP WHERE table_id = ? AND is_active = 1',
      [tableId]
    );
    await connection.query(
      `INSERT INTO table_assignments (table_id, waiter_id, assigned_by_user_id, action, is_active, ended_at)
       VALUES (?, ?, ?, ?, 1, NULL)`,
      [tableId, actorId, actorId, previousWaiterId ? 'reassign' : 'assign']
    );

    if (activeReservation) {
      await connection.query('UPDATE reservations SET assigned_waiter_id = ? WHERE id = ?', [actorId, activeReservation.id]);
    }

    const [logResult] = await connection.query(
      `INSERT INTO table_takeover_logs
       (reservation_id, table_id, reservation_date, shift_code, previous_waiter_id, new_waiter_id, acted_by_user_id, note)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        activeReservation ? activeReservation.id : null,
        tableId,
        activeReservation ? activeReservation.reservation_date : null,
        activeReservation ? activeReservation.shift_code : null,
        previousWaiterId,
        actorId,
        actorId,
        note,
      ]
    );

    const [[previousWaiter]] = await connection.query('SELECT id, name FROM users WHERE id = ? LIMIT 1', [previousWaiterId]);
    const [[newWaiter]] = await connection.query('SELECT id, name, role FROM users WHERE id = ? LIMIT 1', [actorId]);
    const [[updated]] = await connection.query(
      `SELECT t.id, t.table_number, t.zone, t.capacity, t.service_status,
              t.assigned_waiter_id, w.name AS assigned_waiter_name, t.is_temp_takeover
       FROM \`tables\` t
       LEFT JOIN users w ON w.id = t.assigned_waiter_id
       WHERE t.id = ?`,
      [tableId]
    );

    await connection.commit();

    res.json({
      success: true,
      message: previousWaiterId ? 'Table taken over successfully.' : 'Table claimed successfully.',
      table: {
        id: updated.id,
        table_number: updated.table_number,
        zone: updated.zone,
        capacity: updated.capacity,
        service_status: updated.service_status,
        assigned_waiter_id: updated.assigned_waiter_id,
        assigned_waiter_name: updated.assigned_waiter_name || null,
        is_temp_takeover: Boolean(updated.is_temp_takeover),
      },
      takeover: {
        id: logResult.insertId,
        table_id: tableId,
        reservation_id: activeReservation ? activeReservation.id : null,
        previous_waiter_id: previousWaiterId,
        previous_waiter_name: previousWaiter?.name || null,
        new_waiter_id: actorId,
        new_waiter_name: newWaiter?.name || null,
        acted_by_user_id: actorId,
        note,
      },
      reservation: activeReservation
        ? {
            id: activeReservation.id,
            assigned_waiter_id: actorId,
            assigned_waiter_name: newWaiter?.name || null,
          }
        : null,
    });
  } catch (error) {
    await connection.rollback();
    console.error('takeoverWaiterTable error:', error);
    res.status(500).json({ error: error.message });
  } finally {
    connection.release();
  }
};

export const untakeoverWaiterTable = async (req, res) => {
  const tableId = parsePositiveInt(req.params.tableId);
  if (!tableId) return res.status(400).json({ error: 'Invalid table ID.' });
  const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 255) : null;
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.query('SELECT id, table_number, zone, capacity, service_status, assigned_waiter_id, temp_previous_waiter_id, is_temp_takeover FROM `tables` WHERE id = ? FOR UPDATE', [tableId]);
    if (!rows.length) { await connection.rollback(); return res.status(404).json({ error: 'Table not found.' }); }
    const table = rows[0];
    if (String(table.assigned_waiter_id) !== String(req.user.id) || Number(table.is_temp_takeover) !== 1) {
      await connection.rollback(); return res.status(409).json({ error: 'This table is not temporarily assigned to you.' });
    }
    const restoredId = table.temp_previous_waiter_id || null;
    await connection.query('UPDATE `tables` SET assigned_waiter_id = ?, is_temp_takeover = 0, temp_previous_waiter_id = NULL WHERE id = ?', [restoredId, tableId]);
    await connection.query('UPDATE table_assignments SET is_active = 0, ended_at = CURRENT_TIMESTAMP WHERE table_id = ? AND is_active = 1', [tableId]);
    if (restoredId) await connection.query("INSERT INTO table_assignments (table_id, waiter_id, assigned_by_user_id, action, is_active, ended_at) VALUES (?, ?, ?, 'reassign', 1, NULL)", [tableId, restoredId, req.user.id]);
    else await connection.query("INSERT INTO table_assignments (table_id, waiter_id, assigned_by_user_id, action, is_active, ended_at) VALUES (?, NULL, ?, 'unassign', 0, CURRENT_TIMESTAMP)", [tableId, req.user.id]);
    await connection.query("UPDATE reservations SET assigned_waiter_id = ? WHERE assigned_waiter_id = ? AND status IN ('Pending','Confirmed','Seated') AND (table_id = ? OR EXISTS (SELECT 1 FROM reservation_tables rt WHERE rt.reservation_id = reservations.id AND rt.table_id = ?))", [restoredId, req.user.id, tableId, tableId]);
    await connection.query('INSERT INTO table_takeover_logs (table_id, previous_waiter_id, new_waiter_id, acted_by_user_id, note) VALUES (?, ?, ?, ?, ?)', [tableId, req.user.id, restoredId, req.user.id, note]);
    const [[updated]] = await connection.query('SELECT t.id, t.table_number, t.zone, t.capacity, t.service_status, t.assigned_waiter_id, w.name AS assigned_waiter_name FROM `tables` t LEFT JOIN users w ON w.id = t.assigned_waiter_id WHERE t.id = ?', [tableId]);
    await connection.commit();
    res.json({ success: true, message: 'Temporary takeover ended.', table: { ...updated, is_temp_takeover: false } });
  } catch (error) { await connection.rollback(); console.error('untakeoverWaiterTable error:', error); res.status(500).json({ error: error.message }); }
  finally { connection.release(); }
};

export const cancelWaiterOrderItem = async (req, res) => {
  const itemId = String(req.params.itemId || '').trim();
  if (!itemId) return res.status(400).json({ error: 'Invalid item ID.' });
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 255) : null;
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.query('SELECT o.id, o.order_id, o.table_id, o.is_cancelled, o.item_status, o.kitchen_status, o.completed, t.assigned_waiter_id FROM orders o LEFT JOIN `tables` t ON t.id = o.table_id WHERE o.id = ? FOR UPDATE', [itemId]);
    if (!rows.length) { await connection.rollback(); return res.status(404).json({ error: 'Order item not found.' }); }
    const item = rows[0];
    if (String(item.assigned_waiter_id) !== String(req.user.id)) { await connection.rollback(); return res.status(403).json({ error: 'You do not own this item’s table.' }); }
    if (Number(item.is_cancelled) || ['ready', 'served', 'cancelled'].includes(item.item_status) || item.kitchen_status === 'ready' || Number(item.completed)) { await connection.rollback(); return res.status(409).json({ error: 'Cannot cancel an item after it is marked ready.' }); }
    await connection.query('UPDATE orders SET is_cancelled = 1, item_status = \'cancelled\', cancelled_at = NOW(), cancelled_by_user_id = ?, cancel_reason = ? WHERE id = ?', [req.user.id, reason, itemId]);
    const [[summary]] = await connection.query('SELECT COALESCE(SUM(CASE WHEN is_cancelled = 0 AND item_status <> \'cancelled\' THEN price * quantity ELSE 0 END), 0) AS subtotal, COUNT(DISTINCT CASE WHEN is_cancelled = 0 THEN order_id END) AS active_order_count FROM orders WHERE dining_session_id = (SELECT dining_session_id FROM orders WHERE id = ?)', [itemId]);
    const [[updated]] = await connection.query('SELECT o.id, o.order_id, o.is_cancelled, o.cancelled_at, o.cancel_reason, u.name AS cancelled_by_name FROM orders o LEFT JOIN users u ON u.id = o.cancelled_by_user_id WHERE o.id = ?', [itemId]);
    await connection.commit();
    res.json({ success: true, message: 'Order item cancelled.', item: updated, order_summary: { subtotal: Number(summary.subtotal), active_order_count: Number(summary.active_order_count) } });
  } catch (error) { await connection.rollback(); console.error('cancelWaiterOrderItem error:', error); res.status(500).json({ error: error.message }); }
  finally { connection.release(); }
};

export const createWaiterTableOrder = async (req, res) => {
  const tableId = parsePositiveInt(req.params.tableId);
  if (!tableId) return res.status(400).json({ error: 'Invalid table ID.' });

  const rawItems = Array.isArray(req.body?.items) ? req.body.items : [];
  if (!rawItems.length) {
    return res.status(400).json({ error: 'Order items array cannot be empty.' });
  }

  const normalizedItems = [];
  for (const item of rawItems) {
    const menuItemId = String(item?.menu_item_id || item?.menuItemId || item?.id || '').trim();
    const quantity = Number(item?.quantity ?? 1);
    const notes = item?.notes == null ? '' : String(item.notes).trim();
    if (!menuItemId) {
      return res.status(400).json({ error: 'Each order item must specify a menu_item_id.' });
    }
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 99) {
      return res.status(400).json({ error: 'Item quantity must be a whole number between 1 and 99.' });
    }
    if (notes.length > 500) {
      return res.status(400).json({ error: 'Item notes must be 500 characters or fewer.' });
    }
    normalizedItems.push({ menu_item_id: menuItemId, quantity, notes });
  }

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    const [tableRows] = await connection.query(
      'SELECT id, table_number, zone, service_status, assigned_waiter_id FROM `tables` WHERE id = ? FOR UPDATE',
      [tableId]
    );
    if (!tableRows.length) {
      await connection.rollback();
      return res.status(404).json({ error: 'Table not found.' });
    }
    const table = tableRows[0];
    if (table.service_status === 'cleaning') {
      await connection.rollback();
      return res.status(409).json({ error: 'Table is currently being cleaned and cannot accept orders.' });
    }
    if (table.service_status === 'billing') {
      await connection.rollback();
      return res.status(409).json({ error: 'Billing is in progress for this table; new rounds cannot be added.' });
    }

    const menuIds = [...new Set(normalizedItems.map((i) => i.menu_item_id))];
    const [menuRows] = await connection.query(
      'SELECT id, title, category, price, is_available FROM menu_items WHERE id IN (?)',
      [menuIds]
    );
    const menuMap = new Map(menuRows.map((row) => [String(row.id), row]));
    for (const item of normalizedItems) {
      const menu = menuMap.get(item.menu_item_id);
      if (!menu) {
        await connection.rollback();
        return res.status(400).json({ error: `Menu item "${item.menu_item_id}" does not exist.` });
      }
      if (!menu.is_available) {
        await connection.rollback();
        return res.status(409).json({ error: `"${menu.title}" is currently sold out.` });
      }
    }

    const [activeSessions] = await connection.query(
      "SELECT id, status FROM dining_sessions WHERE table_id = ? AND status IN ('open', 'billing') ORDER BY id DESC FOR UPDATE",
      [tableId]
    );
    if (activeSessions.some((s) => s.status === 'billing')) {
      await connection.rollback();
      return res.status(409).json({ error: 'Billing is in progress for this table; new rounds cannot be added.' });
    }
    if (activeSessions.length > 1) {
      await connection.rollback();
      return res.status(409).json({ error: 'Duplicate active dining session detected for this table.' });
    }
    if (table.service_status === 'available' && activeSessions.length > 0) {
      await connection.rollback();
      return res.status(409).json({ error: 'Table already has an active dining session.' });
    }

    let sessionId = activeSessions[0]?.id || null;
    if (!sessionId) {
      const [sessionResult] = await connection.query(
        "INSERT INTO dining_sessions (table_id, status) VALUES (?, 'open')",
        [tableId]
      );
      sessionId = sessionResult.insertId;
    }

    // Never overwrite or transfer tables.assigned_waiter_id
    if (table.service_status !== 'occupied') {
      await connection.query(
        "UPDATE `tables` SET service_status = 'occupied' WHERE id = ?",
        [tableId]
      );
      await recordTableStatusChange(connection, {
        tableId,
        diningSessionId: sessionId,
        previousStatus: table.service_status,
        newStatus: 'occupied',
        changedByUserId: req.user.id,
        reason: 'dining_session_started',
      });
    }

    const orderId = `ord-${Date.now()}-${randomUUID().slice(0, 8)}`;
    const tableIdsJson = JSON.stringify([tableId]);
    // Ownership snapshot at order time: taken_by = the calling waiter (JWT), table_owner = the
    // table's currently assigned waiter. Taking an order on behalf of another waiter never
    // reassigns tables.assigned_waiter_id (see the comment above).
    const tableOwnerWaiterId = table.assigned_waiter_id || null;
    const values = normalizedItems.map((item, idx) => {
      const menu = menuMap.get(item.menu_item_id);
      return [
        `item-${Date.now()}-${idx}-${randomUUID().slice(0, 6)}`,
        orderId,
        null,
        menu.id,
        menu.title,
        menu.category || 'None',
        Number(menu.price),
        item.quantity,
        item.notes,
        0,
        'Dine In',
        tableId,
        tableIdsJson,
        sessionId,
        req.user.id,
        'pending',
        'pending',
        0,
        'pending',
        req.user.id,
        tableOwnerWaiterId,
      ];
    });

    await connection.query(
      `INSERT INTO orders
       (id, order_id, user_id, menu_item_id, title, category, price, quantity, notes, completed, order_type, table_id, table_ids, dining_session_id, placed_by_waiter_id, kitchen_status, item_status, kot_generated, payment_status, taken_by_user_id, table_owner_waiter_id)
       VALUES ?`,
      [values]
    );

    await recordOrderActivity(connection, {
      orderId,
      diningSessionId: sessionId,
      tableId,
      actorUserId: req.user.id,
      actorRole: 'waiter',
      eventType: 'waiter_order_created',
      metadata: {
        item_count: normalizedItems.length,
        assisting: Boolean(table.assigned_waiter_id && table.assigned_waiter_id !== req.user.id),
        primary_waiter_id: table.assigned_waiter_id || null,
      },
    });

    await connection.commit();
    res.status(201).json({
      success: true,
      message: 'Order placed for table.',
      order_id: orderId,
      dining_session_id: sessionId,
      table_id: tableId,
      placed_by_waiter_id: req.user.id,
      taken_by_user_id: req.user.id,
      table_owner_waiter_id: tableOwnerWaiterId,
      is_on_behalf: Boolean(tableOwnerWaiterId && tableOwnerWaiterId !== req.user.id),
      items: values.map((v) => ({
        id: v[0],
        menu_item_id: v[3],
        title: v[4],
        category: v[5],
        price: v[6],
        quantity: v[7],
        notes: v[8],
        item_status: v[16],
      })),
    });
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};

export const markWaiterItemServed = async (req, res) => {
  const { itemId } = req.params;
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.query(
      'SELECT id, order_id, dining_session_id, table_id, order_type, item_status, served_at FROM orders WHERE id = ? FOR UPDATE',
      [itemId]
    );
    if (!rows.length) {
      await connection.rollback();
      return res.status(404).json({ error: 'Order item not found.' });
    }
    const item = rows[0];
    if (item.order_type !== 'Dine In') {
      await connection.rollback();
      return res.status(400).json({ error: 'Only dine-in items can be marked served.' });
    }
    if (item.item_status === 'served') {
      await connection.commit();
      return res.json({
        success: true,
        id: item.id,
        order_id: item.order_id,
        item_status: 'served',
        served_at: item.served_at,
      });
    }
    if (item.item_status !== 'ready') {
      await connection.rollback();
      return res.status(409).json({ error: 'Item must be ready before it can be marked served.' });
    }

    await connection.query(
      "UPDATE orders SET item_status = 'served', served_at = COALESCE(served_at, CURRENT_TIMESTAMP) WHERE id = ?",
      [itemId]
    );
    await recordOrderActivity(connection, {
      orderId: item.order_id,
      diningSessionId: item.dining_session_id,
      tableId: item.table_id,
      actorUserId: req.user.id,
      actorRole: 'waiter',
      eventType: 'item_served',
      metadata: { item_id: itemId },
    });
    const [[updated]] = await connection.query(
      'SELECT id, order_id, item_status, served_at FROM orders WHERE id = ?',
      [itemId]
    );
    await connection.commit();

    res.json({
      success: true,
      id: updated.id,
      order_id: updated.order_id,
      item_status: updated.item_status,
      served_at: updated.served_at,
    });
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};

export const requestWaiterTableBill = async (req, res) => {
  const tableId = parsePositiveInt(req.params.tableId);
  if (!tableId) return res.status(400).json({ error: 'Invalid table ID.' });

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [tableRows] = await connection.query(
      'SELECT id, service_status FROM `tables` WHERE id = ? FOR UPDATE',
      [tableId]
    );
    if (!tableRows.length) {
      await connection.rollback();
      return res.status(404).json({ error: 'Table not found.' });
    }

    const [sessions] = await connection.query(
      "SELECT id, status FROM dining_sessions WHERE table_id = ? AND status IN ('open', 'billing') ORDER BY id DESC LIMIT 1 FOR UPDATE",
      [tableId]
    );
    if (!sessions.length) {
      await connection.rollback();
      return res.status(409).json({ error: 'No active dining session found for this table.' });
    }
    const session = sessions[0];

    const [[orderCheck]] = await connection.query(
      "SELECT COUNT(*) AS cnt FROM orders WHERE dining_session_id = ? AND item_status <> 'cancelled' AND is_cancelled = 0",
      [session.id]
    );
    if (!Number(orderCheck?.cnt)) {
      await connection.rollback();
      return res.status(409).json({ error: 'Cannot request a bill for a session with no orders.' });
    }

    await connection.query(
      `UPDATE dining_sessions
       SET status = 'billing',
           bill_requested_at = COALESCE(bill_requested_at, CURRENT_TIMESTAMP),
           bill_requested_by_waiter_id = COALESCE(bill_requested_by_waiter_id, ?)
       WHERE id = ?`,
      [req.user.id, session.id]
    );
    await connection.query(
      "UPDATE `tables` SET service_status = 'billing' WHERE id = ?",
      [tableId]
    );
    await recordTableStatusChange(connection, {
      tableId,
      diningSessionId: session.id,
      previousStatus: tableRows[0].service_status,
      newStatus: 'billing',
      changedByUserId: req.user.id,
      reason: 'waiter_requested_bill',
    });
    await recordOrderActivity(connection, {
      diningSessionId: session.id,
      tableId,
      actorUserId: req.user.id,
      actorRole: 'waiter',
      eventType: 'bill_requested',
    });

    const [[updatedSession]] = await connection.query(
      'SELECT id, table_id, status, bill_requested_at, bill_requested_by_waiter_id FROM dining_sessions WHERE id = ?',
      [session.id]
    );
    await connection.commit();

    res.json({
      success: true,
      message: 'Bill requested for table.',
      table_id: tableId,
      dining_session_id: updatedSession.id,
      service_status: 'billing',
      status: updatedSession.status,
      bill_requested_at: updatedSession.bill_requested_at,
      bill_requested_by_waiter_id: updatedSession.bill_requested_by_waiter_id,
    });
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};
