# FreshBite Backend Architecture and Client Contract

This guide is a backend-oriented companion to `PROJECT_CONTEXT.md`. It records the current Express/MySQL architecture and the constraints the React client depends on. Source code remains authoritative when an endpoint or payload changes.

## Backend stack

- Node.js using ES modules (`server/package.json` sets `"type": "module"`).
- Express 4.
- MySQL through `mysql2/promise`; a shared connection pool is exported from `server/config/db.js`.
- Controllers use parameterized SQL through `pool.query(...)` and return JSON responses.
- JWT authentication uses `jsonwebtoken`; passwords use `bcryptjs`.
- Multer handles menu and promotion image uploads; Nodemailer and Mailtrap API integration support contact/admin inbox functionality.
- Server defaults to port `5000`, configurable through `PORT`.

## Server request pipeline

`server/server.js` applies middleware and routers in this order:

1. `compression()`
2. `cors()`
3. `express.json({ limit: '10mb' })`
4. `express.urlencoded({ extended: true })`
5. Rate limit mounted at `/api/`: default 1,200 requests per IP per 15 minutes, configurable with `API_RATE_LIMIT_MAX`, with standard headers enabled and JSON `{ error }` responses on 429.
6. Static files: `/assets` → `client/public/assets`; `/uploads` → `client/public/uploads`.
7. Feature routers mounted beneath `/api`.
8. Global Express error handler returning JSON `{ error: ... }`.

The router mounts are `/api/auth`, `/api/users`, `/api/reservations`, `/api/tables`, `/api/ratings`, `/api/menu`, `/api/orders`, `/api/kds`, `/api/operator`, `/api/promotions`, `/api/rush`, and `/api/contact`. Keep those prefixes stable for the client. Vite proxies `/api` and `/uploads` to `http://localhost:5000` in development.

## Client contract rules

When adding/changing endpoints, preserve these integration conventions:

- Frontend uses relative URLs such as `/api/menu`; retain the `/api` prefix and avoid hard-coded backend hostnames in React code.
- Return JSON for success and errors. Errors should be `{ "error": "Human-readable message" }` with an appropriate HTTP status, so the client can inspect `response.ok` and parse the body.
- Keep existing successful payload shapes stable unless both client and server are updated together. Inspect the corresponding `fetch(...)` call before changing a response.
- For protected requests, client sends `Authorization: Bearer <token>`. `verifyToken` populates `req.user`; `verifyAdmin` requires `req.user.role === 'admin'`; `optionalAuth` continues without a user if the token is absent or invalid. Missing bearer tokens return `401 { error }`, while malformed/expired tokens return `403 { error: "Invalid or expired token." }`. The React client validates cached JWT expiry/payload and clears stale auth on either `401` or `403`, preventing expired tokens from remaining active across protected screens.
- Driver-only order endpoints use `verifyDriver`, requiring `req.user.role === 'driver'`.
- Operator-only endpoints can use `verifyOperator`, requiring `req.user.role === 'operator'`; this helper follows the same Bearer/JWT `401`/`403` behavior as `verifyDriver` and `verifyKitchen`.
- The client Navbar's mobile drawer links drivers to `/driver` (assigned deliveries/dashboard); this is client-side navigation and does not add or change an API route.
- Operator users have role-specific `/operator` (Takeout), `/operator/availability`, and `/operator/reservations` Navbar links and routes; the frontend polls `/api/operator/takeout-orders` and uses `readJsonResponse` plus `handleAuthFailure` for protected responses. The `/operator/reservations` console (`OperatorReservations.jsx`) reuses the shared `AdminReservations` component against `/api/reservations/operator*`.
- Kitchen ticket endpoints use `verifyKitchen`, requiring `req.user.role === 'kitchen'`; the menu availability toggle allows either admin or operator staff.
- Preserve client-used field names and multipart field names. Existing upload forms use the field name `image`.
- Keep image URLs and stored DB paths consistent with the static Express mounts and client rendering.
- `localStorage` auth/cart state is frontend-only; server identity for protected operations must come from verified JWT claims, not a user ID trusted from request payload.

## Important existing asset path mismatch

The stated desired contract is that menu and promotion uploads live under `client/public/uploads` and are reachable as `/uploads/<filename>` (or a path beneath that directory). **Current code does not use one uniform upload location:**

- `server/routes/menuRoutes.js` writes menu images to `client/public/assets/images`. `menuController.js` saves DB paths like `assets/images/<filename>`, and Express exposes those through `/assets/...`.
- `server/routes/promotionRoutes.js` writes promo images to `client/public/uploads/promos`. Express exposes them through `/uploads/promos/...`.
- `server/server.js` statically serves `client/public/uploads` at `/uploads` and `client/public/assets` at `/assets`.

Therefore the current menu image path is `/assets/images/...`, while promotion images are `/uploads/promos/...`; neither feature uses a single flat `/uploads/filename.jpg` convention. Before implementing the requested unified distribution, update the upload destination, persisted URL/path values, and any cleanup code in controllers together, and verify how the React UI builds image URLs. Moving files or changing returned paths in only one layer will produce broken images. This document records the required contract and current divergence; it does not silently change the implementation.

## Route and authorization map

All endpoints below include the `/api` prefix.

