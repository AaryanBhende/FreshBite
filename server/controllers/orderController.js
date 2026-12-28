import pool from '../config/db.js';
import nodemailer from 'nodemailer';
import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { recordOrderActivity, recordTableStatusChange } from '../utils/dineInAudit.js';

const CAFE_LOCATION = { lat: 15.4800, lng: 73.8080 };
const toRadians = (degrees) => degrees * Math.PI / 180;
const takeoutStage = (order) => {
  if (order.completed) return 'completed';
  if (order.kitchen_status === 'ready') return 'ready';
  if (order.kitchen_status === 'preparing') return 'preparing';
  return 'placed';
};
const dineInStage = (order) => {
  if (order.completed || order.operator_closed_at || order.payment_status === 'paid') return 'completed';
  if (order.kitchen_status === 'ready') return 'ready';
  if (order.kitchen_status === 'preparing') return 'preparing';
  return 'placed';
};

function calculateDeliveryFee(coordinates) {
  if (typeof coordinates !== 'string') return null;
  const [lat, lng] = coordinates.split(',').map(Number);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  const deltaLat = toRadians(lat - CAFE_LOCATION.lat);
  const deltaLng = toRadians(lng - CAFE_LOCATION.lng);
  const rawA = Math.sin(deltaLat / 2) ** 2
    + Math.cos(toRadians(CAFE_LOCATION.lat)) * Math.cos(toRadians(lat)) * Math.sin(deltaLng / 2) ** 2;
  const a = Math.min(1, Math.max(0, rawA));
  const distanceKm = 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Number((30 + Math.max(0, distanceKm - 3) * 5).toFixed(2));
}

