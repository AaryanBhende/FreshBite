# FreshBite Project Context

This document is a working map of the FreshBite repository for future development chats. It describes the code currently present in the repository; check source files when changing behavior because this guide can become stale.

## Project at a glance

FreshBite is a restaurant/cafe ordering and customer-management web application.

- **Language:** JavaScript (JSX on the frontend). No TypeScript source or `tsconfig` is present.
- **Package manager:** npm. Lockfiles exist at the repository root, `client/`, and `server/`.
- **Frontend:** React 19, Vite 6, React Router 7.
- **Backend:** Node.js ES modules, Express 4.
- **Database:** MySQL via `mysql2/promise` connection pool.
- **Authentication:** JWT bearer tokens, bcrypt password hashing, Google OAuth login. Supported database roles are `user`, `admin`, `driver`, `kitchen`, `operator`, and `waiter`.
- **Maps:** Google Maps through `@react-google-maps/api`; the client reads `VITE_GOOGLE_MAPS_API_KEY` at build time.
- **Uploads:** Multer saves menu and promotion images under `client/public`; Express exposes static paths.

The code is split into independent `client` and `server` applications. The repository-root `package.json` is server-oriented too, but the intended frontend commands/dependencies live under `client/`, and backend commands/dependencies under `server/`.

## Repository map

```text
FreshBite/
├── package.json                 # Root package metadata/scripts/dependencies
├── package-lock.json
├── README.md                     # Brief, partially outdated homepage description
├── client/
│   ├── package.json              # Vite/React scripts and dependencies
│   ├── vite.config.js            # Dev server and API/upload proxy
│   ├── index.html
│   ├── public/                   # Static images and uploaded assets
│   └── src/
│       ├── main.jsx              # React root, global CSS, Google OAuth provider
│       ├── App.jsx               # SPA routes, shared navbar/footer/auth provider
│       ├── context/AuthContext.jsx
│       ├── utils/deliveryTrip.js  # Client-side simulated delivery trip state
│       ├── utils/reservationSlots.js # Shared fixed full-shift reservation helpers (lunch/dinner)
│       ├── components/           # Shared UI and admin subpanels
│       │   ├── ReservationFloorMap.jsx # Shared customer/admin/operator table status map
│       │   ├── AdminEmployees.jsx     # Admin employee CRUD and password reset
│       │   └── AdminTableAssignments.jsx # Admin Floor Ownership: tabbed Assignments/Audit console
│       ├── pages/                # Route-level screens, including DriverDashboard and KitchenDashboard
│       └── assets/style/         # Page/component CSS
└── server/
    ├── package.json              # Express/backend scripts and dependencies
    ├── server.js                 # Express setup and route mounting
    ├── schema.sql                # MySQL schema and seed data
    ├── config/db.js              # mysql2 pool
    ├── middleware/authMiddleware.js
    ├── routes/                   # Endpoint declarations and middleware, including tables and KDS
    ├── controllers/              # Request handling and SQL/business logic, including table availability and KDS
    ├── migrations/               # Feature SQL migrations, including reservations, delivery, and kitchen tickets
    └── .env                      # Local secrets/configuration; do not copy into docs
```

Generated `client/dist/` is a Vite build output, not the primary source of truth. `node_modules/`, package lockfiles, and generated build files are omitted from the source map above.

## Frontend structure and navigation

`client/src/main.jsx` mounts React with `React.StrictMode` and wraps the app in `GoogleOAuthProvider`, reading its OAuth client ID from `VITE_GOOGLE_CLIENT_ID` in the client Vite environment. `client/src/App.jsx` wraps the app in `AuthProvider` and `BrowserRouter`; customer routes redirect admin, driver, and kitchen users to their role-specific screens. Admin, driver, and kitchen sessions use role-specific navigation without the customer footer or global delivery notice. On mobile, Navbar's shared hamburger drawer is available to all roles; driver users have an Assigned Deliveries link to `/driver`, and kitchen users have active KDS and History links to `/kitchen` and `/kitchen/history`. Operator sessions have `end`-matched `/operator`, `/operator/availability` (`Availability`), and `/operator/reservations` (`Reservation`) links in both desktop and drawer navigation. The kitchen active link uses an end-matched React Router state, so it highlights on the dashboard but not on history. Drawer state closes on route changes, backdrop clicks, Escape, and desktop resizing. `AuthContext` reads cached user JSON defensively during initialization.

Current SPA routes:

| Path | Page | Purpose |
| --- | --- | --- |
| `/` | `Home` | Landing page and featured content |
| `/about` | `About` | Cafe/about information |
| `/favorites` | `Favorites` | Favorite menu items |
| `/menu` | `Menu` | Menu, cart, checkout, promotions, location/map interaction |
| `/contact` | `Contact` | Contact information and form |
| `/reservations` | `Reservations` | Availability lookup and reservation submission |
| `/admin` | `AdminMenu` | Admin dashboard and management panels |
| `/admin/operations`, `/admin/marketing`, `/admin/management` | `AdminMenu` | Admin section entry paths; Operations now covers Order Management only (Reservations were removed and moved to the operator console) |
| `/driver` | `DriverDashboard` | Driver-only assigned-delivery and earnings dashboard |
| `/kitchen` | `KitchenDashboard` | Kitchen-role read-only multi-column ticket wall (KDS); reachable by kitchen or admin roles; no Navbar link |
| `/kitchen/history` | `KitchenHistory` | Kitchen-only paginated delivered-order history, 20 orders per page |
| `/operator` | `OperatorDashboard` | Operator-only Takeout KOT, bill, payment, and closure workflow |
| `/operator/availability` | `OperatorAvailability` | Operator-only menu item availability controls (mark items available/sold out) |
| `/operator/reservations` | `OperatorReservations` | Operator-only reservation console: shift availability, shared floor map, walk-in booking, status updates, and takeover history (reuses the shared `AdminReservations` console against operator-authorized endpoints) |
| `/waiter` | `WaiterDashboard` | Waiter-only floor service: table ownership display, on-behalf ordering, table takeover |
| `/profile` | `Profile` | Profile, order/reservation history, account details |
| `/track/:orderId` | `OrderTracker` | Authenticated order status tracking |

There is no explicit catch-all route in the current `App.jsx`.

### Frontend context and persistence

- `AuthContext.jsx` exposes `{ user, token, login, logout, handleAuthFailure }`. It reads/writes `freshbite_user` and `freshbite_token` in `localStorage`, validates the cached JWT payload/expiry and cached user ID/role together, clears incomplete or expired auth, and clears auth on protected `401`/`403` responses.
- The menu/cart flow persists `freshbite_cart` in `localStorage`.
- Admin read-message IDs use `admin_read_msg_ids` in local storage.
- Delivery trip timing/arrival state uses `freshbite_delivery_trip_<orderId>` in local storage.
- Most API calls use the browser `fetch` API directly from pages/components. There is no centralized API client layer visible in the source.
- Polling and authentication views use `utils/readJsonResponse.js` to tolerate empty, malformed, or non-JSON failure bodies; server errors are read from `{ error }` when available, so a rate-limit response cannot itself trigger a JSON parsing exception.
- Protected calls generally attach `Authorization: Bearer ${token}` from `AuthContext`.
- Page-specific CSS is in `client/src/assets/style/`; global styles are in `App.css`.

### Notable frontend files

