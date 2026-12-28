import pool from '../config/db.js';
import { recordOrderActivity, recordTableStatusChange } from '../utils/dineInAudit.js';

const PAYMENT_CHANNELS = new Set(['online', 'cash', 'card', 'digital']);
const DINE_IN_PAYMENT_CHANNELS = new Set(['cash', 'card', 'digital']);

const formatKotText = ({ order_id, order_type, sequence, table_number, table_zone, placed_by_waiter_name, address, created_at, generated_at, items }) => {
  const lines = [
    '========================================',
    '           FRESHBITE KOT TICKET         ',
    '========================================',
    `Order ID   : ${order_id}`,
    `Order Type : ${order_type}${sequence ? ` (#${sequence})` : ''}`,
  ];
  if (table_number) lines.push(`Table      : ${table_number}${table_zone ? ` (${table_zone})` : ''}`);
  if (placed_by_waiter_name) lines.push(`Waiter     : ${placed_by_waiter_name}`);
  if (address) lines.push(`Address    : ${address}`);
  lines.push(`Created At : ${created_at ? new Date(created_at).toISOString() : ''}`);
  lines.push(`KOT Time   : ${generated_at ? new Date(generated_at).toISOString() : ''}`);
  lines.push('----------------------------------------');
  lines.push('ITEMS:');
  for (const item of items) {
    lines.push(`  ${item.quantity}x ${item.title}`);
    if (item.notes) lines.push(`     Note: ${item.notes}`);
  }
  lines.push('========================================');
  return lines.join('\n');
};

const formatDineInBillText = ({ title, session_id, table_number, table_zone, opened_at, generated_at, closed_at, payment_channel, rounds, subtotal, total }) => {
  const lines = [
    '========================================',
    `        FRESHBITE - ${title}`,
    '========================================',
    `Session ID : ${session_id}`,
    `Table      : ${table_number}${table_zone ? ` (${table_zone})` : ''}`,
    `Opened At  : ${opened_at ? new Date(opened_at).toISOString() : ''}`,
  ];
  if (generated_at) lines.push(`Bill Time  : ${new Date(generated_at).toISOString()}`);
  if (closed_at) lines.push(`Closed At  : ${new Date(closed_at).toISOString()}`);
  if (payment_channel) lines.push(`Paid Via   : ${payment_channel.toUpperCase()}`);
  lines.push('----------------------------------------');
  rounds.forEach((round, idx) => {
    lines.push(`Round ${idx + 1} (${round.order_id})${round.placed_by_waiter_name ? ` - ${round.placed_by_waiter_name}` : ''}`);
    for (const item of round.items) {
      lines.push(`  ${item.quantity}x ${item.title} @ ${item.price.toFixed(2)} = ${item.line_total.toFixed(2)}`);
      if (item.notes) lines.push(`     Note: ${item.notes}`);
    }
  });
  lines.push('----------------------------------------');
  lines.push(`Subtotal   : ${subtotal.toFixed(2)}`);
  lines.push(`TOTAL      : ${total.toFixed(2)}`);
  lines.push('========================================');
  return lines.join('\n');
};

const loadOperatorSequenceMap = async (queryable, orderType) => {
  const [groups] = await queryable.query(`
    SELECT order_id, DATE(latest_created_at) AS created_day
    FROM (
      SELECT order_id, MAX(created_at) AS latest_created_at
      FROM orders
      WHERE order_type = ?
      GROUP BY order_id
    ) AS order_groups
    ORDER BY latest_created_at ASC, order_id ASC
  `, [orderType]);
  const sequenceMap = new Map();
  let currentDay = '';
  let sequence = 0;
  for (const group of groups) {
    const day = String(group.created_day);
    if (day !== currentDay) {
      currentDay = day;
      sequence = 1;
    } else {
      sequence += 1;
    }
    sequenceMap.set(group.order_id, sequence);
  }
  return sequenceMap;
};

const loadTakeoutSequenceMap = async (queryable) => {
  const [groups] = await queryable.query(`
    SELECT order_id, DATE(MAX(created_at)) AS created_day, MAX(created_at) AS created_at
    FROM orders
    WHERE order_type = 'Takeout'
    GROUP BY order_id
    ORDER BY created_at ASC, order_id ASC
  `);

  const sequenceMap = new Map();
  let currentDay = '';
  let sequence = 0;
  for (const group of groups) {
    const day = String(group.created_day);
    if (day !== currentDay) {
      currentDay = day;
      sequence = 1;
    } else {
      sequence += 1;
    }
    sequenceMap.set(group.order_id, sequence);
  }
  return sequenceMap;
};

const buildTakeoutGroups = (rows, sequenceMap) => {
  const groups = new Map();
  for (const row of rows) {
    if (!groups.has(row.order_id)) {
      groups.set(row.order_id, {
        order_id: row.order_id,
        sequence: sequenceMap.get(row.order_id) || 0,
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
        completed: Boolean(row.completed),
        payment_method: row.payment_method,
        payment_status: row.payment_status,
        payment_channel: row.payment_channel,
        kot_generated: Boolean(row.kot_generated),
        kot_generated_at: row.kot_generated_at,
        bill_generated: Boolean(row.bill_generated_at),
        bill_generated_at: row.bill_generated_at,
        operator_closed_at: row.operator_closed_at,
        kitchen_status: row.kitchen_status,
        subtotal: 0,
        total: 0,
        items: [],
      });
    }
    const group = groups.get(row.order_id);
    const lineTotal = Number(row.price) * Number(row.quantity);
    group.subtotal += lineTotal;
    group.total += lineTotal;
    group.items.push({
      id: row.id,
      title: row.title,
      category: row.category,
      price: Number(row.price),
      quantity: Number(row.quantity),
      notes: row.notes || '',
      line_total: lineTotal,
    });
  }
  return [...groups.values()].map((group) => ({
    ...group,
    subtotal: Number(group.subtotal.toFixed(2)),
    total: Number(group.total.toFixed(2)),
  }));
};

const loadTakeoutRows = async (queryable, where, params = []) => {
  const [rows] = await queryable.query(`
    SELECT o.id, o.order_id, o.created_at, o.completed, o.payment_method, o.payment_status,
      o.payment_channel, o.kot_generated, o.kot_generated_at, o.bill_generated_at,
      o.operator_closed_at, o.kitchen_status, o.title, o.category, o.price, o.quantity, o.notes,
      o.placed_by_waiter_id, pw.name AS placed_by_waiter_name,
      o.taken_by_user_id, tb.name AS taken_by_name, tb.role AS taken_by_role,
      o.table_owner_waiter_id, ow.name AS table_owner_waiter_name
    FROM orders o
    LEFT JOIN users pw ON pw.id = o.placed_by_waiter_id
    LEFT JOIN users tb ON tb.id = o.taken_by_user_id
    LEFT JOIN users ow ON ow.id = o.table_owner_waiter_id
    WHERE ${where}
    ORDER BY o.created_at ASC, o.order_id ASC, o.id ASC
  `, params);
  return rows;
};

export const getTakeoutOrders = async (_req, res) => {
  try {
    const [rows, sequenceMap] = await Promise.all([
      loadTakeoutRows(pool, "o.order_type = 'Takeout' AND o.completed = 0"),
      loadTakeoutSequenceMap(pool),
    ]);
    res.json({ orders: buildTakeoutGroups(rows, sequenceMap) });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

export const getDeliveryOrders = async (_req, res) => {
  try {
    const [rows, sequenceMap] = await Promise.all([
      pool.query(`
        SELECT o.id, o.order_id, o.created_at, o.completed, o.payment_method, o.payment_status,
          o.payment_channel, o.kot_generated, o.kot_generated_at, o.bill_generated_at,
          o.operator_ready_at, o.driver_pickup_confirmed_at, o.delivery_completed_at,
          o.operator_closed_at, o.kitchen_status, o.delivery_status, o.delivery_otp_expires_at,
          o.delivery_otp_sent_at, o.delivery_otp_verified_at, o.cod_collected_amount,
          o.address, o.delivery_fee, o.tip_amount, o.title, o.category, o.price, o.quantity, o.notes,
          u.name AS customer_name, u.email AS customer_email, driver.name AS driver_name
        FROM orders o
        LEFT JOIN users u ON u.id = o.user_id
        LEFT JOIN users driver ON driver.id = o.driver_id
        WHERE o.order_type = 'Delivery'
          AND o.completed = 0
          AND (o.delivery_status IS NULL OR o.delivery_status NOT IN ('failed', 'pickup_failed'))
        ORDER BY o.created_at ASC, o.order_id ASC, o.id ASC
      `).then((result) => result[0]),
      loadOperatorSequenceMap(pool, 'Delivery'),
    ]);
    const groups = new Map();
    for (const row of rows) {
      if (!groups.has(row.order_id)) {
        groups.set(row.order_id, {
          order_id: row.order_id,
          order_type: 'Delivery',
          sequence: sequenceMap.get(row.order_id) || 0,
          created_at: row.created_at,
          address: row.address,
          customer_name: row.customer_name,
          customer_email: row.customer_email,
          driver_name: row.driver_name,
          completed: Boolean(row.completed),
          payment_method: row.payment_method,
          payment_status: row.payment_status,
          payment_channel: row.payment_channel,
          cod_collected_amount: row.cod_collected_amount == null ? null : Number(row.cod_collected_amount),
          kot_generated: Boolean(row.kot_generated),
          kot_generated_at: row.kot_generated_at,
          bill_generated: Boolean(row.bill_generated_at),
          bill_generated_at: row.bill_generated_at,
          operator_ready_at: row.operator_ready_at,
          driver_pickup_confirmed_at: row.driver_pickup_confirmed_at,
          delivery_completed_at: row.delivery_completed_at,
          operator_closed_at: row.operator_closed_at,
          kitchen_status: row.kitchen_status,
          pickup_status: row.delivery_status,
          delivery_status: row.delivery_status,
          otp_sent_at: row.delivery_otp_sent_at,
          otp_verified_at: row.delivery_otp_verified_at,
          otp_expires_at: row.delivery_otp_expires_at,
          subtotal: 0,
          delivery_fee: Number(row.delivery_fee) || 0,
          tip_amount: Number(row.tip_amount) || 0,
          discount_amount: 0,
          total: 0,
          items: [],
        });
      }
      const group = groups.get(row.order_id);
      const lineTotal = Number(row.price) * Number(row.quantity);
      group.subtotal += lineTotal;
      group.total = group.subtotal + group.delivery_fee + group.tip_amount;
      group.items.push({
        id: row.id,
        title: row.title,
        category: row.category,
        price: Number(row.price),
        quantity: Number(row.quantity),
        notes: row.notes || '',
        line_total: lineTotal,
      });
    }
    res.json({
      orders: [...groups.values()].map((group) => ({
        ...group,
        subtotal: Number(group.subtotal.toFixed(2)),
        total: Number(group.total.toFixed(2)),
      })),
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

export const generateTakeoutKot = async (req, res) => {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.query(`
      SELECT o.id, o.order_type, o.kot_generated, o.kot_generated_at, o.created_at, o.title, o.quantity, o.notes, o.address,
             o.table_id, o.dining_session_id, o.placed_by_waiter_id,
             t.table_number, t.zone AS table_zone, w.name AS placed_by_waiter_name
      FROM orders o
      LEFT JOIN \`tables\` t ON t.id = o.table_id
      LEFT JOIN users w ON w.id = o.placed_by_waiter_id
      WHERE o.order_id = ?
      FOR UPDATE
    `, [req.params.orderId]);
    if (!rows.length) {
      await connection.rollback();
      return res.status(404).json({ error: 'Order not found.' });
    }
    const orderType = rows[0].order_type;
    if (!['Takeout', 'Delivery', 'Dine In'].includes(orderType)) {
      await connection.rollback();
      return res.status(400).json({ error: 'KOT generation is available for takeout, delivery, or dine-in orders only.' });
    }

    if (orderType === 'Dine In') {
      await connection.query(`
        UPDATE orders
        SET kot_generated = 1,
            kot_generated_at = COALESCE(kot_generated_at, CURRENT_TIMESTAMP),
            item_status = CASE WHEN item_status = 'pending' THEN 'sent_to_kitchen' ELSE item_status END,
            kitchen_status = CASE WHEN kitchen_status = 'pending' THEN 'preparing' ELSE kitchen_status END
        WHERE order_id = ? AND order_type = 'Dine In' AND is_cancelled = 0
      `, [req.params.orderId]);
      await recordOrderActivity(connection, {
        orderId: req.params.orderId,
        diningSessionId: rows[0].dining_session_id,
        tableId: rows[0].table_id,
        actorUserId: req.user.id,
        actorRole: 'operator',
        eventType: 'kot_generated',
      });
    } else {
      await connection.query(`
        UPDATE orders
        SET kot_generated = 1,
            kot_generated_at = COALESCE(kot_generated_at, CURRENT_TIMESTAMP)
        WHERE order_id = ? AND order_type = ?
      `, [req.params.orderId, orderType]);
    }
    const [[ticket]] = await connection.query(`
      SELECT MIN(created_at) AS created_at, MAX(kot_generated_at) AS kot_generated_at
      FROM orders
      WHERE order_id = ? AND order_type = ?
    `, [req.params.orderId, orderType]);
    const sequenceMap = await loadOperatorSequenceMap(connection, orderType);
    await connection.commit();

    const kotData = {
      order_id: req.params.orderId,
      order_type: orderType,
      sequence: sequenceMap.get(req.params.orderId) || 0,
      created_at: ticket.created_at,
      generated_at: ticket.kot_generated_at,
      address: orderType === 'Delivery' ? rows[0].address : null,
      table_id: rows[0].table_id || null,
      table_number: rows[0].table_number || null,
      table_zone: rows[0].table_zone || null,
      dining_session_id: rows[0].dining_session_id || null,
      placed_by_waiter_id: rows[0].placed_by_waiter_id || null,
      placed_by_waiter_name: rows[0].placed_by_waiter_name || null,
      items: rows.map((row) => ({
        title: row.title,
        quantity: Number(row.quantity),
        notes: row.notes || '',
      })),
    };
    kotData.txt = formatKotText(kotData);

    res.json({
      success: true,
      message: `${orderType} KOT generated.`,
      kot: kotData,
    });
  } catch (error) {
    await connection.rollback();
    res.status(500).json({ error: error.message });
  } finally {
    connection.release();
  }
};

export const generateTakeoutBill = async (req, res) => {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.query(`
      SELECT id, order_type, created_at, title, category, price, quantity, notes,
        payment_method, payment_status, payment_channel, delivery_fee, tip_amount
      FROM orders
      WHERE order_id = ?
      FOR UPDATE
    `, [req.params.orderId]);
    if (!rows.length) {
      await connection.rollback();
      return res.status(404).json({ error: 'Order not found.' });
    }
    if (!['Takeout', 'Delivery'].includes(rows[0].order_type)) {
      await connection.rollback();
      return res.status(400).json({ error: 'Bill generation is available for takeout or delivery orders only.' });
    }
    const orderType = rows[0].order_type;

    await connection.query(`
      UPDATE orders
      SET bill_generated_at = COALESCE(bill_generated_at, CURRENT_TIMESTAMP)
      WHERE order_id = ? AND order_type = ?
    `, [req.params.orderId, orderType]);
    const [[billTimestamp]] = await connection.query(`
      SELECT bill_generated_at
      FROM orders
      WHERE order_id = ? AND order_type = ?
      LIMIT 1
    `, [req.params.orderId, orderType]);
    const sequenceMap = await loadOperatorSequenceMap(connection, orderType);
    await connection.commit();

    const subtotal = rows.reduce((sum, row) => sum + Number(row.price) * Number(row.quantity), 0);
    const discountAmount = 0;
    const deliveryFee = orderType === 'Delivery'
      ? Math.max(0, ...rows.map((row) => Number(row.delivery_fee) || 0))
      : 0;
    const tipAmount = orderType === 'Delivery'
      ? Math.max(0, ...rows.map((row) => Number(row.tip_amount) || 0))
      : 0;
    const total = subtotal - discountAmount + deliveryFee + tipAmount;
    res.json({
      success: true,
      message: `${orderType} bill generated.`,
      bill: {
        order_id: req.params.orderId,
        order_type: orderType,
        sequence: sequenceMap.get(req.params.orderId) || 0,
        created_at: rows[0].created_at,
        generated_at: billTimestamp.bill_generated_at,
        items: rows.map((row) => ({
          title: row.title,
          category: row.category,
          price: Number(row.price),
          quantity: Number(row.quantity),
          notes: row.notes || '',
          line_total: Number((Number(row.price) * Number(row.quantity)).toFixed(2)),
        })),
        subtotal: Number(subtotal.toFixed(2)),
        discount_amount: discountAmount,
        delivery_fee: Number(deliveryFee.toFixed(2)),
        tip_amount: Number(tipAmount.toFixed(2)),
        fees: Number((deliveryFee + tipAmount).toFixed(2)),
        total: Number(total.toFixed(2)),
        payment_method: rows[0].payment_method,
        payment_status: rows[0].payment_status,
        payment_channel: rows[0].payment_channel,
      },
    });
  } catch (error) {
    await connection.rollback();
    res.status(500).json({ error: error.message });
  } finally {
    connection.release();
  }
};

export const completeTakeoutPayment = async (req, res) => {
  const paymentChannel = String(req.body?.payment_channel || '').trim().toLowerCase();
  if (!PAYMENT_CHANNELS.has(paymentChannel)) {
    return res.status(400).json({ error: 'Payment channel must be online, cash, card, or digital.' });
  }
  if (req.body?.confirmed !== undefined && req.body.confirmed !== true) {
    return res.status(400).json({ error: 'Payment confirmation must be true.' });
  }

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.query(`
      SELECT order_type, payment_method, payment_status, payment_channel,
        bill_generated_at, operator_closed_at, completed, delivery_status
      FROM orders
      WHERE order_id = ?
      FOR UPDATE
    `, [req.params.orderId]);
    if (!rows.length) {
      await connection.rollback();
      return res.status(404).json({ error: 'Takeout order not found.' });
    }
    if (rows[0].order_type === 'Delivery') {
      if (rows[0].payment_method === 'cod') {
        if (rows[0].delivery_status !== 'delivered') {
          await connection.rollback();
          return res.status(409).json({ error: 'Delivery OTP verification is required before COD payment closure.' });
        }
        if (paymentChannel === 'online') {
          await connection.rollback();
          return res.status(400).json({ error: 'COD delivery payment cannot use the online channel.' });
        }
      } else if (rows[0].payment_method === 'online' && paymentChannel !== 'online') {
        await connection.rollback();
        return res.status(400).json({ error: 'Online delivery payment requires the online payment channel.' });
      }

      const [[total]] = await connection.query(`
        SELECT SUM(price * quantity) + MAX(delivery_fee) + MAX(tip_amount) AS cod_total
        FROM orders
        WHERE order_id = ? AND order_type = 'Delivery'
      `, [req.params.orderId]);
      await connection.query(`
        UPDATE orders
        SET payment_status = 'paid',
          payment_channel = ?,
          cod_collected_amount = CASE WHEN ? = 'cod' THEN ? ELSE cod_collected_amount END,
          bill_generated_at = COALESCE(bill_generated_at, CURRENT_TIMESTAMP),
          delivery_completed_at = COALESCE(delivery_completed_at, CURRENT_TIMESTAMP),
          operator_closed_at = COALESCE(operator_closed_at, CURRENT_TIMESTAMP),
          completed = 1
        WHERE order_id = ? AND order_type = 'Delivery'
      `, [
        paymentChannel,
        rows[0].payment_method,
        Number(total?.cod_total) || 0,
        req.params.orderId,
      ]);
      const [[closed]] = await connection.query(`
        SELECT payment_status, payment_channel, cod_collected_amount,
          bill_generated_at, delivery_completed_at, operator_closed_at, completed
        FROM orders
        WHERE order_id = ? AND order_type = 'Delivery'
        LIMIT 1
      `, [req.params.orderId]);
      await connection.commit();
      return res.json({
        success: true,
        message: 'Delivery payment completed and order closed.',
        order_id: req.params.orderId,
        order_type: 'Delivery',
        payment_status: closed.payment_status,
        payment_channel: closed.payment_channel,
        cod_collected_amount: closed.cod_collected_amount == null ? null : Number(closed.cod_collected_amount),
        bill_generated_at: closed.bill_generated_at,
        delivery_completed_at: closed.delivery_completed_at,
        operator_closed_at: closed.operator_closed_at,
        completed: Boolean(closed.completed),
      });
    }
    if (rows[0].order_type !== 'Takeout') {
      await connection.rollback();
      return res.status(400).json({ error: 'Payment completion is available for takeout orders only.' });
    }
    if (rows[0].payment_method === 'online' && paymentChannel !== 'online') {
      await connection.rollback();
      return res.status(400).json({ error: 'Online takeout payment requires the online payment channel.' });
    }
    if (rows[0].payment_method === 'cod' && paymentChannel === 'online') {
      await connection.rollback();
      return res.status(400).json({ error: 'COD takeout payment cannot use the online payment channel.' });
    }

    await connection.query(`
      UPDATE orders
      SET payment_status = 'paid',
          payment_channel = ?,
          bill_generated_at = COALESCE(bill_generated_at, CURRENT_TIMESTAMP),
          operator_closed_at = COALESCE(operator_closed_at, CURRENT_TIMESTAMP),
          kitchen_status = 'ready',
          completed = 1
      WHERE order_id = ? AND order_type = 'Takeout'
    `, [paymentChannel, req.params.orderId]);
    const [[closed]] = await connection.query(`
      SELECT payment_status, payment_channel, bill_generated_at, operator_closed_at, completed
      FROM orders
      WHERE order_id = ? AND order_type = 'Takeout'
      LIMIT 1
    `, [req.params.orderId]);
    await connection.commit();

    res.json({
      success: true,
      message: 'Takeout payment completed and order closed.',
      order_id: req.params.orderId,
      payment_status: closed.payment_status,
      payment_channel: closed.payment_channel,
      bill_generated_at: closed.bill_generated_at,
      operator_closed_at: closed.operator_closed_at,
      completed: Boolean(closed.completed),
    });
  } catch (error) {
    await connection.rollback();
    res.status(500).json({ error: error.message });
  } finally {
    connection.release();
  }
};

export const markDeliveryReady = async (req, res) => {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.query(
      'SELECT order_type, kot_generated, kitchen_status FROM orders WHERE order_id = ? FOR UPDATE',
      [req.params.orderId]
    );
    if (!rows.length) {
      await connection.rollback();
      return res.status(404).json({ error: 'Delivery order not found.' });
    }
    if (rows[0].order_type !== 'Delivery') {
      await connection.rollback();
      return res.status(400).json({ error: 'Ready status is available for delivery orders only.' });
    }
    if (!rows[0].kot_generated) {
      await connection.rollback();
      return res.status(409).json({ error: 'Generate KOT before marking items as ready or done.' });
    }
    await connection.query(`
      UPDATE orders
      SET kitchen_status = 'ready',
        operator_ready_at = COALESCE(operator_ready_at, CURRENT_TIMESTAMP)
      WHERE order_id = ? AND order_type = 'Delivery'
    `, [req.params.orderId]);
    const [[ready]] = await connection.query(
      'SELECT kitchen_status, operator_ready_at FROM orders WHERE order_id = ? AND order_type = ? LIMIT 1',
      [req.params.orderId, 'Delivery']
    );
    await connection.commit();
    res.json({
      success: true,
      message: 'Delivery order marked ready.',
      order_id: req.params.orderId,
      kitchen_status: ready.kitchen_status,
      operator_ready_at: ready.operator_ready_at,
    });
  } catch (error) {
    await connection.rollback();
    res.status(500).json({ error: error.message });
  } finally {
    connection.release();
  }
};

export const confirmDeliveryPickup = async (req, res) => {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.query(`
      SELECT order_type, kitchen_status, delivery_status, driver_id
      FROM orders
      WHERE order_id = ?
      FOR UPDATE
    `, [req.params.orderId]);
    if (!rows.length) {
      await connection.rollback();
      return res.status(404).json({ error: 'Delivery order not found.' });
    }
    if (rows[0].order_type !== 'Delivery') {
      await connection.rollback();
      return res.status(400).json({ error: 'Pickup confirmation is available for delivery orders only.' });
    }
    if (rows[0].kitchen_status !== 'ready') {
      await connection.rollback();
      return res.status(409).json({ error: 'The operator must mark the delivery ready before pickup.' });
    }
    if (!rows[0].driver_id) {
      await connection.rollback();
      return res.status(409).json({ error: 'A driver must be assigned before pickup.' });
    }
    if (!['accepted', 'picked_up'].includes(rows[0].delivery_status)) {
      await connection.rollback();
      return res.status(409).json({ error: 'The assigned driver must accept the delivery before pickup.' });
    }
    await connection.query(`
      UPDATE orders
      SET delivery_status = 'picked_up',
        driver_pickup_confirmed_at = COALESCE(driver_pickup_confirmed_at, CURRENT_TIMESTAMP)
      WHERE order_id = ? AND order_type = 'Delivery'
    `, [req.params.orderId]);
    const [[pickup]] = await connection.query(
      'SELECT delivery_status, driver_pickup_confirmed_at FROM orders WHERE order_id = ? AND order_type = ? LIMIT 1',
      [req.params.orderId, 'Delivery']
    );
    await connection.commit();
    res.json({
      success: true,
      message: 'Delivery pickup confirmed.',
      order_id: req.params.orderId,
      delivery_status: pickup.delivery_status,
      driver_pickup_confirmed_at: pickup.driver_pickup_confirmed_at,
      stage: 'out_for_delivery',
    });
  } catch (error) {
    await connection.rollback();
    res.status(500).json({ error: error.message });
  } finally {
    connection.release();
  }
};

export const getDineInSessions = async (_req, res) => {
  const [sessionRows] = await pool.query(`
    SELECT ds.id AS session_id, ds.table_id, ds.reservation_id, ds.status,
           ds.opened_at, ds.bill_requested_at, ds.bill_requested_by_waiter_id,
           t.table_number, t.zone AS table_zone, t.capacity, t.service_status AS table_service_status,
           t.assigned_waiter_id, aw.name AS assigned_waiter_name,
           bw.name AS bill_requested_by_waiter_name
    FROM dining_sessions ds
    JOIN \`tables\` t ON t.id = ds.table_id
    LEFT JOIN users aw ON aw.id = t.assigned_waiter_id
    LEFT JOIN users bw ON bw.id = ds.bill_requested_by_waiter_id
    WHERE ds.status IN ('open', 'billing')
    ORDER BY ds.status DESC, ds.opened_at ASC, ds.id ASC
  `);

  const sessionIds = sessionRows.map((s) => s.session_id);
  const [orderRows, sequenceMap, cleaningTables] = await Promise.all([
    sessionIds.length
      ? pool.query(`
          SELECT o.id, o.order_id, o.dining_session_id, o.created_at, o.completed,
                 o.payment_status, o.payment_channel, o.kot_generated, o.kot_generated_at,
                 o.operator_ready_at, o.bill_generated_at, o.operator_closed_at,
                 o.kitchen_status, o.item_status, o.item_done_at, o.served_at, o.is_cooked,
                 o.placed_by_waiter_id, w.name AS placed_by_waiter_name,
                 u.name AS customer_name, o.title, o.category, o.price, o.quantity, o.notes
          FROM orders o
          LEFT JOIN users w ON w.id = o.placed_by_waiter_id
          LEFT JOIN users u ON u.id = o.user_id
          WHERE o.dining_session_id IN (?) AND o.order_type = 'Dine In' AND o.item_status <> 'cancelled' AND o.is_cancelled = 0
          ORDER BY o.created_at ASC, o.order_id ASC, o.id ASC
        `, [sessionIds]).then((r) => r[0])
      : Promise.resolve([]),
    loadOperatorSequenceMap(pool, 'Dine In'),
    pool.query(`
      SELECT t.id, t.table_number, t.zone, t.capacity, t.service_status,
             t.assigned_waiter_id, aw.name AS assigned_waiter_name
      FROM \`tables\` t
      LEFT JOIN users aw ON aw.id = t.assigned_waiter_id
      WHERE t.service_status = 'cleaning'
      ORDER BY FIELD(t.zone, 'Indoor', 'Patio', 'Bar'), t.id
    `).then((r) => r[0]),
  ]);

  const sessionsMap = new Map(
    sessionRows.map((s) => [
      s.session_id,
      {
        session_id: s.session_id,
        table_id: s.table_id,
        table_number: s.table_number,
        table_zone: s.table_zone,
        capacity: s.capacity,
        table_service_status: s.table_service_status,
        assigned_waiter_id: s.assigned_waiter_id || null,
        assigned_waiter_name: s.assigned_waiter_name || null,
        reservation_id: s.reservation_id || null,
        status: s.status,
        billing: s.status === 'billing',
        opened_at: s.opened_at,
        bill_requested_at: s.bill_requested_at,
        bill_requested_by_waiter_id: s.bill_requested_by_waiter_id || null,
        bill_requested_by_waiter_name: s.bill_requested_by_waiter_name || null,
        round_count: 0,
        subtotal: 0,
        total: 0,
        ordersMap: new Map(),
      },
    ])
  );

  for (const row of orderRows) {
    const session = sessionsMap.get(row.dining_session_id);
    if (!session) continue;
    if (!session.ordersMap.has(row.order_id)) {
      session.ordersMap.set(row.order_id, {
        order_id: row.order_id,
        sequence: sequenceMap.get(row.order_id) || 0,
        created_at: row.created_at,
        placed_by_waiter_id: row.placed_by_waiter_id || null,
        placed_by_waiter_name: row.placed_by_waiter_name || null,
        customer_name: row.customer_name || null,
        kot_generated: Boolean(row.kot_generated),
        kot_generated_at: row.kot_generated_at,
        operator_ready_at: row.operator_ready_at,
        bill_generated: Boolean(row.bill_generated_at),
        bill_generated_at: row.bill_generated_at,
        operator_closed_at: row.operator_closed_at,
        kitchen_status: row.kitchen_status,
        completed: Boolean(row.completed),
        payment_status: row.payment_status,
        payment_channel: row.payment_channel,
        subtotal: 0,
        items: [],
      });
    }
    const order = session.ordersMap.get(row.order_id);
    const lineTotal = Number(row.price) * Number(row.quantity);
    order.subtotal += lineTotal;
    session.subtotal += lineTotal;
    session.total += lineTotal;
    order.items.push({
      id: row.id,
      title: row.title,
      category: row.category,
      price: Number(row.price),
      quantity: Number(row.quantity),
      notes: row.notes || '',
      line_total: Number(lineTotal.toFixed(2)),
      item_status: row.item_status,
      item_done_at: row.item_done_at,
      served_at: row.served_at,
      is_cooked: Boolean(row.is_cooked),
    });
  }

  const sessions = [...sessionsMap.values()].map(({ ordersMap, ...session }) => {
    const orders = [...ordersMap.values()].map((order) => ({
      ...order,
      subtotal: Number(order.subtotal.toFixed(2)),
    }));
    return {
      ...session,
      round_count: orders.length,
      subtotal: Number(session.subtotal.toFixed(2)),
      total: Number(session.total.toFixed(2)),
      orders,
    };
  });

  res.json({ sessions, cleaning_tables: cleaningTables });
};

export const markDineInItemDone = async (req, res) => {
  const { orderId, itemId } = req.params;
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [orderRows] = await connection.query(
      'SELECT id, dining_session_id, table_id, order_type, item_status, is_cancelled, kot_generated, kitchen_status, operator_ready_at FROM orders WHERE order_id = ? FOR UPDATE',
      [orderId]
    );
    if (!orderRows.length) {
      await connection.rollback();
      return res.status(404).json({ error: 'Order not found.' });
    }
    if (orderRows[0].order_type !== 'Dine In') {
      await connection.rollback();
      return res.status(400).json({ error: 'Per-item done transitions are available for dine-in orders only.' });
    }
    const targetItem = orderRows.find((r) => String(r.id) === String(itemId));
    if (!targetItem) {
      await connection.rollback();
      return res.status(404).json({ error: 'Order item not found in this order.' });
    }
    if (targetItem.item_status === 'cancelled' || Number(targetItem.is_cancelled)) {
      await connection.rollback();
      return res.status(409).json({ error: 'Cancelled items cannot be marked done.' });
    }
    if (!Number(targetItem.kot_generated)) {
      await connection.rollback();
      return res.status(409).json({ error: 'Generate KOT before marking items as ready or done.' });
    }

    if (['pending', 'sent_to_kitchen', 'preparing'].includes(targetItem.item_status)) {
      await connection.query(
        "UPDATE orders SET item_status = 'ready', item_done_at = COALESCE(item_done_at, CURRENT_TIMESTAMP), is_cooked = 1 WHERE id = ? AND order_id = ?",
        [itemId, orderId]
      );
    }

    const [updatedRows] = await connection.query(
      "SELECT id, item_status, item_done_at FROM orders WHERE order_id = ? AND item_status <> 'cancelled' AND is_cancelled = 0",
      [orderId]
    );
    const allItemsDone = updatedRows.length > 0 && updatedRows.every((r) => ['ready', 'served'].includes(r.item_status));
    if (allItemsDone) {
      await connection.query(
        "UPDATE orders SET kitchen_status = 'ready', operator_ready_at = COALESCE(operator_ready_at, CURRENT_TIMESTAMP) WHERE order_id = ?",
        [orderId]
      );
    } else if (orderRows[0].kitchen_status === 'pending') {
      await connection.query(
        "UPDATE orders SET kitchen_status = 'preparing' WHERE order_id = ? AND kitchen_status = 'pending'",
        [orderId]
      );
    }

    const [[finalItem]] = await connection.query(
      'SELECT id, item_status, item_done_at, kitchen_status, operator_ready_at FROM orders WHERE id = ?',
      [itemId]
    );
    await recordOrderActivity(connection, {
      orderId,
      diningSessionId: orderRows[0].dining_session_id,
      tableId: orderRows[0].table_id,
      actorUserId: req.user.id,
      actorRole: 'operator',
      eventType: allItemsDone ? 'order_ready' : 'item_marked_ready',
      metadata: { item_id: itemId, all_items_done: allItemsDone },
    });
    await connection.commit();

    res.json({
      success: true,
      order_id: orderId,
      item_id: finalItem.id,
      item_status: finalItem.item_status,
      item_done_at: finalItem.item_done_at,
      kitchen_status: finalItem.kitchen_status,
      operator_ready_at: finalItem.operator_ready_at,
      all_items_done: allItemsDone,
    });
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};

export const generateDineInSessionBill = async (req, res) => {
  const sessionId = Number(req.params.sessionId);
  if (!Number.isInteger(sessionId) || sessionId < 1) {
    return res.status(400).json({ error: 'Invalid dining session ID.' });
  }

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [sessions] = await connection.query(
      `SELECT ds.id, ds.table_id, ds.status, ds.opened_at, ds.bill_requested_at, t.table_number, t.zone AS table_zone, t.service_status AS table_service_status
       FROM dining_sessions ds
       JOIN \`tables\` t ON t.id = ds.table_id
       WHERE ds.id = ?
       FOR UPDATE`,
      [sessionId]
    );
    if (!sessions.length) {
      await connection.rollback();
      return res.status(404).json({ error: 'Dining session not found.' });
    }
    const session = sessions[0];

    if (session.status !== 'billing' || !session.bill_requested_at || session.table_service_status !== 'billing') {
      await connection.rollback();
      return res.status(409).json({ error: 'Waiter must request the bill before generating the final bill.' });
    }

    const [rows] = await connection.query(
      `SELECT o.id, o.order_id, o.created_at, o.title, o.category, o.price, o.quantity, o.notes,
              o.bill_generated_at, o.placed_by_waiter_id, w.name AS placed_by_waiter_name
       FROM orders o
       LEFT JOIN users w ON w.id = o.placed_by_waiter_id
       WHERE o.dining_session_id = ? AND o.order_type = 'Dine In' AND o.item_status <> 'cancelled' AND o.is_cancelled = 0
       ORDER BY o.created_at ASC, o.order_id ASC, o.id ASC
       FOR UPDATE`,
      [sessionId]
    );
    if (!rows.length) {
      await connection.rollback();
      return res.status(409).json({ error: 'No orders found in this dining session.' });
    }

    await connection.query(
      "UPDATE orders SET bill_generated_at = COALESCE(bill_generated_at, CURRENT_TIMESTAMP) WHERE dining_session_id = ? AND order_type = 'Dine In' AND is_cancelled = 0",
      [sessionId]
    );
    if (session.status === 'open') {
      await connection.query(
        "UPDATE dining_sessions SET status = 'billing', bill_requested_at = COALESCE(bill_requested_at, CURRENT_TIMESTAMP) WHERE id = ?",
        [sessionId]
      );
      await connection.query(
        "UPDATE `tables` SET service_status = 'billing' WHERE id = ?",
        [session.table_id]
      );
      await recordTableStatusChange(connection, {
        tableId: session.table_id,
        diningSessionId: sessionId,
        previousStatus: session.table_service_status,
        newStatus: 'billing',
        changedByUserId: req.user.id,
        reason: 'operator_generated_bill',
      });
    }
    await recordOrderActivity(connection, {
      diningSessionId: sessionId,
      tableId: session.table_id,
      actorUserId: req.user.id,
      actorRole: 'operator',
      eventType: 'session_bill_generated',
    });
    const [[billTs]] = await connection.query(
      'SELECT MAX(bill_generated_at) AS generated_at FROM orders WHERE dining_session_id = ?',
      [sessionId]
    );
    await connection.commit();

    const roundsMap = new Map();
    let subtotal = 0;
    const allItems = [];
    for (const row of rows) {
      if (!roundsMap.has(row.order_id)) {
        roundsMap.set(row.order_id, {
          order_id: row.order_id,
          created_at: row.created_at,
          placed_by_waiter_id: row.placed_by_waiter_id || null,
          placed_by_waiter_name: row.placed_by_waiter_name || null,
          subtotal: 0,
          items: [],
        });
      }
      const lineTotal = Number((Number(row.price) * Number(row.quantity)).toFixed(2));
      subtotal += lineTotal;
      const itemObj = {
        id: row.id,
        order_id: row.order_id,
        title: row.title,
        category: row.category,
        price: Number(row.price),
        quantity: Number(row.quantity),
        notes: row.notes || '',
        line_total: lineTotal,
      };
      roundsMap.get(row.order_id).subtotal += lineTotal;
      roundsMap.get(row.order_id).items.push(itemObj);
      allItems.push(itemObj);
    }

    const rounds = [...roundsMap.values()].map((r) => ({ ...r, subtotal: Number(r.subtotal.toFixed(2)) }));
    const roundedSubtotal = Number(subtotal.toFixed(2));
    const bill = {
      session_id: sessionId,
      table_id: session.table_id,
      table_number: session.table_number,
      table_zone: session.table_zone,
      opened_at: session.opened_at,
      generated_at: billTs.generated_at,
      round_count: rounds.length,
      rounds,
      items: allItems,
      subtotal: roundedSubtotal,
      total: roundedSubtotal,
    };
    bill.txt = formatDineInBillText({ title: 'DINE-IN FINAL BILL', ...bill });

    res.json({
      success: true,
      message: 'Dine-in session bill generated.',
      bill,
    });
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};

export const completeDineInSessionPayment = async (req, res) => {
  const sessionId = Number(req.params.sessionId);
  if (!Number.isInteger(sessionId) || sessionId < 1) {
    return res.status(400).json({ error: 'Invalid dining session ID.' });
  }
  const paymentChannel = String(req.body?.payment_channel || '').trim().toLowerCase();
  if (!DINE_IN_PAYMENT_CHANNELS.has(paymentChannel)) {
    return res.status(400).json({ error: 'Dine-in payment channel must be cash, card, or digital.' });
  }
  if (req.body?.confirmed !== true) {
    return res.status(400).json({ error: 'Payment confirmation must be true.' });
  }

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [sessions] = await connection.query(
      `SELECT ds.id, ds.table_id, ds.status, ds.opened_at, ds.bill_requested_at, t.table_number, t.zone AS table_zone, t.service_status AS table_service_status
       FROM dining_sessions ds
       JOIN \`tables\` t ON t.id = ds.table_id
       WHERE ds.id = ?
       FOR UPDATE`,
      [sessionId]
    );
    if (!sessions.length) {
      await connection.rollback();
      return res.status(404).json({ error: 'Dining session not found.' });
    }
    const session = sessions[0];
    if (session.status === 'closed') {
      await connection.rollback();
      return res.status(409).json({ error: 'This dining session is already closed.' });
    }
    if (session.status !== 'billing' || !session.bill_requested_at || session.table_service_status !== 'billing') {
      await connection.rollback();
      return res.status(409).json({ error: 'Waiter must request the bill before generating the final bill.' });
    }

    const [rows] = await connection.query(
      `SELECT o.id, o.order_id, o.created_at, o.title, o.category, o.price, o.quantity, o.notes,
              o.placed_by_waiter_id, w.name AS placed_by_waiter_name
       FROM orders o
       LEFT JOIN users w ON w.id = o.placed_by_waiter_id
       WHERE o.dining_session_id = ? AND o.order_type = 'Dine In' AND o.item_status <> 'cancelled' AND o.is_cancelled = 0
       ORDER BY o.created_at ASC, o.order_id ASC, o.id ASC
       FOR UPDATE`,
      [sessionId]
    );
    if (!rows.length) {
      await connection.rollback();
      return res.status(409).json({ error: 'Cannot close a dining session with no orders.' });
    }

    await connection.query(
      `UPDATE orders
       SET payment_status = 'paid',
           payment_channel = ?,
           bill_generated_at = COALESCE(bill_generated_at, CURRENT_TIMESTAMP),
           operator_closed_at = COALESCE(operator_closed_at, CURRENT_TIMESTAMP),
           completed = 1
       WHERE dining_session_id = ? AND order_type = 'Dine In' AND is_cancelled = 0`,
      [paymentChannel, sessionId]
    );
    await connection.query(
      "UPDATE dining_sessions SET status = 'closed', closed_at = COALESCE(closed_at, CURRENT_TIMESTAMP) WHERE id = ?",
      [sessionId]
    );
    await connection.query(
      "UPDATE `tables` SET service_status = 'cleaning' WHERE id = ?",
      [session.table_id]
    );
    await recordTableStatusChange(connection, {
      tableId: session.table_id,
      diningSessionId: sessionId,
      previousStatus: session.table_service_status,
      newStatus: 'cleaning',
      changedByUserId: req.user.id,
      reason: 'session_payment_completed',
    });
    await recordOrderActivity(connection, {
      diningSessionId: sessionId,
      tableId: session.table_id,
      actorUserId: req.user.id,
      actorRole: 'operator',
      eventType: 'session_payment_completed',
      metadata: { payment_channel: paymentChannel },
    });

    const [[closedSession]] = await connection.query(
      'SELECT closed_at FROM dining_sessions WHERE id = ?',
      [sessionId]
    );
    const [[closedOrderTs]] = await connection.query(
      'SELECT MAX(bill_generated_at) AS bill_generated_at, MAX(operator_closed_at) AS operator_closed_at FROM orders WHERE dining_session_id = ?',
      [sessionId]
    );
    await connection.commit();

    const roundsMap = new Map();
    let subtotal = 0;
    for (const row of rows) {
      if (!roundsMap.has(row.order_id)) {
        roundsMap.set(row.order_id, {
          order_id: row.order_id,
          created_at: row.created_at,
          placed_by_waiter_name: row.placed_by_waiter_name || null,
          subtotal: 0,
          items: [],
        });
      }
      const lineTotal = Number((Number(row.price) * Number(row.quantity)).toFixed(2));
      subtotal += lineTotal;
      roundsMap.get(row.order_id).subtotal += lineTotal;
      roundsMap.get(row.order_id).items.push({
        id: row.id,
        title: row.title,
        price: Number(row.price),
        quantity: Number(row.quantity),
        notes: row.notes || '',
        line_total: lineTotal,
      });
    }

    const rounds = [...roundsMap.values()].map((r) => ({ ...r, subtotal: Number(r.subtotal.toFixed(2)) }));
    const roundedSubtotal = Number(subtotal.toFixed(2));
    const receipt = {
      session_id: sessionId,
      table_id: session.table_id,
      table_number: session.table_number,
      table_zone: session.table_zone,
      opened_at: session.opened_at,
      generated_at: closedOrderTs.bill_generated_at,
      closed_at: closedSession.closed_at,
      payment_status: 'paid',
      payment_channel: paymentChannel,
      rounds,
      subtotal: roundedSubtotal,
      total: roundedSubtotal,
    };
    receipt.txt = formatDineInBillText({ title: 'DINE-IN PAYMENT RECEIPT', ...receipt });

    res.json({
      success: true,
      message: 'Dine-in session payment completed and table moved to cleaning.',
      session_id: sessionId,
      table_id: session.table_id,
      table_service_status: 'cleaning',
      payment_status: 'paid',
      payment_channel: paymentChannel,
      operator_closed_at: closedOrderTs.operator_closed_at,
      closed_at: closedSession.closed_at,
      receipt,
    });
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};

export const markTableAvailable = async (req, res) => {
  const tableId = Number(req.params.tableId);
  if (!Number.isInteger(tableId) || tableId < 1) {
    return res.status(400).json({ error: 'Invalid table ID.' });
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
    if (tables[0].service_status !== 'cleaning') {
      await connection.rollback();
      return res.status(409).json({ error: 'Only tables in cleaning status can be marked available.' });
    }

    await connection.query(
      "UPDATE `tables` SET service_status = 'available' WHERE id = ?",
      [tableId]
    );
    await recordTableStatusChange(connection, {
      tableId,
      previousStatus: tables[0].service_status,
      newStatus: 'available',
      changedByUserId: req.user.id,
      reason: 'cleaning_completed',
    });
    await connection.commit();

    res.json({
      success: true,
      message: 'Table marked available.',
      table_id: tableId,
      service_status: 'available',
    });
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};