// GET a page of complete order groups with customer, driver, and failure metadata
export const getOrders = async (req, res) => {
  try {
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = Math.min(50, Math.max(1, Number.parseInt(req.query.limit, 10) || 10));
    const offset = (page - 1) * limit;
    const [[countRow]] = await pool.query(`
      SELECT COUNT(DISTINCT order_id) AS total,
        COUNT(DISTINCT CASE WHEN delivery_status = 'failed' AND delivery_failure_read_at IS NULL THEN order_id END) AS unread_failure_count
      FROM orders
    `);
    const [orderGroups] = await pool.query(`
      SELECT order_id, MAX(created_at) AS latest_created_at
      FROM orders
      GROUP BY order_id
      ORDER BY latest_created_at DESC
      LIMIT ? OFFSET ?
    `, [limit, offset]);
    const orderIds = orderGroups.map((group) => group.order_id);
    let rows = [];
    if (orderIds.length) {
      const placeholders = orderIds.map(() => '?').join(', ');
      const [orderRows] = await pool.query(`
      SELECT orders.*, users.name AS username, driver.name AS driver_name, \`tables\`.table_number, \`tables\`.zone AS table_zone,
        COALESCE(tb.name, placed_waiter.name) AS taken_by_name,
        COALESCE(tb.role, placed_waiter.role) AS taken_by_role,
        placed_waiter.name AS placed_by_waiter_name, ow.name AS table_owner_waiter_name,
        (SELECT served_user.name
         FROM order_activity served_event
         LEFT JOIN users served_user ON served_user.id = served_event.actor_user_id
         WHERE served_event.order_id = orders.order_id AND served_event.event_type = 'item_served'
         ORDER BY served_event.created_at DESC, served_event.id DESC LIMIT 1) AS served_by_name
      FROM orders
      LEFT JOIN users ON orders.user_id = users.id
      LEFT JOIN users driver ON orders.driver_id = driver.id
      LEFT JOIN users tb ON orders.taken_by_user_id = tb.id
      LEFT JOIN users placed_waiter ON orders.placed_by_waiter_id = placed_waiter.id
      LEFT JOIN users ow ON orders.table_owner_waiter_id = ow.id
      LEFT JOIN \`tables\` ON orders.table_id = \`tables\`.id
      WHERE orders.order_id IN (${placeholders})
      ORDER BY orders.created_at DESC
      `, orderIds);
      rows = orderRows.map(({ delivery_otp_hash, delivery_otp_expires_at, delivery_otp_attempts, ...safeRow }) => {
        safeRow.is_on_behalf = Boolean(safeRow.taken_by_role === 'waiter' && safeRow.table_owner_waiter_id
          && safeRow.taken_by_user_id && safeRow.taken_by_user_id !== safeRow.table_owner_waiter_id);
        if (safeRow.order_type === 'Dine In') safeRow.stage = dineInStage(safeRow);
        if (safeRow.order_type === 'Takeout') safeRow.stage = takeoutStage(safeRow);
        if (safeRow.order_type === 'Delivery') {
          safeRow.stage = safeRow.delivery_status === 'awaiting_otp'
            ? 'awaiting_delivery_otp'
            : safeRow.delivery_status === 'picked_up'
              ? 'out_for_delivery'
              : safeRow.delivery_status === 'delivered'
                ? (safeRow.completed ? 'completed' : 'delivered')
                : safeRow.delivery_status === 'failed'
                  ? 'delivery_failed'
                  : safeRow.kitchen_status === 'ready'
                    ? 'ready'
                    : safeRow.kitchen_status === 'preparing'
                      ? 'preparing'
                      : 'placed';
        }
        return safeRow;
      });
    }
    const total = Number(countRow?.total || 0);
    res.json({
      orders: rows,
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit), hasMore: offset + orderGroups.length < total },
      unreadFailureCount: Number(countRow?.unread_failure_count || 0),
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

export const markDeliveryFailureRead = async (req, res) => {
  try {
    const [result] = await pool.query(
      "UPDATE orders SET delivery_failure_read_at = CURRENT_TIMESTAMP WHERE order_id = ? AND delivery_status = 'failed' AND delivery_failure_read_at IS NULL",
      [req.params.orderId]
    );
    if (!result.affectedRows) {
      const [[order]] = await pool.query("SELECT order_id FROM orders WHERE order_id = ? AND delivery_status = 'failed' LIMIT 1", [req.params.orderId]);
      if (!order) return res.status(404).json({ error: 'Failed delivery not found.' });
    }
    res.json({ success: true, read: true });
  } catch (error) { res.status(500).json({ error: error.message }); }
};

export const markDeliveryPickedUp = async (req, res) => {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.query('SELECT order_type, kitchen_status, delivery_status, completed FROM orders WHERE order_id = ? FOR UPDATE', [req.params.orderId]);
    if (!rows.length) { await connection.rollback(); return res.status(404).json({ error: 'Order not found.' }); }
    const order = rows[0];
    if (!['Delivery', 'Takeout'].includes(order.order_type)) {
      await connection.rollback();
      return res.status(400).json({ error: 'Pickup confirmation is only available for delivery or takeout orders.' });
    }
    if (order.kitchen_status !== 'ready') {
      await connection.rollback();
      return res.status(409).json({ error: 'The kitchen must mark this order ready before pickup.' });
    }
    if (order.order_type === 'Takeout') {
      await connection.rollback();
      return res.status(409).json({ error: 'Takeout orders must be completed by the operator after payment.' });
    }
    if (order.delivery_status === 'picked_up') { await connection.rollback(); return res.json({ message: 'Pickup was already confirmed.', status: 'picked_up' }); }
    if (order.delivery_status !== 'accepted') { await connection.rollback(); return res.status(409).json({ error: 'The assigned driver must accept this delivery before pickup can be confirmed.' }); }
    await connection.query("UPDATE orders SET delivery_status = 'picked_up', driver_pickup_confirmed_at = COALESCE(driver_pickup_confirmed_at, NOW()) WHERE order_id = ?", [req.params.orderId]);
    await connection.commit();
    res.json({ message: 'Driver pickup confirmed.', status: 'picked_up' });
  } catch (error) { await connection.rollback(); res.status(500).json({ error: error.message }); }
  finally { connection.release(); }
};

export const getDriverAvailability = async (req, res) => {
  try {
    const [rows] = await pool.query(
      "SELECT is_available FROM users WHERE id = ? AND role = 'driver'",
      [req.user.id]
    );
    if (!rows.length) return res.status(404).json({ error: 'Driver account not found.' });
    res.json({ available: Boolean(rows[0].is_available) });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

export const updateDriverAvailability = async (req, res) => {
  const available = req.body?.available;
  if (typeof available !== 'boolean') {
    return res.status(400).json({ error: 'Availability must be true or false.' });
  }

  try {
    await pool.query(
      "UPDATE users SET is_available = ? WHERE id = ? AND role = 'driver'",
      [available ? 1 : 0, req.user.id]
    );
    const [rows] = await pool.query(
      "SELECT is_available FROM users WHERE id = ? AND role = 'driver'",
      [req.user.id]
    );
    if (!rows.length) return res.status(404).json({ error: 'Driver account not found.' });
    res.json({ available: Boolean(rows[0].is_available) });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

export const getDriverOrders = async (req, res) => {
  try {
    const [rows] = await pool.query(`SELECT o.order_id, o.order_type, o.address, o.coordinates, o.delivery_status, o.kitchen_status, o.delivery_failure_reason, o.delivery_otp_expires_at,
      o.created_at, o.payment_method, o.payment_status, o.payment_channel, o.cod_collected_amount,
      o.delivery_fee, o.tip_amount, o.price, u.name AS customer_name, o.title, o.quantity, o.notes
      FROM orders o LEFT JOIN users u ON u.id = o.user_id
      WHERE o.driver_id = ? AND o.delivery_status IN ('assigned', 'accepted', 'picked_up', 'awaiting_otp') ORDER BY o.created_at`, [req.user.id]);
    const groups = new Map();
    rows.forEach(row => {
      if (!groups.has(row.order_id)) groups.set(row.order_id, {
        order_id: row.order_id,
        order_type: row.order_type,
        address: row.address,
        coordinates: row.coordinates,
        delivery_status: row.delivery_status,
        kitchen_status: row.kitchen_status,
        delivery_failure_reason: row.delivery_failure_reason,
        delivery_otp_expires_at: row.delivery_otp_expires_at,
        created_at: row.created_at,
        customer_name: row.customer_name,
        payment_method: row.payment_method,
        payment_status: row.payment_status,
        payment_channel: row.payment_channel,
        cod_collected_amount: row.cod_collected_amount == null ? null : Number(row.cod_collected_amount),
        delivery_fee: Number(row.delivery_fee) || 0,
        tip_amount: Number(row.tip_amount) || 0,
        items: [],
      });
      groups.get(row.order_id).items.push({ title: row.title, quantity: row.quantity, notes: row.notes, price: Number(row.price) });
    });
    res.json([...groups.values()]);
  } catch (error) { res.status(500).json({ error: error.message }); }
};

export const getDriverOrderHistory = async (req, res) => {
  const { start_date: startDate, end_date: endDate } = req.query;
  const isValidDate = (value) => {
    if (value === undefined) return true;
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  };
  if (!isValidDate(startDate) || !isValidDate(endDate)) {
    return res.status(400).json({ error: 'start_date and end_date must be valid dates in YYYY-MM-DD format.' });
  }
  if (startDate && endDate && startDate > endDate) {
    return res.status(400).json({ error: 'start_date must be on or before end_date.' });
  }

  const rawPage = Number(req.query.page);
  const requestedPage = Number.isSafeInteger(rawPage) && rawPage > 0 ? rawPage : 1;
  const rawLimit = Number(req.query.limit);
  const limit = Number.isSafeInteger(rawLimit) ? Math.min(50, Math.max(1, rawLimit)) : 5;
  const driverId = req.user.id;
  const conditions = ['driver_id = ?', 'order_type = ?'];
  const filterParams = [driverId, 'Delivery'];
  if (startDate) { conditions.push('DATE(created_at) >= ?'); filterParams.push(startDate); }
  if (endDate) { conditions.push('DATE(created_at) <= ?'); filterParams.push(endDate); }
  const where = `WHERE ${conditions.join(' AND ')}`;

  try {
    const [[summaryRows]] = await pool.query(`
      SELECT COUNT(*) AS total, COALESCE(SUM(fees), 0) AS fees,
        COALESCE(SUM(tips), 0) AS tips, COALESCE(SUM(fees + tips), 0) AS payout
      FROM (
        SELECT order_id, MAX(COALESCE(delivery_fee, 0)) AS fees, MAX(COALESCE(tip_amount, 0)) AS tips
        FROM orders ${where}
        GROUP BY order_id
      ) AS per_order_totals
    `, filterParams);
    const total = Number(summaryRows?.total) || 0;
    const totalPages = Math.ceil(total / limit);
    const page = Math.min(requestedPage, totalPages || 1);
    const offset = (page - 1) * limit;
    const [orderGroups] = await pool.query(`
      SELECT page_groups.order_id, page_groups.latest_created_at, page_groups.created_day,
        (
          SELECT COUNT(*)
          FROM (
            SELECT order_id, MAX(created_at) AS latest_created_at
            FROM orders
            WHERE driver_id = ? AND order_type = 'Delivery'
            GROUP BY order_id
          ) AS all_driver_groups
          WHERE DATE(all_driver_groups.latest_created_at) = DATE(page_groups.latest_created_at)
            AND (
              all_driver_groups.latest_created_at < page_groups.latest_created_at
              OR (all_driver_groups.latest_created_at = page_groups.latest_created_at AND BINARY all_driver_groups.order_id <= BINARY page_groups.order_id)
            )
        ) AS daily_sequence
      FROM (
        SELECT order_id, MAX(created_at) AS latest_created_at, DATE(MAX(created_at)) AS created_day
        FROM orders ${where}
        GROUP BY order_id
        ORDER BY latest_created_at DESC, order_id DESC
        LIMIT ? OFFSET ?
      ) AS page_groups
      ORDER BY page_groups.latest_created_at DESC, page_groups.order_id DESC
    `, [driverId, ...filterParams, limit, offset]);

    let rows = [];
    if (orderGroups.length) {
      const orderIds = orderGroups.map((group) => group.order_id);
      const placeholders = orderIds.map(() => '?').join(', ');
      const [orderRows] = await pool.query(`
        SELECT o.order_id, o.order_type, o.address, o.delivery_status, o.kitchen_status,
          o.delivery_failure_reason, o.created_at, o.delivery_fee, o.tip_amount,
          u.name AS customer_name, o.title, o.quantity, o.notes
        FROM orders o LEFT JOIN users u ON u.id = o.user_id
        WHERE o.driver_id = ? AND o.order_type = ? AND o.order_id IN (${placeholders})
        ORDER BY o.created_at DESC, o.order_id DESC, o.id DESC
      `, [driverId, 'Delivery', ...orderIds]);
      rows = orderRows;
    }

    const groups = new Map(orderGroups.map((group) => [group.order_id, {
      order_id: group.order_id,
      order_type: 'Delivery',
      created_at: group.latest_created_at,
      created_day: group.created_day,
      daily_sequence: Number(group.daily_sequence),
      delivery_fee: 0,
      tip_amount: 0,
      items: [],
    }]));
    for (const row of rows) {
      const group = groups.get(row.order_id);
      group.address = row.address;
      group.delivery_status = row.delivery_status;
      group.kitchen_status = row.kitchen_status;
      group.delivery_failure_reason = row.delivery_failure_reason;
      group.customer_name = row.customer_name;
      group.delivery_fee = Math.max(group.delivery_fee, Number(row.delivery_fee) || 0);
      group.tip_amount = Math.max(group.tip_amount, Number(row.tip_amount) || 0);
      group.items.push({ title: row.title, quantity: row.quantity, notes: row.notes });
    }

    res.json({
      deliveries: [...groups.values()],
      pagination: {
        page,
        limit,
        total,
        totalPages,
        hasMore: offset + orderGroups.length < total,
      },
      summary: {
        deliveries: total,
        fees: Number(summaryRows?.fees) || 0,
        tips: Number(summaryRows?.tips) || 0,
        payout: Number(summaryRows?.payout) || 0,
      },
    });
  } catch {
    res.status(500).json({ error: 'Could not load driver delivery history.' });
  }
};

const hashDeliveryOtp = (otp) => createHmac('sha256', process.env.DELIVERY_OTP_SECRET || process.env.JWT_SECRET || 'freshbite_secret_key_123').update(otp).digest();

export const generateDeliveryOtp = async (req, res) => {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.query(`
      SELECT o.delivery_status, u.email, u.name
      FROM orders o
      LEFT JOIN users u ON u.id = o.user_id
      WHERE o.order_id = ? AND o.driver_id = ?
      FOR UPDATE
    `, [req.params.orderId, req.user.id]);
    if (!rows.length) { await connection.rollback(); return res.status(404).json({ error: 'Assigned delivery not found.' }); }
    if (!['picked_up', 'awaiting_otp'].includes(rows[0].delivery_status)) {
      await connection.rollback();
      return res.status(409).json({ error: 'Confirm pickup before generating a delivery verification code.' });
    }
    const customerEmail = String(rows[0].email || '').trim();
    if (!customerEmail) {
      await connection.rollback();
      return res.status(422).json({ error: 'Customer email is missing. The delivery OTP could not be sent.' });
    }
    const otp = String(randomInt(0, 10000)).padStart(4, '0');
    await connection.query("UPDATE orders SET delivery_status = 'awaiting_otp', delivery_otp_hash = ?, delivery_otp_expires_at = DATE_ADD(NOW(), INTERVAL 5 MINUTE), delivery_otp_attempts = 0, delivery_otp_sent_at = NOW() WHERE order_id = ? AND driver_id = ?", [hashDeliveryOtp(otp), req.params.orderId, req.user.id]);
    const [[expiry]] = await connection.query('SELECT delivery_otp_expires_at FROM orders WHERE order_id = ? LIMIT 1', [req.params.orderId]);
    try {
      const otpSmtpHost = String(process.env.OTP_SMTP_HOST || '').trim();
      const otpSmtpPort = Number(process.env.OTP_SMTP_PORT);
      const otpSmtpUser = String(process.env.OTP_SMTP_USER || '').trim();
      const otpSmtpPass = String(process.env.OTP_SMTP_PASS || '').trim();
      const otpFromEmail = String(process.env.OTP_FROM_EMAIL || otpSmtpUser || 'aaryanbhendecr@gmail.com').trim();
      if (!otpSmtpHost || !Number.isInteger(otpSmtpPort) || !otpSmtpUser || !otpSmtpPass) {
        await connection.rollback();
        return res.status(503).json({ error: 'Delivery OTP email service is not configured. Please try again later.' });
      }
      const transporter = nodemailer.createTransport({
        host: otpSmtpHost,
        port: otpSmtpPort,
        secure: String(process.env.OTP_SMTP_SECURE || '').trim().toLowerCase() === 'true'
          || otpSmtpPort === 465,
        auth: { user: otpSmtpUser, pass: otpSmtpPass },
      });
      await transporter.sendMail({
        from: `"FreshBite" <${otpFromEmail}>`,
        to: customerEmail,
        subject: `FreshBite delivery OTP · ${req.params.orderId}`,
        text: `Your FreshBite delivery OTP is ${otp}. It expires in 5 minutes.\nOrder: ${req.params.orderId}`,
        html: `<div style="font-family:Arial,sans-serif"><h2>FreshBite Delivery OTP</h2><p>Order: <strong>${req.params.orderId}</strong></p><p style="font-size:28px;font-weight:bold;letter-spacing:6px">${otp}</p><p>This code expires in 5 minutes.</p></div>`,
      });
    } catch {
      await connection.rollback();
      return res.status(502).json({ error: 'Delivery OTP could not be emailed. Please try again.' });
    }
    await connection.commit();
    res.json({
      message: 'Delivery verification code generated and emailed to the customer.',
      otp,
      expires_at: expiry.delivery_otp_expires_at,
      otp_sent: true,
    });
  } catch (error) { await connection.rollback(); res.status(500).json({ error: error.message }); }
  finally { connection.release(); }
};

export const verifyDeliveryOtp = async (req, res) => {
  const otp = String(req.body?.otp || '');
  if (!/^\d{4}$/.test(otp)) return res.status(400).json({ error: 'Enter the four-digit delivery verification code.' });
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.query('SELECT delivery_otp_hash, delivery_otp_attempts, delivery_otp_expires_at > NOW() AS otp_is_valid, payment_method, payment_status FROM orders WHERE order_id = ? AND user_id = ? AND order_type = \'Delivery\' FOR UPDATE', [req.params.orderId, req.user.id]);
    if (!rows.length) { await connection.rollback(); return res.status(404).json({ error: 'Delivery order not found.' }); }
    const order = rows[0];
    if (!order.delivery_otp_hash) { await connection.rollback(); return res.status(409).json({ error: 'No active verification code. Ask your driver to generate or regenerate one.' }); }
    if (!order.otp_is_valid) { await connection.rollback(); return res.status(410).json({ error: 'This verification code has expired. Ask your driver to regenerate it.' }); }
    if (Number(order.delivery_otp_attempts) >= 5) { await connection.rollback(); return res.status(429).json({ error: 'Too many incorrect attempts. Ask your driver to generate a new code.' }); }
    const storedHash = Buffer.from(order.delivery_otp_hash);
    if (storedHash.length !== 32 || !timingSafeEqual(storedHash, hashDeliveryOtp(otp))) {
      const attempts = Number(order.delivery_otp_attempts) + 1;
      await connection.query('UPDATE orders SET delivery_otp_attempts = ?, delivery_otp_hash = IF(? >= 5, NULL, delivery_otp_hash), delivery_otp_expires_at = IF(? >= 5, NULL, delivery_otp_expires_at) WHERE order_id = ? AND user_id = ?', [attempts, attempts, attempts, req.params.orderId, req.user.id]);
      await connection.commit();
      return res.status(attempts >= 5 ? 429 : 400).json({ error: attempts >= 5 ? 'Too many incorrect attempts. Ask your driver to generate a new code.' : 'That verification code is incorrect.' });
    }

    const isOnline = order.payment_method === 'online' || order.payment_status === 'paid';
    await connection.query(`
      UPDATE orders
      SET delivery_status = 'delivered',
        delivery_completed_at = COALESCE(delivery_completed_at, NOW()),
        delivery_otp_verified_at = COALESCE(delivery_otp_verified_at, NOW()),
        completed = ?,
        operator_closed_at = CASE WHEN ? = 1 THEN COALESCE(operator_closed_at, NOW()) ELSE operator_closed_at END,
        payment_status = CASE WHEN ? = 1 THEN 'paid' ELSE payment_status END,
        delivery_otp_hash = NULL,
        delivery_otp_expires_at = NULL,
        delivery_otp_attempts = 0
      WHERE order_id = ? AND user_id = ?
    `, [isOnline ? 1 : 0, isOnline ? 1 : 0, isOnline ? 1 : 0, req.params.orderId, req.user.id]);
    await connection.commit();
    res.json({ message: 'Delivery confirmed. Thank you!', status: 'delivered' });
  } catch (error) { await connection.rollback(); res.status(500).json({ error: error.message }); }
  finally { connection.release(); }
};

export const verifyDeliveryOtpByDriver = async (req, res) => {
  const otp = String(req.body?.otp || '');
  if (!/^\d{4}$/.test(otp)) return res.status(400).json({ error: 'Enter the four-digit delivery verification code.' });
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.query(`
      SELECT delivery_otp_hash, delivery_otp_attempts,
        delivery_otp_expires_at > NOW() AS otp_is_valid,
        payment_method, payment_status
      FROM orders
      WHERE order_id = ? AND driver_id = ? AND order_type = 'Delivery'
      FOR UPDATE
    `, [req.params.orderId, req.user.id]);
    if (!rows.length) {
      await connection.rollback();
      return res.status(404).json({ error: 'Assigned delivery not found.' });
    }
    const order = rows[0];
    if (!order.delivery_otp_hash) {
      await connection.rollback();
      return res.status(409).json({ error: 'No active verification code. Generate an OTP before verification.' });
    }
    if (!order.otp_is_valid) {
      await connection.rollback();
      return res.status(410).json({ error: 'This verification code has expired. Generate a new code.' });
    }
    if (Number(order.delivery_otp_attempts) >= 5) {
      await connection.rollback();
      return res.status(429).json({ error: 'Too many incorrect attempts. Generate a new code.' });
    }
    const storedHash = Buffer.from(order.delivery_otp_hash);
    if (storedHash.length !== 32 || !timingSafeEqual(storedHash, hashDeliveryOtp(otp))) {
      const attempts = Number(order.delivery_otp_attempts) + 1;
      await connection.query(`
        UPDATE orders
        SET delivery_otp_attempts = ?,
          delivery_otp_hash = IF(? >= 5, NULL, delivery_otp_hash),
          delivery_otp_expires_at = IF(? >= 5, NULL, delivery_otp_expires_at)
        WHERE order_id = ? AND driver_id = ?
      `, [attempts, attempts, attempts, req.params.orderId, req.user.id]);
      await connection.commit();
      return res.status(attempts >= 5 ? 429 : 400).json({
        error: attempts >= 5 ? 'Too many incorrect attempts. Generate a new code.' : 'That verification code is incorrect.',
      });
    }

    const isOnline = order.payment_method === 'online' || order.payment_status === 'paid';
    await connection.query(`
      UPDATE orders
      SET delivery_status = 'delivered',
        delivery_completed_at = COALESCE(delivery_completed_at, NOW()),
        delivery_otp_verified_at = COALESCE(delivery_otp_verified_at, NOW()),
        bill_generated_at = CASE WHEN bill_generated_at IS NULL THEN NOW() ELSE bill_generated_at END,
        completed = ?,
        operator_closed_at = CASE WHEN ? = 1 THEN COALESCE(operator_closed_at, NOW()) ELSE operator_closed_at END,
        payment_status = CASE WHEN ? = 1 THEN 'paid' ELSE payment_status END,
        delivery_otp_hash = NULL,
        delivery_otp_expires_at = NULL,
        delivery_otp_attempts = 0
      WHERE order_id = ? AND driver_id = ? AND order_type = 'Delivery'
    `, [isOnline ? 1 : 0, isOnline ? 1 : 0, isOnline ? 1 : 0, req.params.orderId, req.user.id]);
    await connection.commit();
    res.json({
      message: isOnline ? 'Delivery verified and completed.' : 'Delivery verified. COD payment is awaiting operator closure.',
      status: 'delivered',
      payment_status: isOnline ? 'paid' : 'pending',
      completed: isOnline,
    });
  } catch (error) {
    await connection.rollback();
    res.status(500).json({ error: error.message });
  } finally {
    connection.release();
  }
};

export const getDriverAnalytics = async (req, res) => {
  try {
    const driverId = req.user.id;
    const [[summaryRows], [daily], [weekly]] = await Promise.all([
      pool.query(`SELECT COUNT(*) AS completed_deliveries,
        COALESCE(SUM(fees + tips + post_delivery_tips), 0) AS total_earnings,
        COALESCE(SUM(fees), 0) AS total_delivery_fees,
        COALESCE(SUM(tips + post_delivery_tips), 0) AS total_tips
        FROM (
          SELECT o.order_id,
            MAX(COALESCE(o.delivery_fee, 0)) AS fees,
            MAX(COALESCE(o.tip_amount, 0)) AS tips,
            COALESCE(MAX(dr.tip_amount), 0) AS post_delivery_tips
          FROM orders o
          LEFT JOIN delivery_ratings dr ON dr.order_id = o.order_id
          WHERE o.driver_id = ? AND o.delivery_status = 'delivered'
          GROUP BY o.order_id
        ) AS completed_order_totals`, [driverId]),
      pool.query(`SELECT order_date AS date, COUNT(*) AS deliveries,
        COALESCE(SUM(fees + tips + post_delivery_tips), 0) AS earnings,
        COALESCE(SUM(fees), 0) AS fees,
        COALESCE(SUM(tips + post_delivery_tips), 0) AS tips
        FROM (
          SELECT o.order_id, DATE_FORMAT(MIN(o.created_at), '%Y-%m-%d') AS order_date,
            MAX(COALESCE(o.delivery_fee, 0)) AS fees,
            MAX(COALESCE(o.tip_amount, 0)) AS tips,
            COALESCE(MAX(dr.tip_amount), 0) AS post_delivery_tips
          FROM orders o
          LEFT JOIN delivery_ratings dr ON dr.order_id = o.order_id
          WHERE o.driver_id = ? AND o.delivery_status = 'delivered'
            AND o.created_at >= DATE_SUB(CURRENT_DATE(), INTERVAL 6 DAY)
          GROUP BY o.order_id
        ) AS daily_order_totals
        GROUP BY order_date ORDER BY order_date`, [driverId]),
      pool.query(`SELECT week_start, week_key, COUNT(*) AS deliveries,
        COALESCE(SUM(fees + tips + post_delivery_tips), 0) AS earnings,
        COALESCE(SUM(fees), 0) AS fees,
        COALESCE(SUM(tips + post_delivery_tips), 0) AS tips
        FROM (
          SELECT o.order_id, YEARWEEK(MIN(o.created_at), 3) AS week_key,
            DATE_FORMAT(DATE_SUB(DATE(MIN(o.created_at)), INTERVAL WEEKDAY(MIN(o.created_at)) DAY), '%Y-%m-%d') AS week_start,
            MAX(COALESCE(o.delivery_fee, 0)) AS fees,
            MAX(COALESCE(o.tip_amount, 0)) AS tips,
            COALESCE(MAX(dr.tip_amount), 0) AS post_delivery_tips
          FROM orders o
          LEFT JOIN delivery_ratings dr ON dr.order_id = o.order_id
          WHERE o.driver_id = ? AND o.delivery_status = 'delivered'
            AND o.created_at >= DATE_SUB(DATE_SUB(CURRENT_DATE(), INTERVAL WEEKDAY(CURRENT_DATE()) DAY), INTERVAL 7 WEEK)
          GROUP BY o.order_id
        ) AS weekly_order_totals
        GROUP BY week_key, week_start ORDER BY week_key`, [driverId]),
    ]);
    const summary = summaryRows[0];
    const completedDeliveries = Number(summary.completed_deliveries) || 0;
    const totalTips = Number(summary.total_tips) || 0;
    res.json({
      total_completed_deliveries: completedDeliveries,
      total_earnings: Number(summary.total_earnings) || 0,
      total_delivery_fees: Number(summary.total_delivery_fees) || 0,
      total_tips: totalTips,
      average_tip: completedDeliveries ? totalTips / completedDeliveries : 0,
      daily: daily.map((row) => ({ date: row.date, deliveries: Number(row.deliveries), earnings: Number(row.earnings), fees: Number(row.fees), tips: Number(row.tips) })),
      weekly: weekly.map((row) => ({ week_start: row.week_start, deliveries: Number(row.deliveries), earnings: Number(row.earnings), fees: Number(row.fees), tips: Number(row.tips) })),
    });
  } catch (error) { res.status(500).json({ error: error.message }); }
};

export const updateDriverDelivery = async (req, res) => {
  const { status, reason = '', details = '' } = req.body;
  const failureTags = ['Customer not available', 'Missing/destroyed one or more item', 'Wrong order'];
  if (!['accepted', 'failed'].includes(status)) return res.status(400).json({ error: 'Delivery completion requires customer OTP verification.' });
  if (status === 'failed' && !failureTags.includes(String(reason))) return res.status(400).json({ error: 'Select a valid delivery failure reason.' });
  if (typeof details !== 'string' || details.length > 2000) return res.status(400).json({ error: 'Failure details must be 2000 characters or fewer.' });
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.query('SELECT id, delivery_status FROM orders WHERE order_id = ? AND driver_id = ? FOR UPDATE', [req.params.orderId, req.user.id]);
    if (!rows.length) { await connection.rollback(); return res.status(404).json({ error: 'Assigned delivery not found.' }); }
    const current = rows[0].delivery_status;
    if (status === 'accepted' && current !== 'assigned') { await connection.rollback(); return res.status(409).json({ error: 'This delivery is no longer awaiting acceptance.' }); }
    if (status === 'failed' && !['picked_up', 'awaiting_otp'].includes(current)) { await connection.rollback(); return res.status(409).json({ error: 'Admin pickup confirmation is required before reporting a delivery failure.' }); }
    await connection.query('UPDATE orders SET delivery_status = ?, delivery_failure_reason = ?, delivery_failure_details = ?, delivery_failure_read_at = NULL, delivery_otp_hash = NULL, delivery_otp_expires_at = NULL, delivery_otp_attempts = 0, completed = 0 WHERE order_id = ? AND driver_id = ?', [status, status === 'failed' ? String(reason) : null, status === 'failed' ? details.trim() || null : null, req.params.orderId, req.user.id]);
    await connection.commit();
    res.json({ message: 'Delivery status updated.', status });
  } catch (error) { await connection.rollback(); res.status(500).json({ error: error.message }); }
  finally { connection.release(); }
};

// CREATE order(s) - Optimized for <200ms response time
export const createOrder = async (req, res) => {
  const items = Array.isArray(req.body) ? req.body : (req.body.items || [req.body]);
  const orderUserId = req.user?.id || null;
  const promotionCode = Array.isArray(req.body) ? '' : String(req.body.promo_code || req.body.promotion_code || '').trim().toUpperCase();
  const tipPercent = Array.isArray(req.body) ? 0 : Number(req.body.tip_percent || 0);

  if (!items || items.length === 0) {
    return res.status(400).json({ error: 'Order items array cannot be empty.' });
  }
  if (![0, 10, 20].includes(tipPercent)) return res.status(400).json({ error: 'Tip must be 0%, 10%, or 20%.' });
  const isDeliveryOrder = String(items[0]?.order_type || '').toLowerCase() === 'delivery';
  const isTakeoutOrder = String(items[0]?.order_type || '').toLowerCase() === 'takeout';
  const isDineInOrder = !isDeliveryOrder && !isTakeoutOrder;
  const deliveryPaymentMethod = !Array.isArray(req.body)
    ? String(req.body.payment_method || 'cod').trim().toLowerCase()
    : 'cod';
  if (isDeliveryOrder && !['online', 'cod'].includes(deliveryPaymentMethod)) {
    return res.status(400).json({ error: 'Delivery payment method must be online or cod.' });
  }
  const deliveryPaymentStatus = deliveryPaymentMethod === 'online' ? 'paid' : 'pending';
  const deliveryPaymentChannel = deliveryPaymentMethod === 'online' ? 'online' : null;
  const takeoutPaymentMethod = !Array.isArray(req.body)
    ? String(req.body.payment_method || 'cod').trim().toLowerCase()
    : 'cod';
  if (isTakeoutOrder && !['online', 'cod'].includes(takeoutPaymentMethod)) {
    return res.status(400).json({ error: 'Takeout payment method must be online or cod.' });
  }
  const takeoutPaymentStatus = takeoutPaymentMethod === 'online' ? 'paid' : 'pending';
  const takeoutPaymentChannel = takeoutPaymentMethod === 'online' ? 'online' : null;
  const foodSubtotal = items.reduce((sum, item) => sum + Number(item.price) * Number(item.quantity || 1), 0);
  if (!Number.isFinite(foodSubtotal) || foodSubtotal < 0) return res.status(400).json({ error: 'Order total is invalid.' });
  const deliveryFee = isDeliveryOrder ? calculateDeliveryFee(items[0]?.coordinates) : 0;
  if (isDeliveryOrder && deliveryFee == null) return res.status(400).json({ error: 'A valid delivery destination is required.' });
  const tipAmount = isDeliveryOrder ? Number((foodSubtotal * tipPercent / 100).toFixed(2)) : 0;
  if (!Array.isArray(req.body) && req.body.tip_amount != null &&
      (!Number.isFinite(Number(req.body.tip_amount)) || Math.abs(Number(req.body.tip_amount) - tipAmount) > 0.01)) {
    return res.status(400).json({ error: 'Tip amount does not match the selected tip percentage.' });
  }

  // 1. Acquire dedicated connection from pool
  const connection = await pool.getConnection();
  let appliedDiscount = 0;

  try {
    // 2. Begin transaction
    await connection.beginTransaction();

    const menuIds = [...new Set(items.map(item => item.menu_item_id || item.menuItemId).filter(Boolean))];
    const menuTitles = [...new Set(items.filter(item => !item.menu_item_id && !item.menuItemId).map(item => item.title).filter(Boolean))];
    if (menuIds.length) {
      const [menuRows] = await connection.query('SELECT id FROM menu_items WHERE id IN (?)', [menuIds]);
      const existingMenuIds = new Set(menuRows.map(row => String(row.id)));
      if (menuIds.some(id => !existingMenuIds.has(String(id)))) {
        await connection.rollback();
        return res.status(400).json({ error: 'One or more menu items do not exist.' });
      }
    }
    if (menuIds.length || menuTitles.length) {
      const clauses = [];
      const params = [];
      if (menuIds.length) { clauses.push('id IN (?)'); params.push(menuIds); }
      if (menuTitles.length) { clauses.push('title IN (?)'); params.push(menuTitles); }
      const [unavailable] = await connection.query(`SELECT id FROM menu_items WHERE is_available = 0 AND (${clauses.join(' OR ')})`, params);
      if (unavailable.length) {
        await connection.rollback();
        return res.status(409).json({ error: 'One or more items are currently sold out. Please update your order.' });
      }
    }

    const selectedTableIds = [...new Set(items.flatMap((item) => item.table_ids || (item.table_id ? [item.table_id] : [])).filter(Boolean).map(Number))].sort((a, b) => a - b);
    if (selectedTableIds.some((id) => !Number.isInteger(id) || id < 1)) {
      await connection.rollback();
      return res.status(400).json({ error: 'table_id must be a valid table ID.' });
    }
    const itemTableSets = items.map((item) => JSON.stringify([...(item.table_ids || (item.table_id ? [item.table_id] : []))].map(Number).sort((a, b) => a - b)));
    if (new Set(itemTableSets).size > 1) {
      await connection.rollback();
      return res.status(400).json({ error: 'All items in an order must use the same selected tables.' });
    }
    let selectedTables = [];
    if (selectedTableIds.length) {
      const [tables] = await connection.query(
        'SELECT id, service_status, assigned_waiter_id FROM `tables` WHERE id IN (?) FOR UPDATE',
        [selectedTableIds]
      );
      if (tables.length !== selectedTableIds.length) {
        await connection.rollback();
        return res.status(400).json({ error: 'Selected table does not exist.' });
      }
      selectedTables = tables;
    }

    // Customer/guest self-service orders are not staff-attributed: taken_by_user_id and
    // table_owner_waiter_id intentionally stay NULL here (see the INSERT below) so the UI shows
    // the "Customer / Legacy" fallback. Staff attribution is only written by the waiter order path.

    let diningSessionId = null;
    if (isDineInOrder && selectedTableIds.length) {
      const primaryTableId = selectedTableIds[0];
      const primaryTable = selectedTables.find((t) => t.id === primaryTableId);
      if (primaryTable && ['billing', 'cleaning'].includes(primaryTable.service_status)) {
        await connection.rollback();
        return res.status(409).json({ error: `Table is currently ${primaryTable.service_status} and cannot accept new orders.` });
      }
      const [activeSessions] = await connection.query(
        "SELECT id, status FROM dining_sessions WHERE table_id = ? AND status IN ('open', 'billing') ORDER BY id DESC FOR UPDATE",
        [primaryTableId]
      );
      if (activeSessions.some((s) => s.status === 'billing')) {
        await connection.rollback();
        return res.status(409).json({ error: 'Billing is in progress for this table; new orders cannot be added.' });
      }
      if (activeSessions.length > 1) {
        await connection.rollback();
        return res.status(409).json({ error: 'Duplicate active dining session detected for this table.' });
      }
      if (activeSessions.length) {
        diningSessionId = activeSessions[0].id;
      } else {
        const reservationId = !Array.isArray(req.body) && req.body.reservation_id
          ? String(req.body.reservation_id).trim()
          : null;
        const [sessionResult] = await connection.query(
          "INSERT INTO dining_sessions (table_id, reservation_id, status) VALUES (?, ?, 'open')",
          [primaryTableId, reservationId]
        );
        diningSessionId = sessionResult.insertId;
      }
      for (const tbl of selectedTables) {
        if (tbl.service_status === 'available') {
          await connection.query(
            "UPDATE `tables` SET service_status = 'occupied' WHERE id = ?",
            [tbl.id]
          );
          await recordTableStatusChange(connection, {
            tableId: tbl.id,
            diningSessionId,
            previousStatus: 'available',
            newStatus: 'occupied',
            changedByUserId: orderUserId,
            reason: 'customer_dine_in_session_started',
          });
        }
      }
    }

    // 3. Construct matrix for MySQL multi-row insert [ [col1, col2, ...], [col1, col2, ...] ]
    const values = items.map((item, index) => [
      item.id,
      item.order_id,
      orderUserId,
      item.menu_item_id || item.menuItemId || null,
      item.title,
      item.category || 'None',
      item.price,
      item.quantity || 1,
      item.notes || '',
      (isTakeoutOrder || isDineInOrder) ? 0 : (item.completed ? 1 : 0),
      item.order_type || 'Dine In',
      item.address || null,
      item.coordinates || null,
      item.table_id || null,
      JSON.stringify(item.table_ids || (item.table_id ? [Number(item.table_id)] : [])),
      diningSessionId,
      index === 0 ? deliveryFee : 0,
      index === 0 ? tipAmount : 0,
      isTakeoutOrder ? takeoutPaymentMethod : (isDeliveryOrder ? deliveryPaymentMethod : null),
      isTakeoutOrder ? takeoutPaymentStatus : (isDeliveryOrder ? deliveryPaymentStatus : 'pending'),
      isTakeoutOrder ? takeoutPaymentChannel : deliveryPaymentChannel,
      0,
      'pending',
      null, // taken_by_user_id: customer/guest orders are not staff-attributed
      null, // table_owner_waiter_id: staff snapshot is only set by the waiter order path
    ]);

    // 4. Execute single bulk-insert query (1 network round-trip ~10-30ms)
    const sql = `
      INSERT INTO orders 
      (id, order_id, user_id, menu_item_id, title, category, price, quantity, notes, completed, order_type, address, coordinates, table_id, table_ids, dining_session_id, delivery_fee, tip_amount, payment_method, payment_status, payment_channel, kot_generated, item_status, taken_by_user_id, table_owner_waiter_id)
      VALUES ?
    `;

    await connection.query(sql, [values]);

    if (isDineInOrder && selectedTableIds.length) {
      await recordOrderActivity(connection, {
        orderId: items[0].order_id,
        diningSessionId,
        tableId: selectedTableIds[0],
        actorUserId: orderUserId,
        actorRole: req.user?.role || 'customer',
        eventType: 'customer_dine_in_order_created',
        metadata: { item_count: items.length },
      });
    }

    if (isDeliveryOrder) {
      // Lock eligible drivers in a stable order so concurrent checkouts rank the same workload snapshot.
      const [drivers] = await connection.query(
        "SELECT id FROM users WHERE role = 'driver' AND is_available = 1 ORDER BY id FOR UPDATE"
      );
      if (!drivers.length) {
        await connection.rollback();
        return res.status(409).json({ error: 'No delivery drivers are currently available. Please try again shortly.' });
      }

      const driverIds = drivers.map((driver) => driver.id);
      const [activeRows] = await connection.query(
        `SELECT driver_id, order_id
         FROM orders
         WHERE order_type = 'Delivery'
           AND driver_id IN (?)
           AND (
             delivery_status IN ('assigned', 'accepted', 'picked_up', 'awaiting_otp')
             OR (delivery_status IS NULL AND completed = 0)
           )
         FOR UPDATE`,
        [driverIds]
      );
      const workloadByDriver = new Map(driverIds.map((id) => [id, new Set()]));
      activeRows.forEach((row) => workloadByDriver.get(row.driver_id).add(row.order_id));

      const [assignmentRows] = await connection.query(
        `SELECT driver_id, MAX(created_at) AS last_assignment_at
         FROM orders
         WHERE order_type = 'Delivery' AND driver_id IN (?)
         GROUP BY driver_id`,
        [driverIds]
      );
      const lastAssignmentByDriver = new Map(
        assignmentRows.map((row) => [row.driver_id, row.last_assignment_at])
      );
      const assignedDriverId = drivers
        .slice()
        .sort((a, b) => {
          const workloadDifference = workloadByDriver.get(a.id).size - workloadByDriver.get(b.id).size;
          if (workloadDifference) return workloadDifference;
          const lastAssignedA = lastAssignmentByDriver.has(a.id)
            ? new Date(lastAssignmentByDriver.get(a.id)).getTime()
            : 0;
          const lastAssignedB = lastAssignmentByDriver.has(b.id)
            ? new Date(lastAssignmentByDriver.get(b.id)).getTime()
            : 0;
          return lastAssignedA - lastAssignedB || String(a.id).localeCompare(String(b.id));
        })[0].id;

      await connection.query(
        "UPDATE orders SET driver_id = ?, delivery_status = 'assigned' WHERE order_id = ?",
        [assignedDriverId, items[0].order_id]
      );
    }

    if (promotionCode) {
      const subtotal = items.reduce((sum, item) => sum + Number(item.price) * Number(item.quantity || 1), 0);
      const [promotions] = await connection.query(
        `SELECT id, discount_type, discount_value, min_order_amount, max_discount_amount, usage_limit, times_used
         FROM promotions
         WHERE code = ? AND is_active = 1 AND is_deleted = 0
           AND (start_date IS NULL OR start_date <= CURRENT_DATE())
           AND (expiry_date IS NULL OR expiry_date >= CURRENT_DATE())
         FOR UPDATE`,
        [promotionCode]
      );
      const promotion = promotions[0];
      if (!promotion || subtotal < Number(promotion.min_order_amount) ||
          (promotion.usage_limit != null && Number(promotion.times_used) >= Number(promotion.usage_limit))) {
        await connection.rollback();
        return res.status(400).json({ error: 'Promotion is invalid, expired, unavailable, or the minimum order was not met.' });
      }
      const userId = orderUserId;
      if (userId) {
        const [uses] = await connection.query(
          'SELECT 1 FROM order_promotions WHERE promotion_id = ? AND user_id = ? LIMIT 1',
          [promotion.id, userId]
        );
        if (uses.length) {
          await connection.rollback();
          return res.status(400).json({ error: 'You have already used this promotion.' });
        }
      }
      const rawDiscount = promotion.discount_type === 'percentage'
        ? subtotal * Number(promotion.discount_value) / 100
        : Number(promotion.discount_value);
      const discount = Math.min(subtotal, rawDiscount,
        promotion.max_discount_amount == null ? subtotal : Number(promotion.max_discount_amount));
      appliedDiscount = Number(discount.toFixed(2));
      await connection.query(
        'INSERT INTO order_promotions (order_id, promotion_id, user_id, promotion_code, discount_amount) VALUES (?, ?, ?, ?, ?)',
        [items[0].order_id, promotion.id, userId, promotionCode, discount.toFixed(2)]
      );
      await connection.query('UPDATE promotions SET times_used = times_used + 1 WHERE id = ?', [promotion.id]);
    }

    // 5. Commit atomic transaction
    await connection.commit();

    // 6. Return response immediately to client (<50ms total execution time)
    res.status(201).json({
      success: true,
      message: 'Orders created successfully',
      order_id: items[0].order_id,
      ...(diningSessionId ? { dining_session_id: diningSessionId } : {}),
      delivery_fee: deliveryFee,
      tip_amount: tipAmount,
      total: Number((foodSubtotal - appliedDiscount + deliveryFee + tipAmount).toFixed(2)),
      ...(isTakeoutOrder ? {
        payment_method: takeoutPaymentMethod,
        payment_status: takeoutPaymentStatus,
      } : {}),
      ...(isDeliveryOrder ? {
        payment_method: deliveryPaymentMethod,
        payment_status: deliveryPaymentStatus,
      } : {}),
    });

    // 7. Non-blocking post-processing (emails, webhooks, or push notifications)
    setImmediate(() => {
      // Post-creation tasks execute asynchronously after response is sent
    });
  } catch (error) {
    // Rollback all inserts on failure
    await connection.rollback();
    res.status(500).json({ error: error.message });
  } finally {
    // Release connection back to pool
    connection.release();
  }
};

// UPDATE order by ID
export const updateOrder = async (req, res) => {
  const { id } = req.params;
  const {
    order_id,
    user_id,
    title,
    category,
    price,
    quantity,
    notes,
    completed,
    order_type,
    address,
    coordinates,
    table_id,
  } = req.body;

  try {
    const [existing] = await pool.query('SELECT order_type, kitchen_status FROM orders WHERE id = ?', [id]);
    if (existing[0]?.order_type === 'Delivery') {
      return res.status(400).json({ error: 'Delivery orders must be assigned and completed through the driver workflow.' });
    }
    const computedCompleted = existing[0]?.order_type !== 'Delivery'
      ? (existing[0]?.kitchen_status === 'ready' ? 1 : 0)
      : (completed ? 1 : 0);
    await pool.query(
      `UPDATE orders 
       SET order_id=?, user_id=?, title=?, category=?, price=?, quantity=?, notes=?, completed=?, order_type=?, address=?, coordinates=?, table_id=?
       WHERE id=?`,
      [
        order_id,
        user_id || null,
        title,
        category || 'None',
        price,
        quantity,
        notes || '',
        computedCompleted,
        order_type || 'Dine In',
        address || null,
        coordinates || null,
        table_id || null,
        id,
      ]
    );
    res.json({ message: 'Order updated successfully' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

// DELETE order by ID
export const deleteOrder = async (req, res) => {
  const { id } = req.params;
  try {
    await pool.query('DELETE FROM orders WHERE id=?', [id]);
    res.json({ message: 'Order deleted successfully' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

// GET /api/orders/user — returns the authenticated user's order history grouped by order_id
export const getUserOrders = async (req, res) => {
  // req.user.id is guaranteed by verifyToken middleware
  const userId = req.user.id;
  try {
    // Fetch all rows for this user, newest group first (idx_orders_created)
    const [rows] = await pool.query(
      `SELECT o.id, o.order_id, o.title, o.category, o.price, o.quantity, o.notes, o.completed, o.created_at, o.order_type, o.address, o.coordinates, o.table_id, o.table_ids, o.dining_session_id, o.placed_by_waiter_id, o.kitchen_status,
              o.taken_by_user_id, tb.name AS taken_by_name, tb.role AS taken_by_role,
              o.table_owner_waiter_id, ow.name AS table_owner_waiter_name,
              o.item_status, o.item_done_at, o.served_at,
              o.delivery_status, o.driver_id, o.delivery_failure_reason, o.is_cooked,
              o.payment_method, o.payment_status, o.payment_channel, o.kot_generated, o.kot_generated_at,
              o.operator_ready_at, o.bill_generated_at, o.driver_pickup_confirmed_at,
              o.delivery_completed_at, o.operator_closed_at, o.delivery_otp_sent_at,
              o.delivery_otp_verified_at, o.cod_collected_amount,
              t.table_number, t.zone AS table_zone
       FROM orders o
       LEFT JOIN \`tables\` t ON o.table_id = t.id
       LEFT JOIN users tb ON tb.id = o.taken_by_user_id
       LEFT JOIN users ow ON ow.id = o.table_owner_waiter_id
       WHERE o.user_id = ?
       ORDER BY o.created_at DESC`,
      [userId]
    );

    // Group individual rows into order groups by order_id
    const groupMap = new Map();
    for (const row of rows) {
      if (!groupMap.has(row.order_id)) {
        groupMap.set(row.order_id, {
          order_id: row.order_id,
          order_type: row.order_type,
          address: row.address,
          table_id: row.table_id,
          table_ids: row.table_ids || (row.table_id ? [row.table_id] : []),
          dining_session_id: row.dining_session_id || null,
          placed_by_waiter_id: row.placed_by_waiter_id || null,
          taken_by_user_id: row.taken_by_user_id || null,
          taken_by_name: row.taken_by_name || null,
          taken_by_role: row.taken_by_role || null,
          table_owner_waiter_id: row.table_owner_waiter_id || null,
          table_owner_waiter_name: row.table_owner_waiter_name || null,
          is_on_behalf: Boolean(row.taken_by_role === 'waiter' && row.table_owner_waiter_id
            && row.taken_by_user_id && row.taken_by_user_id !== row.table_owner_waiter_id),
          table_number: row.table_number,
          table_zone: row.table_zone,
          created_at: row.created_at,
          completed: Boolean(row.completed),
          is_cooked: Boolean(row.is_cooked),
          kitchen_status: row.kitchen_status,
          payment_method: row.payment_method,
          payment_status: row.payment_status,
          payment_channel: row.payment_channel,
          kot_generated: Boolean(row.kot_generated),
          kot_generated_at: row.kot_generated_at,
          bill_generated_at: row.bill_generated_at,
          operator_closed_at: row.operator_closed_at,
          operator_ready_at: row.operator_ready_at,
          driver_pickup_confirmed_at: row.driver_pickup_confirmed_at,
          delivery_completed_at: row.delivery_completed_at,
          delivery_otp_sent_at: row.delivery_otp_sent_at,
          delivery_otp_verified_at: row.delivery_otp_verified_at,
          cod_collected_amount: row.cod_collected_amount == null ? null : Number(row.cod_collected_amount),
          items: [],
        });
      }
      const group = groupMap.get(row.order_id);
      group.delivery_status = row.delivery_status;
      group.driver_id = row.driver_id;
      group.driver_name = row.driver_name;
      group.delivery_failure_reason = row.delivery_failure_reason;
      // If ANY item is not completed, the whole group is pending
      if (!row.completed) group.completed = false;
      group.items.push({
        id: row.id,
        title: row.title,
        category: row.category,
        price: Number(row.price),
        quantity: row.quantity,
        notes: row.notes,
        completed: Boolean(row.completed),
        is_cooked: Boolean(row.is_cooked),
        item_status: row.item_status,
        item_done_at: row.item_done_at,
        served_at: row.served_at,
      });
    }

    const orders = Array.from(groupMap.values()).map((group) => {
      const ageMinutes = (Date.now() - new Date(group.created_at).getTime()) / 60000;
      if (group.order_type === 'Delivery') {
        group.stage = group.delivery_status === 'awaiting_otp' ? 'awaiting_delivery_otp'
          : group.delivery_status === 'picked_up' ? 'out_for_delivery'
            : group.delivery_status === 'delivered'
              ? (group.completed ? 'completed' : 'delivered')
              : group.delivery_status === 'failed' ? 'delivery_failed'
                : group.kitchen_status === 'ready' ? 'ready'
                  : group.kitchen_status === 'preparing' ? 'preparing' : 'placed';
      } else if (group.order_type === 'Takeout') {
        group.stage = takeoutStage(group);
      } else if (group.order_type === 'Dine In') {
        group.stage = dineInStage(group);
        if (group.stage === 'completed') group.completed = true;
      } else if (group.kitchen_status === 'ready') {
        group.stage = 'ready';
      } else if (group.completed) {
        group.stage = 'completed';
      } else if (group.kitchen_status === 'preparing') {
        group.stage = 'preparing';
      } else if (ageMinutes >= 20) {
        group.stage = 'ready';
      } else if (ageMinutes >= 5) {
        group.stage = 'preparing';
      } else {
        group.stage = 'placed';
      }
      return group;
    });

    res.json(orders);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

// GET /api/orders/status/:orderId — returns live status of an order group for the tracker
export const getOrderStatus = async (req, res) => {
  const { orderId } = req.params;
  const userId = req.user.id;
  try {
    const [rows] = await pool.query(
      `SELECT o.id, o.order_id, o.title, o.completed, o.is_cooked, o.created_at, o.order_type, o.coordinates, o.address, o.table_id, o.table_ids, o.dining_session_id, o.placed_by_waiter_id, o.kitchen_status,
              o.taken_by_user_id, tb.name AS taken_by_name, tb.role AS taken_by_role,
              o.table_owner_waiter_id, ow.name AS table_owner_waiter_name,
              o.item_status, o.item_done_at, o.served_at,
              o.delivery_status, o.driver_id, o.delivery_failure_reason,
              o.payment_method, o.payment_status, o.payment_channel, o.kot_generated, o.kot_generated_at,
              o.operator_ready_at, o.bill_generated_at, o.driver_pickup_confirmed_at,
              o.delivery_completed_at, o.operator_closed_at, o.delivery_otp_sent_at,
              o.delivery_otp_verified_at, o.cod_collected_amount, o.tip_amount,
              t.table_number, t.zone AS table_zone
       FROM orders o LEFT JOIN \`tables\` t ON o.table_id = t.id
       LEFT JOIN users tb ON tb.id = o.taken_by_user_id
       LEFT JOIN users ow ON ow.id = o.table_owner_waiter_id
       WHERE o.order_id = ? AND o.user_id = ?`,
      [orderId, userId]
    );

    if (rows.length === 0) {
      return res.status(404).json({ error: 'Order not found.' });
    }

    const [feedbackRows] = await pool.query(
      'SELECT 1 FROM delivery_ratings WHERE order_id = ? LIMIT 1',
      [orderId]
    );
    const hasCheckoutTip = rows.some((r) => Number(r.tip_amount) > 0);
    const hasDeliveryFeedback = feedbackRows.length > 0;

    let allCompleted = rows.every((r) => Boolean(r.completed));
    const orderType = rows[0].order_type;
    const createdAt = rows[0].created_at;

    // Derive a deterministic status stage from creation time and completion flags
    const ageMinutes = (Date.now() - new Date(createdAt).getTime()) / 60000;

    let stage;
    const deliveryStatus = rows[0].delivery_status;
    if (orderType === 'Delivery' && ['awaiting_otp', 'picked_up', 'delivered', 'failed'].includes(deliveryStatus)) {
      stage = deliveryStatus === 'awaiting_otp' ? 'awaiting_delivery_otp'
        : deliveryStatus === 'picked_up' ? 'out_for_delivery'
        : deliveryStatus === 'delivered' ? (allCompleted ? 'completed' : 'delivered') : 'delivery_failed';
    } else if (orderType === 'Takeout') {
      stage = takeoutStage({
        completed: allCompleted,
        kitchen_status: rows.find((r) => r.kitchen_status === 'ready')?.kitchen_status
          || rows.find((r) => r.kitchen_status === 'preparing')?.kitchen_status
          || rows[0].kitchen_status,
      });
    } else if (orderType === 'Dine In') {
      stage = dineInStage({
        completed: allCompleted,
        operator_closed_at: rows[0].operator_closed_at,
        payment_status: rows[0].payment_status,
        kitchen_status: rows.find((r) => r.kitchen_status === 'ready')?.kitchen_status
          || rows.find((r) => r.kitchen_status === 'preparing')?.kitchen_status
          || rows[0].kitchen_status,
      });
    } else if (rows.some((r) => r.kitchen_status === 'ready')) {
      stage = 'ready';
    } else if (allCompleted && orderType !== 'Delivery') {
      stage = 'completed';
    } else if (rows.some((r) => r.kitchen_status === 'preparing')) {
      stage = 'preparing';
    } else if (orderType === 'Delivery') {
      stage = 'placed';
    } else if (ageMinutes >= 20) {
      stage = orderType === 'Delivery' ? 'out_for_delivery' : 'ready';
    } else if (ageMinutes >= 5) {
      stage = 'preparing';
    } else {
      stage = 'placed';
    }
 
    res.json({
      order_id: orderId,
      order_type: orderType,
      completed: allCompleted,
      delivery_status: deliveryStatus,
      delivery_failure_reason: rows[0].delivery_failure_reason,
      payment_method: rows[0].payment_method,
      payment_status: rows[0].payment_status,
      payment_channel: rows[0].payment_channel,
      kot_generated: Boolean(rows[0].kot_generated),
      kot_generated_at: rows[0].kot_generated_at,
      bill_generated_at: rows[0].bill_generated_at,
      operator_closed_at: rows[0].operator_closed_at,
      operator_ready_at: rows[0].operator_ready_at,
      driver_pickup_confirmed_at: rows[0].driver_pickup_confirmed_at,
      delivery_completed_at: rows[0].delivery_completed_at,
      delivery_otp_sent_at: rows[0].delivery_otp_sent_at,
      delivery_otp_verified_at: rows[0].delivery_otp_verified_at,
      cod_collected_amount: rows[0].cod_collected_amount == null ? null : Number(rows[0].cod_collected_amount),
      coordinates: rows[0].coordinates,
      address: rows[0].address,
      table_id: rows[0].table_id,
      table_ids: rows[0].table_ids || (rows[0].table_id ? [rows[0].table_id] : []),
      dining_session_id: rows[0].dining_session_id || null,
      placed_by_waiter_id: rows[0].placed_by_waiter_id || null,
      taken_by_user_id: rows[0].taken_by_user_id || null,
      taken_by_name: rows[0].taken_by_name || null,
      taken_by_role: rows[0].taken_by_role || null,
      table_owner_waiter_id: rows[0].table_owner_waiter_id || null,
      table_owner_waiter_name: rows[0].table_owner_waiter_name || null,
      is_on_behalf: Boolean(rows[0].taken_by_role === 'waiter' && rows[0].table_owner_waiter_id
        && rows[0].taken_by_user_id && rows[0].taken_by_user_id !== rows[0].table_owner_waiter_id),
      table_number: rows[0].table_number,
      table_zone: rows[0].table_zone,
      has_checkout_tip: hasCheckoutTip,
      has_delivery_feedback: hasDeliveryFeedback,
      stage,
      created_at: createdAt,
      items: rows.map((r) => ({ id: r.id, title: r.title, completed: Boolean(r.completed), is_cooked: Boolean(r.is_cooked), item_status: r.item_status, item_done_at: r.item_done_at, served_at: r.served_at })),
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

// POST /api/orders/:orderId/delivery-feedback — submit post-delivery rating & optional tip
export const submitDeliveryFeedback = async (req, res) => {
  const { orderId } = req.params;
  const userId = req.user.id;
  const rawRating = req.body?.rating;
  const rating = Number(rawRating);
  const rawComment = req.body?.comment;
  const comment = rawComment === undefined || rawComment === null ? null : String(rawComment).trim() || null;
  const rawTipPercent = req.body?.tip_percent;

  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    return res.status(400).json({ error: 'Rating must be an integer between 1 and 5.' });
  }

  let requestedTipPercent = null;
  if (rawTipPercent !== undefined && rawTipPercent !== null && rawTipPercent !== '') {
    const parsedTipPercent = Number(rawTipPercent);
    if (!Number.isInteger(parsedTipPercent) || ![0, 10, 15, 20].includes(parsedTipPercent)) {
      return res.status(400).json({ error: 'Tip percent must be one of 0, 10, 15, or 20.' });
    }
    requestedTipPercent = parsedTipPercent;
  }

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    const [orderRows] = await connection.query(
      `SELECT order_id, user_id, driver_id, order_type, delivery_status, price, quantity, tip_amount, is_cancelled
       FROM orders
       WHERE order_id = ?
       FOR UPDATE`,
      [orderId]
    );

    if (orderRows.length === 0) {
      await connection.rollback();
      return res.status(404).json({ error: 'Order not found.' });
    }

    const firstRow = orderRows[0];
    if (firstRow.user_id !== userId) {
      await connection.rollback();
      return res.status(403).json({ error: 'You are not allowed to rate this order.' });
    }

    if (firstRow.order_type !== 'Delivery') {
      await connection.rollback();
      return res.status(400).json({ error: 'Delivery feedback is only available for delivery orders.' });
    }

    if (firstRow.delivery_status !== 'delivered') {
      await connection.rollback();
      return res.status(400).json({ error: 'Delivery feedback can only be submitted after delivery.' });
    }

    const [existingFeedback] = await connection.query(
      'SELECT id FROM delivery_ratings WHERE order_id = ? LIMIT 1',
      [orderId]
    );
    if (existingFeedback.length > 0) {
      await connection.rollback();
      return res.status(409).json({ error: 'Feedback has already been submitted for this delivery.' });
    }

    const hasCheckoutTip = orderRows.some((r) => Number(r.tip_amount) > 0);
    let finalTipPercent = null;
    let finalTipAmount = 0;

    if (!hasCheckoutTip && requestedTipPercent !== null) {
      const foodSubtotal = orderRows.reduce((sum, r) => {
        if (r.is_cancelled) return sum;
        return sum + (Number(r.price) || 0) * (Number(r.quantity) || 0);
      }, 0);
      finalTipPercent = requestedTipPercent;
      finalTipAmount = Number(((foodSubtotal * requestedTipPercent) / 100).toFixed(2));
    }

    await connection.query(
      `INSERT INTO delivery_ratings (order_id, user_id, driver_id, rating, comment, tip_percent, tip_amount)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [orderId, userId, firstRow.driver_id || null, rating, comment, finalTipPercent, finalTipAmount]
    );

    await connection.commit();
    res.status(201).json({
      success: true,
      rating,
      tip_amount: finalTipAmount,
      tip_percent: finalTipPercent,
    });
  } catch (error) {
    await connection.rollback();
    if (error?.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ error: 'Feedback has already been submitted for this delivery.' });
    }
    res.status(500).json({ error: error.message });
  } finally {
    connection.release();
  }
};