| Router | Methods and paths | Current access behavior |
| --- | --- | --- |
| Auth | `POST /auth/register`, `/auth/login`, `/auth/google` | Public; registration validates required fields and enforces `role: "user"`; password whitespace is preserved for hashing and comparison. Duplicate/invalid inputs return 400 `{ error }`, unexpected DB failures return generic 500 `{ error }`. Google accepts legacy `{ credential }` ID tokens or `{ access_token }`; it resolves the trimmed client ID from `GOOGLE_CLIENT_ID` then `VITE_GOOGLE_CLIENT_ID`, verifies ID-token audience or access-token `aud`/optional `azp`, and fetches the verified access-token profile server-side. New Google accounts default to user. |
| Users | `GET /users/profile`, `PUT /users/profile` | JWT required |
| Users | `GET /users/recommendations` | JWT required |
| Users | `GET /users/admin/segments` | Admin required |
| Employee management | `GET/POST /users/admin/employees`, `PUT/DELETE /users/admin/employees/:id` | Admin required; CRUD only for driver, kitchen, and operator roles; passwords are bcrypt-hashed and never returned |
| Menu | `GET /menu`, `GET /menu/favorites` | Public |
| Menu | `PUT /menu/:id/favorite`, `POST /menu`, `PUT /menu/:id`, `DELETE /menu/:id` | Admin required; menu writes accept multipart `image` where applicable |
| Menu | `PUT /menu/:id/availability` | Admin or operator role; toggles `menu_items.is_available` |
| Orders | `POST /orders` | Public with optional JWT authentication; order `user_id` comes only from the verified token and is null for guests; optional item `table_id` is validated and persisted for dine-in linking; Takeout accepts `payment_method` (`online` or `cod`, default `cod`) and initializes KOT/completion state; deliveries are assigned transactionally to the available driver with the lowest active workload, with oldest assignment breaking ties, or return 409 |
| Orders | `GET /orders?page=N&limit=10`, `PUT /orders/:id`, `DELETE /orders/:id` | Admin required; list is paginated by distinct order group |
| Orders | `GET /orders/user`, `GET /orders/status/:orderId`, `POST /orders/:orderId/delivery-feedback` | JWT required; defined before wildcard routes; grouped results include a derived stage. `delivery-feedback` requires owner, `Delivery`, `delivery_status === 'delivered'`, rejects duplicates with `409`, persists `tip_percent = NULL`/`tip_amount = 0.00` when checkout `orders.tip_amount > 0`, and otherwise computes authoritative `10%`/`15%`/`20%` tip from the order food subtotal. |
| Orders | `PUT /orders/:orderId/failure-read`, `PUT /orders/:orderId/picked-up` | Admin required; marks a failed delivery notification read or confirms an accepted, kitchen-ready driver pickup (Delivery); Takeout closure is rejected and handled by the operator |
| Orders driver | `POST /orders/driver/:orderId/delivery-otp` | `verifyDriver`; generates/regenerates a five-minute 4-digit code for the assigned driver after pickup |
| Orders driver | `GET/PUT /orders/driver/availability` | `verifyDriver`; reads or updates the caller's own `available` boolean |
| Orders customer | `POST /orders/:orderId/verify-delivery-otp` | JWT required; owner-scoped verification completes delivery |
| Orders | `GET /orders/driver/assigned`, `GET /orders/driver/history?page=N&limit=5&start_date=YYYY-MM-DD&end_date=YYYY-MM-DD`, `PUT /orders/driver/:orderId/status` | Driver role required; assigned groups include active orders; history returns paginated newest-first delivery groups with status/customer/address/time/fee/tip fields and complete item summaries; optional inclusive start/end dates filter calendar days; update delivery status |
| Orders | `GET /orders/driver/analytics` | Driver role required; completed delivery counts and fee/tip earnings summaries, with daily/weekly per-bucket `fees` and `tips` fields |
| Kitchen display | `GET /kds/orders?type=...`, `GET /kds/history` | Kitchen role required; active tickets (optionally filtered by order type) and recent ready/completed history |
| Kitchen delivered history | `GET /kds/delivered?page=N` | Kitchen role required; chronological delivered-order pages, fixed at 20 order groups per page |
| Kitchen display | `PUT /kds/orders/:id/status` with `{ status: "preparing"|"ready" }`, `PUT /kds/orders/items/:itemId/bump` | Kitchen role required; retained but unused by the read-only client — both now reject Takeout/Delivery/Dine-in tickets with HTTP 400 (ticket state is transitioned by the operator) |
| Operator takeout | `GET /operator/takeout-orders` | Operator role required; returns active incomplete Takeout groups with payment, KOT, bill, kitchen, timestamp, total, and item fields |
| Operator takeout | `POST /operator/orders/:orderId/kot` | Operator role required; sets KOT state and returns a structured KOT ticket |
| Operator takeout | `POST /operator/orders/:orderId/bill` | Operator role required; sets bill timestamp and returns structured bill details |
| Operator takeout | `POST /operator/orders/:orderId/complete-payment` | Operator role required; accepts `{ payment_channel, confirmed? }`, marks payment paid, sets closure timestamps, and completes the Takeout order |
| Tables | `GET /tables`, `GET /tables/availability?date=YYYY-MM-DD&shift=lunch` | Public table list/capacities and live status for the selected full shift (`lunch` or `dinner`) |
| Reservations | `GET /reservations/availability?date=YYYY-MM-DD` | Public |
| Reservations | `POST /reservations` | Optional JWT; guest booking supported |
| Reservations | `GET /reservations/user`, `PUT /reservations/:id/cancel` | JWT required; cancellation is owner-scoped and limited to Pending/Confirmed statuses |
| Reservations | `GET /reservations/admin`, `POST /reservations/admin/walkin`, `PUT /reservations/admin/:id/status` | Admin required |
| Reservations | `GET /reservations/operator`, `POST /reservations/operator/walkin`, `PUT /reservations/operator/:id/status` | Operator (or admin) required via a local `verifyOperatorAccess` combiner in `reservationRoutes.js`; reuses the same controller handlers as `/reservations/admin*` and returns `401 { error }` for a missing Bearer token and `403 { error }` for other roles (e.g. waiter/kitchen) |
| Reservations | `POST /reservations/:id/takeover` | Staff required (admin/operator/waiter) via a local `verifyStaff` combiner in `reservationRoutes.js`; reassigns the booking's tables to the caller and writes the handover to `table_takeover_logs` |
| Table assignments | `GET /tables/admin/assignment-history?limit=N&table_id=ID&date=YYYY-MM-DD&shift=lunch|dinner&include_takeovers=true|false` | Admin only (`verifyAdmin`); keeps the `history` array and pagination shape, enriches assignment rows with matching reservation date/shift when available, and adds takeover log entries by default. Invalid date/shift returns `400 { error }`. |
| Waiter floor service | `GET /waiter/tables?scope=mine|all`, `GET /waiter/tables/:tableId/orders`, `POST /waiter/tables/:tableId/orders`, `PUT /waiter/orders/items/:itemId/served`, `POST /waiter/tables/:tableId/request-bill`, `POST /waiter/tables/:tableId/takeover` | Waiter role required (`verifyWaiter`); reads return per-order attribution fields, order creation never reassigns `tables.assigned_waiter_id`, and table takeover claims/reassigns any table (with or without an active booking) |
| Ratings | `GET /ratings/item/:itemId?page=N&limit=5` | Public; paged item reviews with average/count and pagination metadata, including `verified_buyer` |
| Ratings | `GET /ratings/item/:itemId/eligibility` | JWT required; reports whether the caller has a completed order containing the item |
| Ratings | `POST /ratings/item/:itemId` | JWT required; accepts reviews only after a completed order containing the item |
| Ratings | `GET /ratings/admin?page=N&limit=10&status=all|active|flagged&search=text`, `PUT /ratings/admin/:id/moderate` | Admin required; list includes pagination metadata and applies filters before paging |
| Promotions | `POST /promotions/validate` | Optional JWT |
| Promotions | `GET /promotions/announcements?location=...` | Public |
| Promotions | `GET/POST /promotions/admin`, `PUT/DELETE /promotions/admin/:id`, `PUT /promotions/admin/:id/active` | Admin required; create/update accepts multipart `image` |
| Rush | `GET /rush` | Public |
| Rush | `PUT /rush/override` | Admin required |
| Contact | `POST /contact` | Public; expects `name`, `email`, `message` |
| Contact | `POST /contact/order-issue` | JWT required; verifies `order_id` belongs to the caller, rejects missing/invalid or 7-day-old orders, and accepts `issue_tag` plus optional `message` (max 2000 chars); sends a red-accented HTML/text email through the existing SMTP contact transport |
| Contact | `GET /contact/mailtrap` | Admin required; reads Mailtrap configuration from environment |