- `pages/Menu.jsx`: menu fetch, cart persistence, checkout/order creation, promotion validation, rush state, recommendations and map selection; unauthenticated dine-in checkout offers Continue as Guest or Log In / Sign Up, while delivery/takeout retains its sign-in prompt. Guest table reservations collect name/email and guest order rows have no user identity. Delivery checkout includes a distance-based fee and optional driver tip. Takeout confirmation requires Pay Online or Cash on Delivery and sends `payment_method` with `POST /api/orders`. `+Add to Order` adds or increments the dish directly in `freshbite_cart` and opens the responsive FreshBite-themed cart modal immediately; the modal shows stacked item cards with `- [qty] +` controls, decrementing to zero removes an item, and per-item `Customize / notes` controls. It retains quick-add extras, order type/coupon/totals, and the existing checkout footer. The modal uses an internal scroll region and responsive bottom-sheet behavior on small screens so checkout actions remain accessible at mobile and zoomed viewport sizes. The Recommended Items section uses a `recScrollRef` (pointing to the `.catalog-grid--horizontal` via `ProductGrid`'s `gridRef` prop) with Left/Right arrow buttons (`rec-nav-btn`) that smoothly scroll the container by one card width; the native horizontal scrollbar is hidden via CSS and arrow visibility is driven by `canScrollLeft`/`canScrollRight` state synced on scroll and resize events.
- `pages/AuthModal.jsx`: customer-only public registration, login, and Google login calls. Email/password submission preserves password text exactly as entered and displays JSON API errors. Google sign-in uses a fluid custom button with a static label and G SVG; it guards the returned access token and configured client ID before posting to `/api/auth/google`, and does not render the personalized iframe button or One Tap prompt. The server resolves its Google OAuth client ID at request time from trimmed `GOOGLE_CLIENT_ID`, falling back to trimmed `VITE_GOOGLE_CLIENT_ID`, after dotenv configuration has loaded.
- `pages/Reservations.jsx`: availability and customer reservation flow.
- `components/ReservationFloorMap.jsx`: shared responsive, reference-inspired Patio/Indoor/Bar layout used by customer booking, dine-in checkout, and admin reservations; bar entries render as single-seat spots and table colors/status come from table availability APIs.
- `utils/reservationSlots.js`: shared fixed full-shift reservation helpers and display formatting.
- `components/AdminReservations.jsx`: shared reservations console used by both admin (`AdminMenu`, endpoint base `/api/reservations/admin`) and operator (`/operator/reservations`, endpoint base `/api/reservations/operator`). It takes an optional `token`/`handleAuthFailure` prop plus an `endpointBase` (falling back to `AuthContext`), and is a date/shift floor map, reservation management, and scrollable walk-in modal with table-driven guest count. List view displays deterministic `Res-YYYY-MM-DD-NNN` labels, a Shift column, and `dd/mm/yyyy` dates while retaining raw IDs for keys and status actions; it also shows an `Assigned Waiter` column (`assigned_waiter_name`, fallback `Unassigned`) with a `Recent Table Handovers` disclosure from `takeover_history`, and the calendar party card shows the assigned waiter when present.
- `pages/Menu.jsx`: dine-in seating prompt; customers can link an existing table or pick and reserve a live-available table before placing the order.
- `pages/Profile.jsx`: user profile updates and order/reservation history. Protected order, reservation, and profile requests clear stale auth state on `401`/`403`. History labels use the shared `dailySequenceLabels` helper to assign three-digit sequences (001, 002, etc.) deterministically within each order creation day or reservation day; orders sort by creation time with raw order ID as the tie-breaker.
- `pages/OrderTracker.jsx`: polls authenticated order status every 5 seconds and reads the authenticated order history to show the tracked order's daily three-digit sequence in the Live Order Tracker label, using the same helper/sort as Profile. The raw route `orderId` remains in use for polling, OTP verification, and issue reporting. The page renders delivery route/trip UI, a connected successful-delivery stepper, and customer OTP verification during `awaiting_delivery_otp`. The tracker card uses text-only step/status elements (no icons); completed steps are green with a tick and no special animation, while `delivery_failed` keeps its red X state. Tagged customer issue reports are available only for seven days from order placement; the authenticated contact endpoint enforces the same window.
- `pages/DriverDashboard.jsx`: polls active assigned deliveries every five seconds and shows one unified paginated Deliveries History below the active list/empty state, using driver-protected `GET /api/orders/driver/history?page=N&limit=5&start_date=YYYY-MM-DD&end_date=YYYY-MM-DD`. Protected `401`/`403` responses clear stale auth state and stop polling. Its optional inclusive From/To calendar-date filters accept either bound independently and reset pagination; controls include First/Previous/Next/Last, an `X–Y of Z` range, and a clamped numeric page jump. Newest-first grouped cards show deterministic `ddmmyyyy-NNN` labels (with raw `order_id` retained only for internal keys/actions), statuses, customer/address, items, timestamp, fees, and tips. It displays prep/readiness badges, alerts drivers once when an assigned order transitions to Kitchen Ready, supports delivery OTPs and failure reports, and displays earnings analytics with a responsive SVG area chart, continuous zero-filled Daily/Weekly series, interactive fee-and-tip tooltips, two-decimal tabular currency KPI cards with subtle icons, and a Google Maps Routes driving overview.
- `pages/KitchenDashboard.jsx`: read-only wall-mounted KDS. Polls `/api/kds/orders` every five seconds (plus `visibilitychange`/`focus` refresh) and renders a responsive multi-column CSS-grid ticket wall under a non-interactive summary bar (Live dot, active-ticket count, average elapsed time). Ticket cards color-code by age/status (green fresh, amber warning, coral late) and show order type, table/zone or order reference/customer name, a `tabular-nums` elapsed timer, and `qty × title` items with indented notes; the wall and summary bar are `pointer-events: none`/`user-select: none`. There are no filters, Recall, bump, status, or availability controls. Takeout tickets appear only after KOT generation and disappear once the operator closes them ready. Protected `401`/`403` responses clear stale auth state through `handleAuthFailure`, which logs the session out and stops polling.
- `pages/KitchenHistory.jsx`: displays delivered orders chronologically, 20 orders per page; protected `401`/`403` responses clear stale auth state.
- `pages/OperatorDashboard.jsx`: polls `/api/operator/takeout-orders`, downloads structured `.txt` KOT/bill receipts from operator endpoints, confirms payment collection, and closes Takeout orders through `/api/operator/orders/:orderId/complete-payment`. Takeout cards show `Taken by: <taken_by_name>` (role suffix when applicable, fallback `Customer / Legacy`) and an `On behalf of <table_owner_waiter_name>` badge when `is_on_behalf`; dine-in rounds fall back to `placed_by_waiter_name`. KOT/bill/payment-closure behavior is unchanged.
- `pages/OperatorAvailability.jsx`: operator-only `/operator/availability` page. Loads public `/api/menu`, filters by item name/category, and toggles `is_available` through `PUT /api/menu/:id/availability` with the operator Bearer token; `401`/`403` responses clear stale auth state. The Operator Navbar offers `end`-matched `/operator`, `/operator/availability` (`Availability`), and `/operator/reservations` (`Reservation`) links in both desktop and drawer navigation.
- `pages/OperatorReservations.jsx`: operator-only `/operator/reservations` page. Reads `AuthContext` (`token`, `handleAuthFailure`) and renders the shared `AdminReservations` console with `endpointBase="/api/reservations/operator"`, so operators reuse the same booking reads, shift-filtered floor map, walk-in booking, status updates, `Res-YYYY-MM-DD-NNN` labels, `Assigned Waiter` column, and `Recent Table Handovers` disclosure against operator-authorized endpoints. Reservations are no longer part of `/admin/operations`.
- `pages/WaiterDashboard.jsx`: waiter-only `/waiter` floor service. Loads `scope=mine` and `scope=other` table lists (My Tables includes temporary takeovers), shows temporary takeovers with a blue outline and name-only previous-waiter badge, and supports **Untake Over** with an optional note. Per-round items support cancellation with an optional reason; cancelled rows remain visible with muted/struck styling and reason/actor names while subtotals refresh excluding them. Uses `AuthContext`, `readJsonResponse`, `handleAuthFailure`, and relative `/api` URLs.
- `pages/AdminMenu.jsx`: admin dashboard composition and menu/order/rush/contact-message management. Protected `401`/`403` responses clear stale auth state and return the page to the admin access gate. The overview Orders summary card specifically displays the count of active pending deliveries (orders in active/pending fulfillment stages, excluding terminal completed/delivered and delivery_failed orders). Order Management fetches 10 order groups per page, appends groups on scroll, and refreshes the first page every 10 seconds while retaining loaded older groups; each group is paged whole with its line items, unread failure state, driver, and address. Deleting a group removes it from local state after authenticated line-item DELETE requests succeed, adjusts pagination/unread counts, and refreshes the loaded page without a full reload; tombstones prevent overlapping polling responses from restoring it. Manual admin completion controls ('Mark as Complete' and 'Mark as Pending') are removed. Dine-in orders automatically transition to Ready upon kitchen readiness. Takeout labels follow `Order Placed` -> `Being Prepared` -> `Ready for Pick up` -> `Paid & Completed`; admin pickup actions are removed because operator payment closure owns completion. Order Management rows/expanded details show `Taken by: <taken_by_name>` (fallback `Customer / Legacy`) with an `On behalf` badge and `On behalf of <table_owner_waiter_name>` note when `is_on_behalf` is true; raw IDs stay internal keys/params. The Reservations tab/panel, its state, and its fetches were removed from Admin Operations (the console now lives at `/operator/reservations`); remaining tabs are Overview metrics, Order Management, Rush override, and the Mailtrap inbox.
- `components/AdminEmployees.jsx`: admin-only driver/kitchen/operator employee listing, create/edit/delete, and password reset.
- `components/AdminTableAssignments.jsx`: admin Floor Ownership console with grouped Assignment History pivots, date/shift/table filters, load-more pagination, expand/collapse controls, and filtered CSV export. `utils/assignmentHistoryGrouping.js` provides defensive normalization, grouping, and CSV escaping; `assignmentHistoryGrouping.test.js` covers helper edge cases using Node's test runner. Existing routes and auth behavior remain intact.
- `components/ProductCard.jsx`: product display and ratings/review interaction; expanded cards fetch five customer reviews per page, show verified-buyer badges, and gate review submission on sign-in and completed-item-order eligibility.
- `components/AdminPromotions.jsx`, `AdminReviews.jsx`, `AdminCRM.jsx`: admin feature panels; `AdminReservations.jsx` is shared (see above).
- `components/PromoAnnouncements.jsx`: public location-specific promotion announcements.

## Frontend/backend connection

`client/vite.config.js` runs the development frontend on port **5173** and proxies:

- `/api` → `http://localhost:5000`
- `/uploads` → `http://localhost:5000`

The UI therefore uses relative URLs such as `/api/menu`; Vite forwards them to Express during local development. Express itself listens on `process.env.PORT` or **5000**. It also serves `/assets` from `client/public/assets` and `/uploads` from `client/public/uploads`.

The Vite proxy is development-only. Check the deployment setup separately before assuming production uses the same origin/proxy behavior.

## Backend request lifecycle

`server/server.js` first imports `config/loadEnv.js`, which loads `server/.env` by a path relative to the server module before environment-sensitive feature modules initialize. The path is independent of the process working directory. Express middleware is configured in this order:

1. Compression.
2. CORS, JSON parsing (10 MB limit), and URL-encoded parsing.
3. A rate limiter for `/api/` (default 1,200 requests per IP per 15-minute window, configurable with `API_RATE_LIMIT_MAX`) with a JSON `{ error }` 429 response.
4. Static `/assets` and `/uploads` serving.
5. Feature routers mounted under `/api/...`.
6. A JSON 404 handler for unknown API paths and a final JSON error handler (including request-body parser errors).

Controllers typically validate/read `req` values, run parameterized SQL using the shared pool in `config/db.js`, and return JSON. Error handling is mostly local `try/catch` blocks returning status 500 and `{ error }`.

## API route map

All paths below are prefixed by `/api` in `server/server.js`.

| Area | Endpoint(s) | Access/behavior |
| --- | --- | --- |
| Auth | `POST /auth/register`, `/auth/login`, `/auth/google` | Public registration always creates a customer (`user`); passwords are validated as nonblank but preserved exactly for hashing/comparison; duplicate/invalid inputs return 400 `{ error }`, unexpected database failures return 500 `{ error }`; Google accepts a verified ID token or access token, checks the configured client ID/audience, creates new accounts as `user`, and returns user/token |
| Users | `GET /users/profile`, `PUT /users/profile` | JWT-authenticated profile read/update |
| Users/CRM | `GET /users/admin/segments` | Admin-only customer segmentation |
| Users/employee admin | `GET/POST /users/admin/employees`, `PUT/DELETE /users/admin/employees/:id` | Admin-only driver, kitchen, and operator employee CRUD; employee passwords are bcrypt-hashed and never returned |
| Users | `GET /users/recommendations` | JWT-authenticated menu recommendations |
| Menu | `GET /menu`, `GET /menu/favorites` | Public menu/favorites; menu includes aggregate rating data |
| Menu admin | `POST /menu`, `PUT /menu/:id`, `DELETE /menu/:id`, `PUT /menu/:id/favorite` | Admin-only; menu writes may upload an image |
| Menu availability | `PUT /menu/:id/availability` | Admin or operator role; toggles item availability |
| Orders | `POST /orders` | Public order creation with optional JWT identity; guest orders are stored without a user ID; Takeout accepts `payment_method` (`online` or `cod`, default `cod`) and initializes KOT/completion state; delivery orders go transactionally to the available driver with the lowest active workload, with oldest assignment breaking ties, or fail with 409 if no driver is available |
| Orders admin | `GET /orders?page=N&limit=10`, `PUT /orders/:id`, `DELETE /orders/:id` | Admin-only management; listing returns `{ orders, pagination, unreadFailureCount }` and pages whole order groups |
| Orders customer | `GET /orders/user`, `GET /orders/status/:orderId`, `POST /orders/:orderId/delivery-feedback` | JWT-authenticated history/status (`has_checkout_tip`, `has_delivery_feedback`) and post-delivery rating/tip submission via the `OrderTracker` modal (tips gated when checkout `tip_amount > 0`; `409` on duplicate; dismissed per order via `freshbite_delivery_rating_dismissed_<orderId>`) |
| Orders admin | `PUT /orders/:orderId/failure-read`, `PUT /orders/:orderId/picked-up` | Admin reads failed delivery notices or confirms an accepted, kitchen-ready driver pickup (Delivery); Takeout pickup closure is rejected and handled by the operator |
| Operator takeout | `GET /operator/takeout-orders`, `POST /operator/orders/:orderId/kot`, `POST /operator/orders/:orderId/bill`, `POST /operator/orders/:orderId/complete-payment` | Operator-only Takeout KOT/bill/payment closure workflow; `verifyOperator` enforces the operator role |
| Waiter floor service | `GET /waiter/tables?scope=mine\|other\|all`, `GET /waiter/tables/:tableId/orders`, `POST /waiter/tables/:tableId/orders`, `PUT /waiter/orders/items/:itemId/served`, `PUT /waiter/orders/items/:itemId/cancel`, `POST /waiter/tables/:tableId/request-bill`, `POST /waiter/tables/:tableId/takeover`, `POST /waiter/tables/:tableId/untakeover` | Waiter-only (`verifyWaiter`); canceled rows are excluded from KDS and active subtotals; historical order attribution is retained |
| Orders driver | `GET /orders/driver/assigned`, `GET /orders/driver/history?page=N&limit=5&start_date=YYYY-MM-DD&end_date=YYYY-MM-DD`, `POST /orders/driver/:orderId/delivery-otp`, `PUT /orders/driver/:orderId/status`, `GET /orders/driver/analytics` | Driver-only assignment and delivery workflow; history uses `verifyDriver`, distinct-order pagination and optional inclusive date bounds, returning `{ deliveries, pagination, summary }`; analytics adds daily/weekly per-bucket `fees` and `tips` while retaining existing fields |
| Orders driver | `GET/PUT /orders/driver/availability` | Driver-only; reads or updates the authenticated driver's availability |
| Orders customer | `POST /orders/:orderId/verify-delivery-otp` | JWT-authenticated order owner verifies the driver's 4-digit code to complete delivery |
| Kitchen display | `GET /kds/orders`, `GET /kds/history`, `PUT /kds/orders/:id/status`, `PUT /kds/orders/items/:itemId/bump` | Kitchen-role-protected; `GET /kds/orders` feeds the read-only client wall, while the two mutation routes remain implemented but unused by the UI and reject Takeout/Delivery/Dine-in with HTTP 400 |
| Kitchen delivered history | `GET /kds/delivered?page=N` | Kitchen role required; chronological pages of 20 delivered order groups |
| Tables | `GET /tables`, `GET /tables/availability?date=YYYY-MM-DD&shift=lunch` | Public table layout/capacity and status for the selected full shift (`lunch` or `dinner`) |
| Reservations | `GET /reservations/availability?date=...` | Public availability lookup |
| Reservations | `POST /reservations` | Optional JWT; guest reservations are allowed |
| Reservations customer | `GET /reservations/user`, `PUT /reservations/:id/cancel` | JWT-authenticated history; owner may cancel Pending or Confirmed reservations |
| Reservations admin | `GET /reservations/admin`, `POST /reservations/admin/walkin`, `PUT /reservations/admin/:id/status` | Admin-only operations; `GET` rows include `assigned_waiter_name` and a capped `takeover_history` |
| Reservations operator | `GET /reservations/operator`, `POST /reservations/operator/walkin`, `PUT /reservations/operator/:id/status` | Operator (or admin) role via a local guard combiner; reuses the admin reservation controller logic against operator-authorized endpoints and returns `401` (missing Bearer) / `403 { error }` for other roles |
| Reservations staff | `POST /reservations/:id/takeover` | Staff (admin/operator/waiter) via a local `verifyStaff` combiner; reassigns the booking's tables to the caller and writes the handover to `table_takeover_logs` |
| Ratings | `GET /ratings/item/:itemId?page=N&limit=5` | Public paginated item reviews; returns review summary and pagination metadata |
| Ratings | `GET /ratings/item/:itemId/eligibility` | JWT required; reports whether the caller has a completed order containing the item |
| Ratings | `POST /ratings/item/:itemId` | JWT and a completed order containing the item required; responses mark verified purchases |
| Ratings admin | `GET /ratings/admin?page=N&limit=10&status=all|active|flagged&search=text`, `PUT /ratings/admin/:id/moderate` | Admin-only paginated review moderation; listing returns `{ reviews, pagination }` |
| Promotions | `POST /promotions/validate` | Optional JWT; validates/quotes a promotion |
| Promotions | `GET /promotions/announcements?location=...` | Public announcements |
| Promotions admin | `GET/POST /promotions/admin`, `PUT/DELETE /promotions/admin/:id`, `PUT /promotions/admin/:id/active` | Admin-only; create/update supports uploaded image |
| Rush | `GET /rush` | Public rush status |
| Rush admin | `PUT /rush/override` | Admin-only override |
| Contact | `POST /contact` | Public contact form submission |
| Contact | `POST /contact/order-issue` | JWT-authenticated, order-owner-checked issue report accepted only within seven days of order placement and sent through the existing SMTP/Mailtrap contact infrastructure |
| Contact/admin | `GET /contact/mailtrap` | Admin-only Mailtrap inbox integration |

Implementation details and exact payload shapes belong in the relevant route/controller file; this table is a navigation aid, not a formal API specification.

Order history/status include customer-facing stages derived by `orderController.js`. Kitchen status (`pending`, `preparing`, `ready`) drives preparation stages. For Dine-in orders, marking tickets ready in KDS automatically transitions order status to Ready and records completion. For Takeout orders, creation stores online/COD payment state and initializes KOT at zero; KDS returns the ticket only after operator KOT generation. Marking a Takeout ticket ready sets `kitchen_status = 'ready'` without completing it. Operator payment closure sets `payment_status = 'paid'`, payment channel, bill/closure timestamps, and `completed = 1`, yielding `placed` -> `preparing` -> `ready` -> `completed`. Admin pickup confirmation rejects Takeout. For delivery, a driver accepts (`accepted`), the admin confirms pickup (`picked_up`) after the kitchen marks ready, then the driver generates an OTP. The assigned driver receives the plaintext OTP; the customer must verify it before the server sets `delivered`. OTPs are hash-stored, expire after five minutes, and can be regenerated; driver failure reporting clears any active OTP. Only `picked_up` maps to customer-facing `out_for_delivery`; `awaiting_otp` maps to `awaiting_delivery_otp`. The simulated trip and arrival notice are browser-local, not GPS/server location tracking. `delivery_failed` is a customer-visible terminal stage.

Delivery creation locks driver records and automatically assigns the first available driver in the same transaction; checkout receives HTTP 409 when all drivers are busy. Drivers report failed deliveries with one of three tags, and admins see an unread failure count until they open the failed order; the selected tag is shown in its expanded details. Customers can report an order issue from `/track/:orderId` using the tags `Order not delivered`, `Missing/destroyed one or more item`, or `Wrong order` within seven days of order placement; the authenticated endpoint verifies order ownership and age before sending a red-accented email through the existing contact mail transport.

Public sign-up and Google-created accounts use the customer role. Admins manage `driver` and `kitchen` accounts in Employee Management; the Add New Employee card on `/kitchen` navigates directly to `/admin/management?view=employees`. Employee CRUD routes are admin-only. Password hashes are not reversible, so employee lists show a masked secure-hash state and admins reset passwords through Edit. The existing `users.role` enum already supports these employee roles; this feature adds no database migration.

## Authentication and authorization

`server/middleware/authMiddleware.js` provides:

- `verifyToken`: reads a `Bearer` JWT, verifies it, and places decoded claims on `req.user`.
- `verifyAdmin`: checks the decoded role for `admin`.
- `verifyDriver`: checks the decoded role for `driver` on driver delivery and analytics endpoints.
- `verifyKitchen`: checks the decoded role for `kitchen` on KDS endpoints; the menu availability route also permits admin or operator roles.
- `optionalAuth`: verifies a token when present, but continues as guest when missing or invalid.

The JWT secret comes from `JWT_SECRET` with a development fallback defined in the middleware. Auth-related secrets and credentials must come from local environment configuration and should never be written into project notes. User passwords are handled with `bcryptjs`; Google sign-in is validated in `authController.js` using Google auth libraries.

## Database and persistence

`server/config/db.js` creates a MySQL connection pool. Configuration comes from `DB_HOST`, `DB_USER`, `DB_PASSWORD`, and `DB_NAME`; defaults include localhost, root, and `freshbite_db`. Pool capacity defaults to 20 connections and a queue of 100, with a 10-second connection timeout; `DB_CONNECTION_LIMIT`, `DB_QUEUE_LIMIT`, and `DB_CONNECT_TIMEOUT_MS` tune these values. The pool checks connectivity during startup and logs a connection error if unavailable.

`server/schema.sql` is the schema/seed source. Main feature data includes:

- users and authentication/profile details;
- menu items and favorites;
- orders and their line items/status data;
- reservations;
- ratings/reviews and moderation state;
- delivery ratings and post-delivery tips (`delivery_ratings`, separate from checkout `orders.tip_amount`);
- promotions and promotion redemptions;
- announcements;
- application settings such as rush override.

Promotion/rush related incremental SQL is under `server/migrations/`. Post-delivery ratings and tips are defined in `server/migrations/20261227_delivery_ratings_and_tips.sql` (`delivery_ratings`, keeping `orders.tip_amount` for checkout-time tips). Review the full schema and relevant migrations before changing table fields or writing queries; the SQL controllers rely on those names and relationships.

Reservation and dine-in table assignment use `tables`, legacy `reservations.table_id`, and `reservation_tables`; `orders.table_id` (plus the JSON `orders.table_ids` list) links dine-in order line items to tables. Existing databases need migrations through `20261223_reservation_shifts.sql` applied in date order, including the reservation-table and shift migrations. The base schema includes the OTP hash, expiry, attempt counter, and `awaiting_otp` state for fresh setup. Table numbers repeat across zones, so use numeric `table_id` for relationships and `zone`/`table_number` for display. Reservations use a fixed `shift_code` (`lunch`/`dinner`) with derived start/end times, keeping legacy `time_slot`/`start_time`/`end_time` columns for compatibility; `Seated` reservations appear as Occupied on the table map, Pending/Confirmed reservations appear as Booked, and Cancelled/Completed reservations release the tables. Orders also track driver assignment/outcomes, customer OTP verification, and kitchen status/item cooked state; menu items include `is_available` for sold-out controls.

## Upload and static image flow

- Menu images are uploaded with Multer by `menuRoutes.js` into `client/public/assets/images`; stored DB values are relative paths such as `assets/images/<filename>`.
- Promotion imagery is uploaded into `client/public/uploads/promos`; promotion routes limit accepted extensions/MIME types and cap file size at 5 MB.
- Express exposes static roots under `/assets` and `/uploads`.
- Menu update/delete logic may remove image files from disk. Inspect controller behavior before changing file lifecycle.

## Scripts and local development

Commands from the relevant directory:

- Frontend: `npm run dev` in `client/`; `npm run build`; `npm run preview`.
- Backend: `npm run dev` in `server/` (nodemon); `npm start`.
- The root package also has server-like `start`/`dev` scripts. Prefer the package belonging to the app being worked on.

The app requires a configured MySQL database and local server environment variables. A `server/.env` exists in this checkout; do not expose its values in chat, documentation, logs, or commits. The repository README is currently very short and focuses on the homepage, so source code and schema are the more complete references.

## Useful starting points for common changes

- Change page layout/interaction: `client/src/pages/` and corresponding `client/src/assets/style/` files.
- Change shared header/footer/product UI: `client/src/components/`.
- Change SPA route: `client/src/App.jsx`.
- Change login/session behavior: `client/src/context/AuthContext.jsx`, `client/src/pages/AuthModal.jsx`, `server/controllers/authController.js`, and auth middleware.
- Change endpoint shape/access: matching `server/routes/*Routes.js` and `server/controllers/*Controller.js`.
- Change MySQL behavior/schema: controller SQL, `server/schema.sql`, and any applicable migration.
- Change Vite development connectivity: `client/vite.config.js`; change Express mounts/middleware/static serving: `server/server.js`.

## Handoff prompt for a new chat
   
> Read `PROJECT_CONTEXT.md` for the overall architecture, then read `CLIENT_CONTEXT.md` or `BACKEND_CONTEXT.md` based on the task. Preserve the existing frontend/backend API, auth, payload, and asset-path contracts; inspect relevant source files before changing behavior.

## Multi-table reservations (2026-11)
Reservations may select multiple table IDs across Patio, Indoor, and Bar. The floor map toggles only Free tables for customer and admin walk-in selection; the admin status map remains read-only. Customer booking, walk-in, and Menu dine-in reservation requests send table_ids: number[]; legacy table_id remains the primary/first assigned table for existing reads. Selected labels include zone and table number. Guest count is capped at the sum of selected capacities and clamped after deselection/blur. Reservation records persist table links in reservation_tables; dine-in order lines also retain legacy table_id, table_number, and table_zone fields and store the full ID list in orders.table_ids.

## Fixed full-shift reservations (2026-12)
Reservation records retain `reservation_date`, legacy `time_slot`, legacy primary `table_id`, and `reservation_tables`, and add a nullable `shift_code` ENUM(`lunch`, `dinner`) with derived `start_time`/`end_time`. Migration `20261223_reservation_shifts.sql` adds the column plus a `(reservation_date, shift_code, status)` index and backfills existing rows: times before 16:00 become `lunch` (`[11:00:00, 16:00:00)`, `time_slot='11:00'`), otherwise `dinner` (`[19:00:00, 23:00:00)`, `time_slot='19:00'`). Requests send `shift` (`lunch`/`dinner`; legacy `time_slot` is still accepted and mapped) together with multi-table `table_ids`, and no longer send `duration_hours`. Availability, booking, and walk-in routes compare the selected shift via the shared `SHIFT_OVERLAP_SQL` predicate and lock selected table rows by ascending ID before capacity and overlap validation. User/admin history retains legacy fields and adds the shift code/label. Invalid shifts return 400 `{ error }`; table conflicts return 409 `{ error }`.

## Order checkout confirmation
`Menu.jsx` retains the dine-in guest-versus-sign-in choice and uses the same `/api/orders` contract. On success, authenticated orders show the `success-modal` with Track Order and Continue Ordering. Guest dine-in orders clear the cart and append inline receipts to the `freshbite_guest_order_confirmations` sessionStorage list. Receipts include a reference, sequence/time, table details when present, line items, and total; they survive reloads in the current tab, can be cleared manually, and expire with the browser session. Guest receipts do not link to `/track/:orderId`, whose status API requires an authenticated owner token.

## Waiter table takeover and order attribution (2026-12)
Migration `20261223_waiter_table_takeover_and_attribution.sql` adds the `waiter` role, the `table_takeover_logs` audit table, an owner column on `reservations`/`tables` (`assigned_waiter_id`), and per-order attribution columns on `orders` (`taken_by_user_id`, `table_owner_waiter_id`). Follow it with `20261224_waiter_temp_takeover_and_item_cancel.sql`, which adds `tables.is_temp_takeover`, `tables.temp_previous_waiter_id`, and `orders.is_cancelled`, `cancelled_at`, `cancelled_by_user_id`, `cancel_reason` plus supporting indexes/FKs. Waiter user-reference columns use `VARCHAR(50)` to match `users.id`; display names are JOIN-derived. Both depend on the `20261218_*` waiter migrations; two capabilities coexist:

- **Take order on behalf** (`POST /waiter/tables/:tableId/orders` and the existing order-on-behalf flow) creates an order attributed to the caller (`taken_by_*` = caller; `is_on_behalf = true` when the table is owned by another waiter) and never reassigns `tables.assigned_waiter_id`. Customer/guest `POST /api/orders` orders are not staff-attributed and keep `taken_by_user_id`/`table_owner_waiter_id` NULL (rendered as `Customer / Legacy`).
- **Table takeover** (`POST /api/reservations/:id/takeover`, staff-only via a local `verifyStaff` combiner; body `{ note?, override?, force? }`) reassigns the booking's tables to the caller, writes a handover row to `table_takeover_logs`, and returns `{ success, message, takeover, reservation }`. History orders keep their original `taken_by_*`, so attribution is per-order.

Waiter scope `other` returns unassigned tables and tables assigned to another waiter; scope `mine` includes permanent and temporary ownership. Waiter takeover sets `is_temp_takeover` and stores the previous owner. `POST /api/waiter/tables/:tableId/untakeover` restores that owner (including linked active reservations), audits the release, and returns `409 { error }` unless the caller currently owns a temporary takeover. `PUT /api/waiter/orders/items/:itemId/cancel` checks table ownership, rejects served/completed/already-cancelled rows, and records cancellation fields without rewriting `taken_by_user_id` or `table_owner_waiter_id`. Cancelled rows remain in waiter history, but are excluded from `/api/kds/orders`, waiter bill eligibility and subtotals, and operator dine-in summaries, bill generation, and session close totals.

Read endpoints expose `taken_by_name`, `taken_by_role`, `table_owner_waiter_name`, and `is_on_behalf` (`GET /orders` admin rows, operator takeout orders, waiter table orders); `GET /reservations/admin` rows add `assigned_waiter_name` and a capped `takeover_history`. The client surfaces these without raw MySQL IDs: the waiter floor map/detail (`/waiter`) shows the owning waiter and the two side-by-side actions, per-round cards show `Taken by:`/on-behalf badges, operator and admin order views show `Taken by:`, and admin reservations show an `Assigned Waiter` column with takeover history. Legacy/absent-field fallbacks are `Customer / Legacy`, `another waiter`, `Assigned`/`Unassigned`, and `Waiter`. New styling is external modular CSS (`waiter.css`, `operator.css`, `menu.css`, `reservations.css`, `reservationFloorMap.css`).
Reservation minimum-seat responses include `code: 'BELOW_MIN_SEATS'`, `min_guests_required`, `below_minimum_table_ids`, per-table `table_minimum_shortfalls`, and `recommended_table_ids` alongside `{ error }`. Minimum guests are 1 for capacities up to 3, 2 for 4–5, 4 for 6–7, and 5 for 8+; multi-table bookings use greedy allocation in ascending table ID order.
