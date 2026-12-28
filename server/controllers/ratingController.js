import pool from '../config/db.js';

const hasCompletedItemOrder = async (userId, itemId) => {
  const [orders] = await pool.query(
    `SELECT 1
     FROM orders
     WHERE user_id = ?
       AND menu_item_id = ?
       AND completed = 1
       AND (delivery_status IS NULL OR delivery_status = 'delivered')
     LIMIT 1`,
    [userId, itemId]
  );
  return orders.length > 0;
};

/**
 * GET /api/ratings/item/:itemId
 * Fetch a page of unmoderated reviews for a specific menu item, along with summary metadata.
 */
export const getItemReviews = async (req, res) => {
  const { itemId } = req.params;
  const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
  const limit = Math.min(50, Math.max(1, Number.parseInt(req.query.limit, 10) || 5));
  const offset = (page - 1) * limit;

  try {
    const [rows] = await pool.query(
      `SELECT 
         r.id,
         r.menu_item_id,
         r.user_id,
         r.rating,
         r.review_text,
         r.tags,
         r.created_at,
         r.verified_buyer,
         COALESCE(u.name, 'Verified Customer') AS author_name
       FROM ratings r
       LEFT JOIN users u ON r.user_id = u.id
       WHERE r.menu_item_id = ? AND r.is_moderated = 0
       ORDER BY r.created_at DESC
       LIMIT ? OFFSET ?`,
      [itemId, limit, offset]
    );

    // Compute item summary
    const [summaryRows] = await pool.query(
      `SELECT 
         ROUND(COALESCE(AVG(rating), 0), 1) AS avg_rating,
         COUNT(id) AS review_count
       FROM ratings
       WHERE menu_item_id = ? AND is_moderated = 0`,
      [itemId]
    );

    res.json({
      reviews: rows.map((row) => ({ ...row, verified_buyer: Boolean(row.verified_buyer) })),
      avg_rating: Number(summaryRows[0]?.avg_rating || 0),
      review_count: Number(summaryRows[0]?.review_count || 0),
      pagination: {
        page,
        limit,
        total: Number(summaryRows[0]?.review_count || 0),
        totalPages: Math.ceil(Number(summaryRows[0]?.review_count || 0) / limit),
        hasMore: offset + rows.length < Number(summaryRows[0]?.review_count || 0),
      },
    });
  } catch (error) {
    console.error('getItemReviews error:', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * GET /api/ratings/item/:itemId/eligibility
 * Check whether the authenticated user has a completed order containing this item.
 */
export const getReviewEligibility = async (req, res) => {
  const { itemId } = req.params;

  try {
    const [itemRows] = await pool.query('SELECT id FROM menu_items WHERE id = ?', [itemId]);
    if (itemRows.length === 0) {
      return res.status(404).json({ error: 'Menu item not found.' });
    }

    const eligible = await hasCompletedItemOrder(req.user.id, itemId);
    res.json({ eligible });
  } catch (error) {
    console.error('getReviewEligibility error:', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * POST /api/ratings/item/:itemId
 * Add a rating and review for a menu item after verifying the authenticated user's completed order.
 */
export const createItemReview = async (req, res) => {
  const { itemId } = req.params;
  const { rating, review_text, tags } = req.body;

  const numRating = parseInt(rating, 10);
  if (isNaN(numRating) || numRating < 1 || numRating > 5) {
    return res.status(400).json({ error: 'Rating must be an integer between 1 and 5 stars.' });
  }

  const cleanReview = review_text ? String(review_text).trim() : null;
  const cleanTags = tags ? (Array.isArray(tags) ? tags.join(',') : String(tags).trim()) : null;
  const userId = req.user.id;

  try {
    // Verify item exists
    const [itemRows] = await pool.query('SELECT id FROM menu_items WHERE id = ?', [itemId]);
    if (itemRows.length === 0) {
      return res.status(404).json({ error: 'Menu item not found.' });
    }

    if (!(await hasCompletedItemOrder(userId, itemId))) {
      return res.status(403).json({ error: 'You must complete an order containing this item before leaving a review.' });
    }

    const reviewId = `rev-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;

    await pool.query(
      `INSERT INTO ratings (id, menu_item_id, user_id, rating, review_text, tags, verified_buyer, is_moderated)
       VALUES (?, ?, ?, ?, ?, ?, 1, 0)`,
      [reviewId, itemId, userId, numRating, cleanReview, cleanTags]
    );

    // Return the newly inserted review
    res.status(201).json({
      success: true,
      message: 'Review submitted successfully!',
      review: {
        id: reviewId,
        menu_item_id: itemId,
        user_id: userId,
        rating: numRating,
        review_text: cleanReview,
        tags: cleanTags,
        verified_buyer: true,
        created_at: new Date(),
        is_moderated: 0,
        author_name: req.user.name,
      },
    });
  } catch (error) {
    console.error('createItemReview error:', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * GET /api/ratings/admin
 * Admin route: Get all ratings/reviews across items with menu item title, user details, and moderation status.
 * Supports pagination: ?page=1&limit=10 and filters: ?status=all|active|flagged & ?search=text
 */
export const getAdminReviews = async (req, res) => {
  const { status = 'all', search } = req.query;
  const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
  const limit = Math.min(50, Math.max(1, Number.parseInt(req.query.limit, 10) || 10));
  const offset = (page - 1) * limit;

  try {
    let where = ' WHERE 1=1';
    const filterParams = [];

    if (status === 'flagged') {
      where += ' AND r.is_moderated = 1';
    } else if (status === 'active') {
      where += ' AND r.is_moderated = 0';
    }

    if (search && search.trim()) {
      where += ' AND (r.review_text LIKE ? OR m.title LIKE ? OR u.name LIKE ? OR r.tags LIKE ?)';
      const term = `%${search.trim()}%`;
      filterParams.push(term, term, term, term);
    }

    const [countRows] = await pool.query(`
      SELECT COUNT(*) AS total
      FROM ratings r
      LEFT JOIN menu_items m ON r.menu_item_id = m.id
      LEFT JOIN users u ON r.user_id = u.id${where}
    `, filterParams);

    const sql = `
      SELECT 
        r.id,
        r.menu_item_id,
        r.user_id,
        r.rating,
        r.review_text,
        r.tags,
        r.created_at,
        r.is_moderated,
        r.verified_buyer,
        m.title AS menu_item_title,
        m.img AS menu_item_img,
        COALESCE(u.name, 'Guest Customer') AS author_name,
        u.email AS author_email
      FROM ratings r
      LEFT JOIN menu_items m ON r.menu_item_id = m.id
      LEFT JOIN users u ON r.user_id = u.id
      ${where}
      ORDER BY r.created_at DESC
      LIMIT ? OFFSET ?
    `;

    const [rows] = await pool.query(sql, [...filterParams, limit, offset]);
    const total = Number(countRows[0]?.total || 0);
    res.json({
      reviews: rows.map((row) => ({ ...row, verified_buyer: Boolean(row.verified_buyer) })),
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit), hasMore: offset + rows.length < total },
    });
  } catch (error) {
    console.error('getAdminReviews error:', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * PUT /api/ratings/admin/:id/moderate
 * Admin route: Soft-delete/flag inappropriate review (is_moderated = 1) or restore (is_moderated = 0).
 */
export const moderateReview = async (req, res) => {
  const { id } = req.params;
  const { is_moderated } = req.body;

  const modValue = is_moderated === true || is_moderated === 1 || is_moderated === '1' ? 1 : 0;

  try {
    const [result] = await pool.query(
      'UPDATE ratings SET is_moderated = ? WHERE id = ?',
      [modValue, id]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ error: 'Review not found.' });
    }

    res.json({
      success: true,
      message: modValue === 1 ? 'Review flagged/soft-deleted.' : 'Review approved/restored.',
      is_moderated: modValue,
    });
  } catch (error) {
    console.error('moderateReview error:', error);
    res.status(500).json({ error: error.message });
  }
};