## Route-to-controller layout

- `routes/authRoutes.js` → `controllers/authController.js`
- `routes/userRoutes.js` → `controllers/userController.js` and `controllers/crmController.js`
- `routes/menuRoutes.js` → `controllers/menuController.js`
- `routes/orderRoutes.js` → `controllers/orderController.js`
- `routes/kdsRoutes.js` → `controllers/kdsController.js`
- `routes/operatorRoutes.js` → `controllers/operatorController.js`
- `routes/tableRoutes.js` → `controllers/tableController.js`
- `routes/reservationRoutes.js` → `controllers/reservationController.js`
- `routes/ratingRoutes.js` → `controllers/ratingController.js`
- `routes/promotionRoutes.js` → `controllers/promotionController.js`
- `routes/rushRoutes.js` → `controllers/rushController.js`
- `routes/contactRoutes.js` currently contains its contact submission and Mailtrap inbox handlers directly in the route module.

Most controllers combine request handling, validation/business rules, SQL, and response formatting. There is no separate service/repository layer apparent in the current layout. For new work, follow the neighboring feature's conventions unless deliberately refactoring it.

### Operator and takeout foundation

`server/migrations/20261215_operator_takeout_foundation.sql` adds the `operator` user role and takeout/operator workflow columns. Fresh databases mirror the same shape in `server/schema.sql`. The added `orders` columns are `payment_method` (`online`/`cod`, nullable), `payment_status` (`pending`/`paid`, default `pending`), `payment_channel` (`online`/`cash`/`card`/`digital`, nullable), `kot_generated` (`tinyint(1)`, default `0`), `kot_generated_at` (nullable timestamp), `bill_generated_at` (nullable timestamp), and `operator_closed_at` (nullable timestamp). The migration is idempotent for column creation, extends the role enum, and backfills existing orders to paid/cash takeout state, generated KOT state, and historical timestamps where applicable.

The operator router is mounted at `/api/operator` and uses `verifyOperator`. `GET /api/operator/takeout-orders` returns `{ orders }` with active incomplete Takeout groups, daily `sequence`, payment/KOT/bill/closure fields, kitchen status, subtotal/total, and line items. `POST /api/operator/orders/:orderId/kot` generates or reuses KOT state and returns `{ success, message, kot }` with `order_id`, `sequence`, `created_at`, `generated_at`, and items (`title`, `quantity`, `notes`). `POST /api/operator/orders/:orderId/bill` sets `bill_generated_at` and returns `{ success, message, bill }` with order/sequence/timestamps, items, `subtotal`, `discount_amount`, `fees`, `total`, and payment fields. `POST /api/operator/orders/:orderId/complete-payment` accepts `{ payment_channel, confirmed? }`; valid channels are `online`, `cash`, `card`, or `digital`, and the response reports `payment_status`, `payment_channel`, bill/closure timestamps, and `completed`. Closure also sets `kitchen_status = 'ready'` so the Takeout ticket leaves the active KDS queue.

### Delivery operator foundation
`server/migrations/20261216_delivery_operator_foundation.sql` adds delivery-only operator timing and COD/OTP metadata to `orders`: `operator_ready_at` (nullable timestamp), `driver_pickup_confirmed_at` (nullable timestamp), `delivery_completed_at` (nullable timestamp), `delivery_otp_sent_at` (nullable datetime), `delivery_otp_verified_at` (nullable datetime), and `cod_collected_amount` (nullable decimal(10,2)). Existing `payment_method`, `payment_status`, `payment_channel`, `kot_generated`, `kot_generated_at`, `bill_generated_at`, `operator_closed_at`, and `delivery_otp_*` secret/expiry/attempt fields are retained rather than duplicated. Delivery backfill defaults missing payment method to `cod`, marks completed/delivered groups paid, derives historical COD cash channel, marks historical deliveries KOT complete, derives bill/closure timestamps for completed deliveries, estimates OTP sent time from existing expiry metadata, and sets verified time/COD totals for delivered/completed records using deterministic historical fallbacks.

### Customer order status contract

`orderController.js` derives customer-facing order stages. For Dine-in orders, marking the ticket ready in the KDS automatically records completion (`completed = 1`) and transitions status to Ready without manual admin action. For Takeout, `POST /api/orders` stores `payment_method` (`online` or `cod`), sets online payments to `paid` and COD to `pending`, initializes `kot_generated = 0`, and keeps `completed = 0`. The operator generates KOT/bill, then `complete-payment` sets `payment_status = 'paid'`, payment channel, bill/closure timestamps, and `completed = 1`. Customer stages are `placed` -> `preparing` -> `ready` -> `completed`; KDS ready does not complete Takeout prematurely. Admin pickup confirmation rejects Takeout and directs closure through the operator. For delivery, kitchen `preparing`/`ready` status drives the early stages; driver acceptance alone remains at the kitchen stage. Admin-only `PUT /api/orders/:orderId/picked-up` locks the order; for Delivery it requires `kitchen_status = 'ready'` and `delivery_status = 'accepted'`, then sets `picked_up`. This yields customer-facing `out_for_delivery`. The assigned driver calls `POST /api/orders/driver/:orderId/delivery-otp` after pickup or while awaiting confirmation to generate/regenerate an OTP. The server uses a cryptographically random four-digit code, stores only its HMAC-SHA-256 digest using `DELIVERY_OTP_SECRET` (falling back to `JWT_SECRET`), expires it after five minutes, and returns plaintext only to the authenticated assigned driver. `POST /api/orders/:orderId/verify-delivery-otp` requires JWT ownership and `{ otp: "1234" }`; a valid, unexpired code marks the order delivered. Incorrect attempts are limited to five, and the fifth invalidates the code. Driver `PUT /api/orders/driver/:orderId/status` retains `{ status, reason?, details? }`: `accepted` is allowed only from `assigned`; `failed` is allowed only after pickup and clears any active OTP. Drivers cannot directly set `delivered`. Failure requires one of `Customer not available`, `Missing/destroyed one or more item`, or `Wrong order`, plus optional `details` up to 2000 characters. The ordinary admin order update endpoint cannot change delivery state. Kitchen status remains distinct from delivery status.

`GET /api/orders/status/:orderId` returns `order_id`, `order_type`, `completed`, `coordinates`, `address`, optional `table_id`/`table_number`/`table_zone`, delivery status/driver fields, `has_checkout_tip`, `has_delivery_feedback`, `stage`, `created_at`, and `items` (item IDs, titles, and completion flags). During OTP verification the stage is `awaiting_delivery_otp`; status payloads never contain the OTP or hash. `GET /api/orders/user` groups line items by `order_id`, includes table and driver identity/status fields when assigned, and adds `stage`; the global delivery notice relies on that field. Keep both response forms aligned with `OrderTracker.jsx` and `GlobalDeliveryNotification.jsx`.

The API continues to return `stage: 'delivery_failed'` when a delivery fails. In `OrderTracker.jsx`, that existing stage replaces the final Delivered step with a red X Delivery Failed node; the normal successful path keeps its connected Delivered step. Completed tracker steps render green with a tick, and the tracker card uses no decorative icons or special completed-state animation. These are client presentation details and do not alter endpoint payloads or status values.

`GET /api/orders/driver/assigned` remains protected by `verifyDriver` and returns active assigned/accepted/picked_up/awaiting_otp order groups. Each group includes `order_id`, `order_type`, `address`, `coordinates` (stored `"latitude,longitude"` string), `delivery_status`, `kitchen_status` (`pending`, `preparing`, or `ready`), `delivery_failure_reason`, `delivery_otp_expires_at` (never the OTP/hash), `created_at`, `customer_name`, and `items` (`title`, `quantity`, `notes`). The driver dashboard polls this endpoint every five seconds, presents kitchen progress/readiness per order, and issues a dismissible/focusable notification once when an assigned or accepted order transitions to ready. The notification does not change delivery state: admin pickup confirmation is still required before the delivery can move to `picked_up`. The dashboard also uses destination fields to calculate and display a Google Maps Routes driving overview; this adds no GPS tracking.

`GET /api/orders/driver/history?page=N&limit=5&start_date=YYYY-MM-DD&end_date=YYYY-MM-DD` is protected by `verifyDriver` and queries deliveries assigned to `req.user.id`. `page` is 1-indexed (default 1), `limit` defaults to 5 and is clamped to 1–50. `start_date` and `end_date` are optional inclusive calendar-day bounds and can be supplied independently; malformed dates or a start date after the end date return HTTP 400 `{ error }`. It pages distinct `order_id` groups before fetching all line items for those groups, so an order is never split. The response is `{ deliveries, pagination: { page, limit, total, totalPages, hasMore }, summary: { deliveries, fees, tips, payout } }`; each delivery contains `order_id`, `created_day` (database calendar date), `daily_sequence`, `order_type`, `address`, `delivery_status`, `kitchen_status`, `delivery_failure_reason`, `created_at`, `customer_name`, `delivery_fee`, `tip_amount`, and `items` (`title`, `quantity`, `notes`). `daily_sequence` is counted across all of the driver's delivery groups by creation day, ordered by group creation time and `order_id`, independent of the requested page/date bounds. Results are newest first, and database failures return HTTP 500 `{ error }`. The endpoint does not change the active-assignment response.

`GET /api/orders?page=N&limit=10` returns `{ orders, pagination: { page, limit, total, totalPages, hasMore }, unreadFailureCount }`. It first pages distinct `order_id` groups, then fetches all line-item rows for those IDs so one order is never split across pages. Each row retains `delivery_failure_read_at`, `delivery_failure_reason`, and `delivery_failure_details`; `unreadFailureCount` counts distinct failed unread groups across all pages. Failed deliveries start unread because the driver workflow clears the read timestamp. Opening a failed order sends admin-only `PUT /api/orders/:orderId/failure-read`, which timestamps all failed rows in the group; the admin UI polls page 1 and lazily appends subsequent groups while displaying unread counts, the selected failure tag, and the driver's optional note in expanded details. This pagination change does not require a schema migration.

`GET /api/ratings/admin?page=N&limit=10&status=all|active|flagged&search=text` returns `{ reviews, pagination: { page, limit, total, totalPages, hasMore } }`. The count and page queries share the admin status/search filters; `limit` is clamped to 1–50 and defaults to 10. The admin review client requests 10 rows at a time and appends more when its list-end IntersectionObserver sentinel becomes visible. This pagination change does not require a schema migration.

`GET /api/ratings/item/:itemId?page=N&limit=5` returns `{ reviews, avg_rating, review_count, pagination: { page, limit, total, totalPages, hasMore } }`. Only unmoderated reviews are counted and returned, ordered newest first; each review includes `verified_buyer`. The default batch size is five and `limit` is clamped to 1–50. `GET /api/ratings/item/:itemId/eligibility` requires JWT auth and returns `{ eligible }`. Review submission also requires JWT auth and an order row for that user and menu item with `completed = 1` and either no delivery status or `delivered`. New reviews store `verified_buyer = 1`; existing reviews remain unverified. Orders retain the originating `menu_item_id`, including a unique-title backfill for historical rows in `20261207_verified_purchase_reviews.sql`. The customer ProductCard fetches the first page when expanded and observes the bottom of its scrollable review list to fetch additional pages.

`GET /api/orders/driver/analytics` summarizes completed deliveries for the authenticated driver, including total completed deliveries, earnings, delivery fees, tips, average tip, and daily/weekly aggregates. Each aggregate counts one order once (rather than repeating order-level fees/tips for every line item); daily and weekly buckets include additive `fees` and `tips` fields alongside `earnings` and `deliveries`. Existing summary and bucket fields remain present. `POST /api/orders` calculates delivery fees from destination coordinates (₹30 base, plus ₹5/km beyond 3 km) and calculates tip from the allowed 0%, 10%, or 20% of the food subtotal; it validates any client-supplied `tip_amount`. Success includes `delivery_fee`, `tip_amount`, and `total`.

`POST /api/contact/order-issue` accepts only `Order not delivered`, `Missing/destroyed one or more item`, or `Wrong order` as `issue_tag`. It sends the authenticated customer's report using an HTML email with red issue styling and the existing SMTP transport; order ownership and a valid `created_at` less than seven days old are checked before sending. Orders at least seven days old are rejected with HTTP 403 and `{ error }`.

Kitchen routes are all protected by `verifyKitchen`. The client `/kitchen` board is read-only (no filters, Recall, bump, or status controls) and only calls `GET /api/kds/orders`; `/kitchen` stays reachable by the kitchen and admin roles, while `/kitchen/history` is kitchen-only. `GET /api/kds/orders` returns active, incomplete tickets in pending/preparing states (the read-only wall sends no order-type filter, though `?type=` remains supported); Takeout tickets appear only after `kot_generated = 1`, while Dine-in/Delivery behavior is unchanged. Takeout tickets are excluded once `kitchen_status = 'ready'`, so operator closure removes them from the active queue. `GET /api/kds/history` returns recent ready/completed tickets (excluding delivered deliveries). `GET /api/kds/delivered?page=N` returns delivered orders chronologically with a fixed page size of 20 and pagination metadata `{ orders, page, limit, total, totalPages }`. `PUT /api/kds/orders/:id/status` accepts `preparing` or `ready`, refuses to mark an order ready while a dine-in item remains uncooked, and rejects Takeout, Delivery, and Dine-in tickets with HTTP 400 (ticket state is transitioned by the operator). `PUT /api/kds/orders/items/:itemId/bump` likewise rejects Takeout, Delivery, and Dine-in items with HTTP 400. Both mutation routes remain implemented and kitchen-protected but are unused by the read-only UI. Marking a Dine-in order ready in KDS automatically sets `completed = 1`; operator payment closure marks Takeout `kitchen_status = 'ready'` and `completed = 1`. Moving a Dine-in/Delivery order back to `preparing` resets `completed = 0`. Ticket rows expose kitchen status, KOT state, and item cooked state. The kitchen navbar is read-only (non-interactive brand, plain `Kitchen · N active` badge, no `/kitchen`/History links; only **Log Out** is interactive), which adds no backend endpoint or authorization exception. Menu availability is a separate admin/operator control; public menu reads expose `is_available`, and order creation rejects unavailable menu items.

Employee management uses the existing `users` table and roles. Public registration is customer-only; `GET/POST /api/users/admin/employees` and `PUT/DELETE /api/users/admin/employees/:id` are protected with `verifyAdmin`, constrain employee rows to `driver`/`kitchen`, hash passwords with bcrypt, and never return hashes. Creation requires name, email, password (minimum eight characters), and role; update accepts name/email plus optional password reset. No schema change or migration is needed because `users.role` already includes both employee roles. `/kitchen` keeps `verifyKitchen` for KDS APIs; the board is read-only and the remote Add New Employee navigation card has been removed from it (employee management remains under `/admin/management`). This is a client-only change and adds no backend endpoint or authorization exception.

`GET /api/tables/availability` validates `date` as `YYYY-MM-DD` and a `shift` of `lunch` (11:00:00–16:00:00) or `dinner` (19:00:00–23:00:00). The server helper `server/utils/reservationShifts.js` owns the two fixed shift definitions; legacy `time_slot` is still accepted and mapped to a shift by `resolveShiftInput` (`deriveShiftFromTimeSlot`: times before 16:00 → `lunch`, otherwise `dinner`). The endpoint reports each table as `Free`, `Booked`, or `Occupied` for that full shift via the shared `SHIFT_OVERLAP_SQL` predicate (`r.shift_code = ?` when populated, otherwise a half-open interval fallback for un-backfilled legacy rows). Pending/Confirmed reservations are Booked; a `Seated` reservation is Occupied (`has_occupied = MAX(status = 'Seated')`). `GET /api/reservations/availability` returns per-shift counts as `{ date, capacity, shifts: [{ code, label, start_time, end_time, available_tables, total_tables }] }`; conflict rows are filtered to `status IN ('Pending','Confirmed','Seated')`, so Cancelled/Completed reservations release their tables.

The reservation creation route uses `optionalAuth`, so the backend still permits guest requests; the current `Reservations.jsx` customer page requires sign-in before submission. `createReservation` checks selected tables, combined capacity, and shift overlaps inside a transaction, then stores the booking as Confirmed with its `shift_code`, `time_slot`, `start_time`, and `end_time`. The valid reservation statuses are `Pending`, `Confirmed`, `Seated`, `Completed`, and `Cancelled` (there is no `No-Show` status); `Seated` renders tables Occupied for the shift, while `Cancelled`/`Completed` release the `reservation_tables` rows.

Dine-in orders may include `table_id` per line item. `createOrder` verifies that referenced table IDs exist and that a grouped order does not mix tables, stores the foreign key, and order read endpoints resolve `table_number` and `table_zone`. `POST /orders` remains available to guests and uses optional JWT authentication to associate signed-in orders with the token owner; client-supplied `user_id` values are ignored. Menu checkout allows guest dine-in orders and guest table reservations (name/email are required by reservation creation); an authenticated reservation is cancelled by its owner if subsequent order placement fails.

The driver movement and arrival notice are currently simulated in the browser and stored in localStorage for 45 seconds after the client observes `out_for_delivery`; the backend does not receive GPS or a separate driver-arrival event. Do not describe these as server-tracked or real-time GPS data.

## Authentication lifecycle

`server/middleware/authMiddleware.js`:

- `verifyToken` requires a `Bearer ` header, verifies the JWT, assigns claims to `req.user`, and responds `401` if absent or `403` if invalid/expired.
- `verifyAdmin` calls token verification and checks `req.user.role` for `admin`, otherwise responds `403`.
- `verifyDriver` requires a valid JWT and `req.user.role === 'driver'` for assigned-delivery endpoints.
- `verifyKitchen` requires a valid JWT and `req.user.role === 'kitchen'` for KDS routes. The availability route separately permits admin or operator roles.
- `optionalAuth` attaches a decoded user when a valid token is present; otherwise continues as guest.

The JWT secret uses `JWT_SECRET` with a hard-coded fallback in current code. For deployments, configure a strong secret through the environment and do not copy `.env` values into documentation. Auth controller issues tokens; frontend stores them and sends them on protected requests. Note: `menuRoutes.js` chains `verifyToken, verifyAdmin` on a few handlers even though `verifyAdmin` itself invokes `verifyToken`; this is redundant and should be handled carefully if middleware behavior is refactored.

## Database operations and schema

`server/config/db.js` creates a MySQL pool using `DB_HOST`, `DB_USER`, `DB_PASSWORD`, and `DB_NAME` (defaults include `localhost`, `root`, and `freshbite_db`). Defaults are 20 active connections, a bounded queue of 100 waiting requests, and a 10-second connection timeout; deployments can tune these with `DB_CONNECTION_LIMIT`, `DB_QUEUE_LIMIT`, and `DB_CONNECT_TIMEOUT_MS`. Startup performs a connectivity check and releases its connection.

Schema source and migration locations:

- Base schema/data: `server/schema.sql`
- Reservation tables and FK: `server/migrations/20261013_table_reservations.sql`
- Order-to-table FK: `server/migrations/20261014_order_table_assignment.sql`
- Driver delivery workflow: `server/migrations/20261022_driver_delivery_workflows.sql`
- Driver availability: `server/migrations/20261207_fair_driver_availability.sql`
- Admin pickup confirmation state: `server/migrations/20261028_admin_delivery_pickup.sql`
- Delivery OTP verification fields/state: `server/migrations/20261029_delivery_otp_verification.sql`
- Delivery fee/tip columns: `server/migrations/20261023_delivery_fees_tips.sql`
- Kitchen roles, KDS ticket fields, and menu availability: `server/migrations/20261025_kitchen_kds.sql`
- Admin unread delivery-failure tracking: `server/migrations/20261026_delivery_failure_read_tracking.sql`
- Driver failure text details: `server/migrations/20261027_delivery_failure_details.sql`
- Fixed full-shift reservations (`shift_code` enum + `reservation_date`/`shift_code`/`status` index): `server/migrations/20261223_reservation_shifts.sql`
- Waiter table takeover + per-order attribution (`table_takeover_logs`, `orders.taken_by_user_id`/`table_owner_waiter_id`, `reservations.assigned_waiter_id`, `tables.assigned_waiter_id`; display names are JOIN-derived): `server/migrations/20261223_waiter_table_takeover_and_attribution.sql` (depends on the `20261218_*` waiter migrations)
- Waiter temporary takeover + item cancellation (`tables.is_temp_takeover`, `tables.temp_previous_waiter_id`, `orders.is_cancelled`, `cancelled_at`, `cancelled_by_user_id`, `cancel_reason`): `server/migrations/20261224_waiter_temp_takeover_and_item_cancel.sql` (run after the `20261223` migration; user-reference columns are `VARCHAR(50)` to match `users.id`)
- Delivery ratings and post-delivery tips (`delivery_ratings`, unique per `order_id`, `user_id`/`driver_id` `VARCHAR(50)` matching `users.id`; keeps `orders.tip_amount` separate for checkout-time tips): `server/migrations/20261227_delivery_ratings_and_tips.sql`
- Incremental promotion/rush changes: `server/migrations/phase4_promotions_advertising.sql`, `phase4_promotions_rush.sql`, `phase4_promo_advertising_state.sql`, and `phase4_promo_visuals.sql`.

Feature tables visible in the schema/controllers include users, menu items, ratings, orders, `tables`, reservations, promotions, order-promotion redemptions, announcements, and `app_settings`. `reservations.table_id` and `orders.table_id` reference `tables.id`; numeric IDs disambiguate repeated table numbers across zones. `orders.menu_item_id` references the purchased menu item for review eligibility. `users.is_available` controls whether a driver receives new delivery assignments and defaults to online for existing and new users; it is surfaced as `is_available` only for driver employee records. Existing databases need the reservation, order-table, driver-delivery, driver-availability, fee/tip, kitchen, failure-read, failure-details, admin-pickup, delivery-OTP, and verified-purchase-review migrations applied in date order. The base schema includes equivalent fields for fresh setup. The driver migration adds the `driver` role and order driver workflow fields; the availability migration adds the online toggle; the fee/tip migration adds delivery fees and tips; the kitchen migration adds the `kitchen` role, menu availability and kitchen status fields; later migrations add failure read/details, `picked_up`, OTP fields/status, and verified-purchase review state. Controllers use parameter placeholders for SQL values. When editing DB behavior, update schema/migrations and controller queries as one change; review foreign keys and migration order before applying schema changes.

## Predictable JSON and error handling

The API rate limiter defaults to 1,200 requests per IP per 15-minute window and can be tuned with `API_RATE_LIMIT_MAX`; its 429 handler returns JSON `{ error }` rather than express-rate-limit's default plain-text response. Unknown `/api` paths and request parser errors also use the JSON error contract. The final handler in `server/server.js` preserves valid 4xx statuses and returns a generic 500 message for server errors. Transactional route handlers with dedicated pool connections use `asyncHandler` so acquisition/cleanup rejections reach this final handler rather than becoming unhandled Express 4 promises. The bounded pool queue returns pressure to the caller instead of accumulating unlimited waiters.

For new endpoints, use a consistent status/payload pattern:

- Success: stable JSON object or array matching the UI's expectations; use `201` for created resources where appropriate.
- Invalid input: `400` with `{ error: '...' }`.
- Missing/invalid auth: preserve `401`/`403` behavior from middleware.
- Missing records: `404` with `{ error: '...' }`.
- Unexpected server/database errors: `500` with `{ error: '...' }`.

Avoid returning raw HTML or plain text from an API endpoint. Keep details useful to the UI but do not leak credentials or sensitive SQL/environment information.

## Environment/configuration

`server/config/loadEnv.js` loads `server/.env` from a module-relative path before environment-sensitive server modules initialize. This works whether the process starts from the repository root or the `server/` directory; environment variables already supplied by the host take precedence. Environment keys used by source include:

- Server/database/auth: `PORT`, `DB_HOST`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`, `JWT_SECRET`, `DELIVERY_OTP_SECRET`, `GOOGLE_CLIENT_ID`, `VITE_GOOGLE_CLIENT_ID` (Google OAuth server-side ID resolution fallback), `API_RATE_LIMIT_MAX`, `DB_CONNECTION_LIMIT`, `DB_QUEUE_LIMIT`, `DB_CONNECT_TIMEOUT_MS`.
- Contact email: `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`.
- Mailtrap inbox: `MAILTRAP_ACCOUNT_ID`, `MAILTRAP_INBOX_ID`, `MAILTRAP_API_TOKEN`.

This list names keys only. Never expose local values in docs, responses, commits, or logs. The contact submit handler currently uses SMTP configuration; the admin inbox handler calls the Mailtrap API.

## Frontend integration points to inspect before server changes

- `client/src/pages/Menu.jsx`: menu, rush, promotion validation, recommendations, dine-in seating prompt, table reservation, and order payloads. The Recommended Items section now uses arrow-button navigation (hiding the native scrollbar) instead of a raw browser scrollbar; `ProductGrid` accepts an optional `gridRef` prop for this purpose.
- `client/src/pages/AdminMenu.jsx` and `client/src/components/AdminEmployees.jsx`: menu/order admin behavior and employee management UI; manual admin completion controls have been removed from Order Management, and Takeout/Dine-in orders automatically reflect Ready status and completion upon kitchen readiness. The admin overview Orders metric card specifically calculates active pending deliveries from loaded order groups, excluding terminal completed/delivered and delivery_failed orders. Employee routes are admin-only, and passwords are never returned; the form supports password reset.
- `client/src/pages/KitchenDashboard.jsx`: read-only multi-column KDS ticket wall for kitchen users; only calls `GET /api/kds/orders` and renders no interactive ticket controls (no Add New Employee card, filters, bump, or status actions).
- `client/src/components/AdminPromotions.jsx`: promotion JSON/form fields and image uploads.
- `client/src/pages/Reservations.jsx`, `client/src/components/AdminReservations.jsx`, `client/src/components/ReservationFloorMap.jsx`: table availability, reservation payloads, shared floor map, and admin filters/status changes.
- `client/src/components/ProductCard.jsx`, `client/src/components/AdminReviews.jsx`: review payloads and moderation.
- `client/src/pages/Profile.jsx`, `client/src/pages/OrderTracker.jsx`: authenticated profile/history/status and customer order-issue report contracts.
- `client/src/components/ContactForm.jsx`: contact submission contract.

## Safe workflow for backend endpoint changes

1. Read the route, controller, schema/migration, and the React `fetch` caller together.
2. Record current method, path, auth requirement, content type, request fields, response shape, and image URL behavior.
3. Implement the route/controller/database change while preserving these contracts or update caller and server in the same change.
4. Ensure every failure path returns JSON `{ error: "..." }` with an appropriate status.
5. For uploaded assets, confirm the actual on-disk destination, saved DB value, served URL, and cleanup path all agree.

## New-chat handoff

> Read `PROJECT_CONTEXT.md` for the overall architecture, then read `CLIENT_CONTEXT.md` or `BACKEND_CONTEXT.md` based on the task. Preserve the existing frontend/backend API, auth, payload, and asset-path contracts; inspect relevant source files before changing behavior.

## Multi-table reservation schema and API
Migration 20261125_multi_table_reservations.sql adds reservation_tables (composite reservation/table key, FKs, and a table lookup index) and backfills current reservations.table_id assignments. The legacy column remains populated with the first/primary selected table. 20261125_multi_table_orders.sql adds nullable JSON orders.table_ids and backfills legacy table assignments. The schema dump includes these structures/backfills. POST /api/reservations and admin POST /api/reservations/admin/walkin accept table_ids: number[] while retaining table_id compatibility; successful responses include table_ids, table_capacity, table summaries, and shift fields. Controllers lock selected table rows in ascending ID order within a transaction, verify all IDs exist, check per-table shift overlap against Pending/Confirmed/Seated reservations (including legacy assignments), and cap party size at combined capacity. Failure responses keep { error } and 400/409 status semantics. Table availability includes association rows, and status transitions release all linked seats (`Seated` marks them Occupied for the shift; `Cancelled`/`Completed` remove them from conflict queries), while user/admin history keeps legacy fields while exposing table arrays. Multi-table dine-in order rows keep table_id, table_number, and table_zone and persist the complete table_ids list for status/history compatibility.

## Fixed full-shift reservations (2026-12)
Migration `20261223_reservation_shifts.sql` converts reservations from hourly slots to two fixed full shifts. It adds a nullable `reservations.shift_code` ENUM(`lunch`, `dinner`) after `end_time` and a `(reservation_date, shift_code, status)` index, then backfills every existing row: rows whose `COALESCE(start_time, TIME(time_slot))` is before 16:00 become `lunch` with `[11:00:00, 16:00:00)` and `time_slot = '11:00'`; all others become `dinner` with `[19:00:00, 23:00:00)` and `time_slot = '19:00'`. The legacy `time_slot`, `start_time`, `end_time`, and `duration_hours` columns are retained for compatibility but no longer drive overlap logic; the client no longer sends `duration_hours`.

`server/utils/reservationShifts.js` is the single source of truth: `SHIFTS`/`SHIFT_LIST`, `isValidShift`, `getShiftDefinition`, `deriveShiftFromTimeSlot`, `resolveShiftInput({ shift, time_slot })`, `deriveShiftFromReservation`, and the shared `SHIFT_OVERLAP_SQL` predicate. `POST /api/reservations` and admin walk-ins accept `shift` (`lunch`/`dinner`, or legacy `time_slot`) plus multi-table `table_ids`; the server stores `shift_code` along with the derived `start_time`/`end_time`/`time_slot`. `enrichReservationShift` adds `shift`, `shift_code`, and `shift_label` to read responses and falls back to a time-derived shift for rows that predate `shift_code`. Conflict checks use `SHIFT_OVERLAP_SQL` across Pending, Confirmed, and Seated records (including legacy `table_id` and association-table assignments); selected table rows are locked in ascending ID order inside the transaction before capacity/conflict checks. User/admin history keeps legacy fields and adds the shift code/label.

## Waiter table takeover and order attribution (2026-12)

Migration `20261223_waiter_table_takeover_and_attribution.sql` adds the `waiter`-facing assignment/attribution layer; fresh databases mirror the same shape in `server/schema.sql`. It extends the `users.role` enum with `waiter`, adds the `table_takeover_logs` audit table (stored columns: `id`, `reservation_id`, `table_id`, `reservation_date`, `shift_code`, `previous_waiter_id`, `new_waiter_id`, `acted_by_user_id`, `note`, `created_at`; the response also enriches `table_number`/`table_zone`/`status` from the live table/reservation), adds an owner column on `reservations` (`assigned_waiter_id`) and `tables` (`assigned_waiter_id`), and adds per-order attribution columns on `orders` (`taken_by_user_id`, `table_owner_waiter_id`). Only the `*_id` values are stored; the human-readable labels (`assigned_waiter_name`, `taken_by_name`, `taken_by_role`, `table_owner_waiter_name`, `previous_waiter_name`, `new_waiter_name`, `acted_by_name`) are **not** columns — they are resolved from `users` via JOIN at read time. This migration depends on the waiter foundation migrations `20261218_waiter_dinein_foundation.sql` (which creates `tables.assigned_waiter_id` and the dining-session tables) and `20261218_waiter_assignments_audit.sql` (which creates `table_assignments`); run those first, then apply this one in filename order.

Attribution semantics:

- `orders.taken_by_user_id` records the **staff** member who took the order; on read it is joined to `users.name`/`users.role` and exposed as `taken_by_name`/`taken_by_role` (values are `waiter`, `operator`, or `admin`). Admin order rows fall back to `placed_by_waiter_id` for the waiter name/role when older waiter-created rows lack `taken_by_user_id`. Customer/guest `POST /api/orders` orders are deliberately **not** staff-attributed: `createOrder` writes `taken_by_user_id` and `table_owner_waiter_id` as NULL (the customer identity is still recorded in `orders.user_id`), so these rows render the `Customer / Legacy` fallback. Only the waiter order path (`POST /waiter/tables/:tableId/orders`) writes non-null attribution.
- `orders.table_owner_waiter_id` is the owning waiter snapshot taken when a staff order is created; on read it is joined to `users.name` as `table_owner_waiter_name`. It is the table/reservation owner at order time, not re-resolved from the current table owner (so historical rows keep their snapshot).
- `is_on_behalf` is derived, not stored: `Boolean(taken_by_role === 'waiter' && table_owner_waiter_id && taken_by_user_id && taken_by_user_id !== table_owner_waiter_id)`. It is true only when a waiter places an order for a table another waiter owns.

Read endpoints (`orderController`, `operatorController`, `waiterController`) expose `taken_by_name`, `taken_by_role`, `table_owner_waiter_name`, and `is_on_behalf` on order rows. Operator/waiter dine-in session rounds additionally carry `placed_by_waiter_name`; operators display `taken_by_name || placed_by_waiter_name`.

Table takeover: `POST /api/reservations/:id/takeover` is guarded by a local `verifyStaff` combiner (admin/operator/waiter) in `server/routes/reservationRoutes.js`. Body is `{ note?, override?, force? }`. It reassigns the reservation's tables to the caller (`reservations.assigned_waiter_id`/`assigned_waiter_name`, `tables.assigned_waiter_id`), writes a handover row to `table_takeover_logs`, and returns `{ success, message, takeover, reservation }`, where `takeover` includes the previous/new waiter identity, `acted_by_user_id`, `shift_code`, `status`, and `note`, and `reservation` includes `assigned_waiter_id`, `assigned_waiter_name`, and `table_ids`. Errors keep the `{ error }` shape: `404` (reservation not found), `409` (reservation `Cancelled`/`Completed`), `409` (no table assigned), and `409` (self-takeover no-op unless an admin passes `override`/`force === true`).

Table-level takeover: `POST /api/waiter/tables/:tableId/takeover` (`verifyWaiter`) works with or without an active reservation. It records the existing `assigned_waiter_id` in `temp_previous_waiter_id`, sets `is_temp_takeover = 1`, and assigns the caller; active reservation assignment is mirrored. `POST /api/reservations/:id/takeover` does the same for waiter actors, while admin/operator callers keep permanent reassignment behavior. Both preserve historical order attribution.

Two capabilities coexist: on-behalf ordering records the caller and never reassigns ownership; temporary takeover reassigns ownership and logs it without modifying historical `taken_by_user_id`/`table_owner_waiter_id`. `GET /api/waiter/tables?scope=mine|other|all` is waiter-protected: `mine` includes permanent and temporary current ownership, `other` includes unassigned or differently owned tables, and `all` remains supported. Table payloads expose `is_temp_takeover` and JOIN-derived `temp_previous_waiter_name`.

`POST /api/waiter/tables/:tableId/untakeover` accepts `{ note? }`, locks the table, returns 400/404 for invalid/missing table and `409 { error }` unless the caller owns a temporary takeover, restores the prior waiter (or NULL), mirrors table assignment history, restores matching active reservation assignments, and writes a takeover log with the caller as previous owner and actor. `PUT /api/waiter/orders/items/:itemId/cancel` accepts `{ reason? }`, locks the item, returns 400/404/403 for invalid/missing/non-owned items and 409 for already cancelled, served, or completed rows. It writes cancellation fields while preserving attribution. Cancelled rows remain visible in waiter readouts, but are excluded from `GET /api/kds/orders`, waiter bill eligibility, table summaries, waiter order subtotals, operator dine-in summaries, bill generation, and session close totals. All waiter routes use `verifyWaiter`; errors retain `{ error }` responses and client protected failures use `handleAuthFailure`.

Operator workflow guards: `POST /operator/orders/:orderId/ready` and `POST /operator/orders/:orderId/items/:itemId/done` lock order rows and return `409 { error: 'Generate KOT before marking items as ready or done.' }` until KOT is generated. Dine-in session bill generation and payment closure require the waiter-requested billing state (`dining_sessions.status = 'billing'`, `bill_requested_at` set, and table service status `billing`) or return `409 { error: 'Waiter must request the bill before generating the final bill.' }`. Takeout/delivery bill flow remains unrestricted by waiter-session state. Waiter cancellation rejects ready, served, cancelled, or completed items with `409 { error: 'Cannot cancel an item after it is marked ready.' }`.
Customer `POST /api/reservations` enforces minimum guests by table capacity (1 for <=3 seats, 2 for 4–5, 4 for 6–7, 5 for >=8). Multi-table guests are greedily allocated in ascending table ID order; each table must receive its own minimum. A below-minimum 400 preserves `{ error }` and adds `code: 'BELOW_MIN_SEATS'`, `min_guests_required`, `below_minimum_table_ids`, `table_minimum_shortfalls`, and free fitting `recommended_table_ids`. Zero reaches that below-minimum response; blank, negative, fractional, and non-numeric inputs get a validation 400. Operator/admin walk-ins remain outside this customer rule.
