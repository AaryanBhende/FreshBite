# FreshBite Frontend Architecture and API Contract

This guide describes the current React client and its connection to the FreshBite backend. It is intended as a handoff for future UI and data-fetching work. Source code is authoritative if this guide and implementation diverge.

## Client stack

- React 19 with JSX and JavaScript; no TypeScript source/configuration is present.
- Vite 6 for local development and production builds.
- React Router 7 using browser-history SPA routing.
- Native browser `fetch` calls made directly in pages/components; no shared API client or state library is present.
- Styles are predominantly component/page CSS under `client/src/assets/style/`.
- Maps use Google Maps through `@react-google-maps/api`, configured with `VITE_GOOGLE_MAPS_API_KEY`. Google OAuth is provided through `@react-oauth/google`.

## Source layout

```text
client/
├── vite.config.js
├── index.html
└── src/
    ├── main.jsx
    ├── App.jsx
    ├── context/AuthContext.jsx
    ├── utils/deliveryTrip.js
    ├── utils/reservationSlots.js       # Shared fixed full-shift reservation helpers (lunch/dinner)
    ├── pages/
    │   ├── Home.jsx
    │   ├── About.jsx
    │   ├── Menu.jsx
    │   ├── Favorites.jsx
    │   ├── Contact.jsx
    │   ├── Reservations.jsx
    │   ├── AuthModal.jsx
    │   ├── Profile.jsx
    │   ├── OrderTracker.jsx
    │   ├── DriverDashboard.jsx        # Driver-only assigned delivery workflow
    │   ├── KitchenDashboard.jsx       # Read-only multi-column kitchen ticket wall (KDS)
    │   ├── OperatorDashboard.jsx      # Operator-only Takeout KOT/bill/payment closure
    │   ├── OperatorAvailability.jsx   # Operator-only menu item availability controls
    │   ├── OperatorReservations.jsx   # Operator-only reservation console (reuses the shared AdminReservations console)
    │   ├── WaiterDashboard.jsx        # Waiter-only floor service: table detail, takeover, on-behalf ordering
    │   └── AdminMenu.jsx
    ├── components/AdminEmployees.jsx  # Admin employee CRUD and password reset
    ├── components/
    │   ├── ReservationFloorMap.jsx     # Shared customer/admin/operator table map
    │   ├── Navbar.jsx, Footer.jsx, Hero.jsx
    │   ├── GlobalDeliveryNotification.jsx
    │   ├── ProductGrid.jsx, ProductCard.jsx
    │   ├── ContactForm.jsx, PromoAnnouncements.jsx
    │   ├── AdminCRM.jsx, AdminPromotions.jsx, AdminReviews.jsx
    │   ├── AdminReservations.jsx       # Shared reservations console (endpoint-base driven; rendered by /operator/reservations)
    │   └── AdminTableAssignments.jsx   # Admin Floor Ownership: tabbed Assignments/Audit console
    └── assets/style/
        ├── kitchen.css
        ├── operator.css
        ├── reservations.css
        ├── reservationFloorMap.css
        └── tableAssignments.css
```

`client/dist/` is generated Vite output and should not be treated as editable source.

## App bootstrap and routing

`src/main.jsx` mounts the React root under `React.StrictMode` and `GoogleOAuthProvider`, imports the global `App.css`, and renders `App`.

`src/App.jsx` nests `AuthProvider` and `BrowserRouter`. Customer routes redirect admins to `/admin`, drivers to `/driver`, and kitchen staff to `/kitchen`; each role dashboard is role-gated. Admin, driver, and kitchen sessions get role-specific navigation and omit the customer footer and global delivery notice. The kitchen Navbar is a read-only monitor: its brand renders as a non-interactive `span`, the `Kitchen · N active` badge is a plain (non-clickable) list item, and there are no `/kitchen` or History links; only **Log Out** is interactive (reachable by opening the mobile drawer). `AuthContext` initializes the cached user defensively so malformed `freshbite_user` JSON does not break app startup. Current routes:

| Path | Screen | Main purpose |
| --- | --- | --- |
| `/` | `Home` | Homepage/featured content |
| `/about` | `About` | Cafe story and information |
| `/menu` | `Menu` | Browse/filter items, cart, location, promotions, checkout |
| `/favorites` | `Favorites` | Browse favorite menu items |
| `/contact` | `Contact` | Contact details and form |
| `/reservations` | `Reservations` | Shift availability and reservation form |
| `/profile` | `Profile` | Profile, order and reservation history, account/cart utilities |
| `/track/:orderId` | `OrderTracker` | Order status tracker for signed-in user |
| `/admin` | `AdminMenu` | Admin menu, order and management dashboard |
| `/admin/operations`, `/admin/marketing`, `/admin/management` | `AdminMenu` | Admin section entry paths, including Employee Management under Management (`/admin/management?view=employees`) |
| `/driver` | `DriverDashboard` | Driver-only assigned deliveries |
| `/kitchen` | `KitchenDashboard` | Kitchen-role read-only multi-column ticket wall (KDS); reachable by the kitchen or admin roles; no Navbar link or highlight |
| `/kitchen/history` | `KitchenHistory` | Kitchen-only chronological delivered-order history, 20 orders per page |
| `/operator` | `OperatorDashboard` | Operator-only Takeout KOT/bill/payment closure workflow |
| `/operator/availability` | `OperatorAvailability` | Operator-only menu availability controls (mark items available/sold out) |
| `/operator/reservations` | `OperatorReservations` | Operator-only reservation console: shift availability, shared floor map, walk-in booking, status updates, and takeover history |
| `/waiter` | `WaiterDashboard` | Waiter-only floor service: assigned/unassigned tables, per-round attribution, table takeover, on-behalf ordering |

No explicit fallback route is currently defined. Screen transitions should use React Router navigation/links rather than full page reloads unless an external destination is intended.

## Local state and persistence

API polling and authentication requests use `utils/readJsonResponse.js` to handle empty or non-JSON response bodies safely. Error responses continue to use the `{ error }` object when supplied by the server.

The server's per-IP API limiter defaults to 1,200 requests per 15 minutes (`API_RATE_LIMIT_MAX`); its `429` response is JSON `{ error }`, which polling views can display without a parse exception.

### Shared auth context

`src/context/AuthContext.jsx` exposes `{ user, token, login, logout, handleAuthFailure }`.

- Token and user are initialized together from `localStorage.freshbite_token` and `localStorage.freshbite_user`.
- Cached auth is cleared when either entry is missing/malformed, the JWT payload is malformed/expired, or the payload does not match the cached user ID/role.
- `login(user, token)` updates context and writes both storage entries.
- `logout()` clears both entries and context.
- `handleAuthFailure(response)` clears auth state when a protected request returns `401` or `403`, so stale/expired tokens cannot remain active across protected screens.

The bearer token is available to protected fetches through `useContext(AuthContext)`. Do not invent a second token key or trust a client-submitted user ID as authorization.

### Other browser storage keys

| Key | Current purpose | Main usage |
| --- | --- | --- |
| `freshbite_user` | Cached logged-in user JSON | `AuthContext` |
| `freshbite_token` | JWT bearer token | `AuthContext` |
| `freshbite_cart` | Menu cart JSON | `Menu`, with related cart helpers in `Profile` |
| `freshbite_guest_order_confirmations` | Guest order receipts for the current tab session | `Menu` via `sessionStorage`; dismissing confirmations clears the list |
| `admin_read_msg_ids` | IDs of Mailtrap messages marked read by admin UI | `Navbar`, `AdminMenu` |
| `freshbite_delivery_trip_<orderId>` | Client-side trip start/arrival state | `utils/deliveryTrip.js`, `OrderTracker`, `GlobalDeliveryNotification` |

Treat stored JSON as untrusted/stale input and handle parse errors defensively when changing persistence. UI-only state (modal visibility, filters, loading states, feedback) otherwise lives in component `useState`.

## Network proxy and fetch conventions

`vite.config.js` configures the development server on port **5173** and proxies:

- `/api` to `http://localhost:5000`
- `/uploads` to `http://localhost:5000`

For FreshBite backend calls, continue using relative URLs such as `/api/menu`; do not hard-code `localhost:5000` in components. The app uses native `fetch` directly in the calling page/component and typically checks `response.ok`, parses JSON, and displays `data.error` on failure.

### Request headers and payloads

- JSON request bodies should use `headers: { 'Content-Type': 'application/json' }` and `body: JSON.stringify(payload)`.
- Protected routes should include `Authorization: Bearer ${token}` from `AuthContext`.
- Optional-auth flows (for example reservations) add the Bearer header only when a token exists.
- For Multer image requests, send `FormData` with the expected field `image`; do not manually set `Content-Type` because the browser must add the multipart boundary. Existing admin menu/promotion flows are the relevant integration points.
- GET requests usually do not need a Content-Type header. Keep their method/path/auth behavior aligned with the corresponding Express route.
- On failed responses, backend contract is JSON `{ error: "message" }`; parse and present that error rather than assuming every response succeeds.

There is an intentional third-party request in `Menu.jsx` for address geocoding through the OpenStreetMap Nominatim endpoint. The relative-URL convention applies to FreshBite backend API calls; preserve that external geocoder behavior unless replacing it deliberately.

Google Maps is used by the menu location picker, Contact map, and delivery tracker. Maps show loading/error states when the API script is unavailable. The tracker requests the Google Maps `routes` library to calculate a driving path.

Delivery assignment and outcome are server-backed: order creation automatically assigns an available driver in its transaction (or returns 409 when all drivers are busy), then the driver accepts and the admin confirms pickup before delivery proceeds. After pickup, the driver generates a four-digit OTP and shares it with the customer; the customer verifies it in the tracker before the order becomes delivered. The code expires after five minutes, can be regenerated by the driver, and is stored server-side as a hash. Failed delivery clears any active code. Admin pickup confirmation moves customer tracking to `out_for_delivery`; code generation moves it to `awaiting_delivery_otp`. The tracker normally shows the connected five-stage delivery path; when the backend reports `delivery_failed`, the final Delivered position is replaced by a red X Delivery Failed node. Driver failure reports include a fixed tag and optional explanatory text; the admin sees both in expanded failed orders. The moving marker and arrival notice remain simulated in the frontend, not GPS or a live driver location.

## Page/component responsibilities and backend dependencies

| UI module | Responsibilities and important network behavior |
| --- | --- |
| `pages/Menu.jsx` | Fetches `/api/menu`, `/api/orders`, `/api/rush`; fetches `/api/users/recommendations` with Bearer JWT; validates promotions with JSON POST; creates orders with JSON POST (delivery checkout is assigned a driver by the backend, which returns 409 if none are available); persists cart; geocodes delivery address externally; renders Google Map location selection. `+Add to Order` adds or increments the dish directly in `freshbite_cart` and opens the FreshBite-themed responsive cart modal immediately. The modal shows stacked item cards with `- [qty] +` controls; decrementing from quantity one removes the item, and each row exposes inline `Customize / notes` controls. It includes a horizontal quick-add extras strip, order type and delivery/table details, coupon entry, itemized totals, and a sticky place-order footer. It uses internal scrolling and mobile bottom-sheet behavior to keep controls reachable at narrow and zoomed viewport sizes. Takeout confirmation requires choosing Pay Online or Cash on Delivery and includes `payment_method` in `POST /api/orders`; existing Dine-in, Delivery, guest/auth, cart, promotion, and reservation behavior remains intact. Dine-in checkout prompts unauthenticated customers to continue as guest or log in/sign up; guest table reservations collect name/email, and guest order rows omit user identity. Signed-in dine-in checkout and delivery/takeout authentication behavior remain in place. Dine-in checkout prompts for an existing table or opens the shared live availability map. A selected reservation includes date, serving shift (lunch/dinner), and guest count, creates a reservation on order submission, and sends table ID/display details with order items. Delivery checkout offers 0%, 10%, or 20% tip choices and displays the distance-based delivery fee. If order creation fails, it attempts to cancel the new reservation when the caller is authenticated. The Recommended Items horizontal strip hides its native scrollbar and exposes Left (`‹`) and Right (`›`) arrow buttons; `recScrollRef` is forwarded to `ProductGrid` via the `gridRef` prop so it points directly to the `.catalog-grid--horizontal` element; `canScrollLeft`/`canScrollRight` state is updated on `scroll` and `resize` events to show/hide buttons. |
| `pages/OperatorDashboard.jsx` | Operator-only `/operator` page. Polls `/api/operator/takeout-orders` every ten seconds, displays active Takeout groups, KOT/kitchen/payment/bill state, and item totals. `POST /api/operator/orders/:orderId/kot` downloads a formatted `.txt` KOT; `POST /api/operator/orders/:orderId/bill` downloads a formatted `.txt` bill. `POST /api/operator/orders/:orderId/complete-payment` accepts `{ payment_channel, confirmed: true }`, with online-selected orders using `online` and COD orders choosing Cash/Card/Digital. Takeout cards show `Taken by: <taken_by_name>` (with a `(role)` suffix when the actor is not a waiter, falling back to `Customer / Legacy` when null) and a compact `On behalf of <table_owner_waiter_name>` badge when `is_on_behalf` is true; dine-in session rounds display `Taken by: <taken_by_name \|\| placed_by_waiter_name>` because those rounds omit `taken_by_*`. Protected responses use `readJsonResponse` and `handleAuthFailure`; KOT, bill download, and payment-closure handlers are unchanged. |
| `pages/OperatorAvailability.jsx` | Operator-only `/operator/availability` page. Fetches public `/api/menu` through `readJsonResponse` and toggles `menu_items.is_available` with `PUT /api/menu/:id/availability` sent with `Authorization: Bearer <token>`; `401`/`403` responses flow through `handleAuthFailure`. Renders a search/category filter over item `title`/`category`, shows loading, empty, error, and success feedback, and keeps KOT/bill/payment logic out of this page. |
| `pages/OperatorReservations.jsx` | Operator-only `/operator/reservations` page. Reads `AuthContext` (`token`, `handleAuthFailure`) and renders the shared `AdminReservations` console with `endpointBase="/api/reservations/operator"`, so operators reuse the same booking reads, shift-filtered floor map, walk-in booking, status updates, `Res-YYYY-MM-DD-NNN` labels, `Assigned Waiter` column, and `Recent Table Handovers` disclosure against operator-authorized endpoints. |
| `pages/WaiterDashboard.jsx` | Waiter-only `/waiter` page. Loads `GET /api/waiter/tables?scope=mine\|all` and `GET /api/waiter/tables/:tableId/orders`, showing each active/occupied table's owning waiter by name (`assigned_waiter_name`) with no raw MySQL IDs in labels. For a table owned by another waiter it exposes two distinct actions side by side: **Take Over Table** (POSTs `/api/reservations/:reservationId/takeover` with an optional handover note, refreshes the table list and detail, and surfaces 400/409 `{ error }` cleanly) and **Take Order (On Behalf)** (opens the existing order builder without reassigning the table). Per-round cards show `Taken by: <taken_by_name>` (falling back to `Customer / Legacy`) plus an `On behalf of <table_owner_waiter_name>` badge when `is_on_behalf` is true. The table detail exposes a `Recent Table Handovers` disclosure built from the `takeover_history` array. |
| `pages/AuthModal.jsx` | Submits email/password to `/api/auth/register` or `/api/auth/login`, preserves password text exactly as entered, parses JSON errors through `readJsonResponse`, guards concurrent submissions, and calls context `login(data.user, data.token)` on success. Public registration creates customer accounts only. Google sign-in uses a fluid custom static-label button and `useGoogleLogin`, guards for a returned access token and configured client ID, posts to `/api/auth/google`, and shows loading/error states without One Tap. |
| `pages/Reservations.jsx` | Requires sign-in in the customer UI, loads per-shift `/api/reservations/availability?date=...` (reads `data.shifts`) and `/api/tables/availability?date=...&shift=lunch|dinner`, and POSTs a reservation with `shift` (plus `table_ids`); uses the shared map and caps party size at combined table capacity. The confirmation card shows Date & Shift only — it does not print the raw MySQL reservation ID. The API itself still supports guest reservations through `optionalAuth`. |
| `pages/Profile.jsx` | Uses authenticated profile, order-history, and reservation-history APIs; updates profile; filters customer orders by `created_at` month/year and reservations by `reservation_date` month/year in the client, with dynamic year choices, clear controls, matching counts, and filtered empty states. Protected responses with `401`/`403` invoke shared auth failure handling to clear stale auth state and return to the sign-in gate. Order and reservation labels use the shared `dailySequenceLabels` helper to assign three-digit sequences within each calendar day, sorted by creation time and then raw order ID for tied order timestamps; IDs remain internal to links and actions. Reservation cards render a serving-shift description (`formatShiftDescription`, with a legacy time-range fallback) rather than raw IDs or hourly slots. |
| `pages/OrderTracker.jsx` | Calls `/api/orders/status/:orderId` with Bearer token and polls every 5 seconds while signed in; separately reads `/api/orders/user` with Bearer token to show the tracked order's deterministic daily three-digit sequence using the same helper/sort as Profile, while retaining the raw route `orderId` for polling, OTP verification, and issue reports. The customer enters the driver's four-digit code at `awaiting_delivery_otp`, submitting `{ otp }` to `POST /api/orders/:orderId/verify-delivery-otp`. The `.tracker-card` has no icons across its status, stepper, item, or map markers. Completed steps render green with a tick and no special animation; `delivery_failed` retains a red X state. Takeout order stages are `placed` -> `preparing` -> `ready` -> `completed`, with labels `Order Placed`, `Being Prepared`, `Ready for Pick up`, and `Paid & Completed`; only operator payment closure sets `completed`, so the tracker no longer relies on admin pickup confirmation. Order issue reporting is shown only when a valid `created_at` is less than seven days old; the API enforces the same window. |
| `pages/DriverDashboard.jsx` | Polls `/api/orders/driver/assigned` every five seconds and displays each delivery's kitchen state. Protected `401`/`403` responses clear stale auth state through `AuthContext`, so polling stops and the role route redirects cleanly. It shows a dismissible, focusable notification when an assigned/accepted order first transitions to `kitchen_status: ready`, without repeating it on later polls; admin pickup confirmation remains required before the driver can start the OTP flow. After pickup, “Mark as Delivered” calls `POST /api/orders/driver/:orderId/delivery-otp`, displays the returned one-time code and five-minute expiry, and supports regeneration. Failure reporting remains available while en route and cancels the active code. The Deliveries view preserves active assignments and the existing empty state, then shows one unified Deliveries History list through driver-protected `GET /api/orders/driver/history?page=N&limit=5&start_date=YYYY-MM-DD&end_date=YYYY-MM-DD`. Optional From/To dates are inclusive and independently optional; an invalid/reversed range shows validation feedback. The list has First/Previous/Next/Last controls, an `X–Y of Z` range, and a clamped numeric page jump. Delivery history cards display deterministic `ddmmyyyy-NNN` labels, using the driver's chronological daily sequence and raw `order_id` only for internal keys/actions. History refreshes while visible and after driver status/OTP actions. Analytics renders responsive SVG daily/weekly area charts with continuous zero-filled 7-day/8-week windows, keyboard/hover/tap point tooltips containing period, earnings, fees, tips, and delivery count, plus two-decimal tabular-figure KPI currency and subtle KPI badge icons. |
| `pages/KitchenDashboard.jsx` | Read-only wall-mounted KDS. Polls `/api/kds/orders` every five seconds (plus refresh on `visibilitychange`/`focus`) and renders a responsive multi-column CSS-grid ticket wall under a non-interactive summary bar (Live dot, active-ticket count, average elapsed time). Ticket cards color-code by age/status (`fresh` green, `warning` amber, `late` coral) and show order type, table/zone or order reference/customer name, a `tabular-nums` elapsed timer, and `qty × title` line items with indented notes. The wall and summary bar use `pointer-events: none`/`user-select: none`; there are no filters, Recall, bump, status, or availability controls. Takeout tickets appear only after KOT generation and disappear once the operator closes them ready; loading, empty, and error states are read-only. Protected `401`/`403` responses clear stale auth state through `handleAuthFailure`, which logs the session out so the poll effect re-runs with no role and stops polling. |
| `pages/KitchenHistory.jsx` | Fetches `/api/kds/delivered?page=N` and displays delivered order groups 20 at a time with Previous/Next controls. Protected `401`/`403` responses clear stale auth state and redirect through the role route. |
| `components/GlobalDeliveryNotification.jsx` | Rendered for customer sessions; polls `/api/orders/user` every 10 seconds while authenticated, listens for arrival events and cross-tab storage updates, then links to the tracker. |
| `utils/deliveryTrip.js` | Persists simulated trip timing and arrival-notified state per order in localStorage and dispatches a same-tab custom event. |
| `pages/Favorites.jsx` | Fetches `/api/menu/favorites`. |
| `pages/AdminMenu.jsx` | Admin dashboard; menu CRUD/image uploads, orders, rush override, and Mailtrap inbox. Protected `401`/`403` responses clear stale auth state and return the page to the admin access gate. The overview Orders summary card displays the count of active pending deliveries (filtering `groupedOrders` for active/pending delivery fulfillment and excluding terminal completed/delivered or failed `delivery_failed` orders). Order Management requests `/api/orders?page=N&limit=10`, appends complete order groups at an IntersectionObserver sentinel, and polls page 1 every 10 seconds while retaining older loaded groups. Manual completion action buttons ('Mark as Complete' and 'Mark as Pending') are removed; Dine-in orders automatically reflect 'Ready' status upon kitchen readiness. Takeout labels follow `Order Placed` -> `Being Prepared` -> `Ready for Pick up` -> `Paid & Completed`, and the admin no longer exposes a Takeout pickup action because operator payment closure owns completion. It shows driver pickup and awaiting-customer-OTP delivery states, plus unread failed-delivery count/tags and marks a failure read when its row is opened. Order Management rows and expanded details show `Taken by`, preferring the latest waiter who marked an item served, then staff attribution or placed-by waiter fallback; an `On behalf` note remains available when applicable. Raw IDs remain internal React keys/API parameters while the UI renders names and display sequences. |
| `components/AdminEmployees.jsx` | Admin-only Driver, Kitchen Staff, and Operator listings with create/edit/delete controls and an add form. Passwords remain bcrypt-hashed and are never returned; the list displays masked status and admins can reset a password in Edit. |
| `components/AdminTableAssignments.jsx` | Admin Floor Ownership console. Assignment History supports grouped By Waiter/Table/Date/Shift pivots, date/shift/table filters, reassignment-only filtering, paged load-more, group expand/collapse, and filtered CSV export. `utils/assignmentHistoryGrouping.js` normalizes defensively, prefers server metadata, and supplies CSV escaping/formula guards. Existing auth handling is retained. Layout lives in `assets/style/tableAssignments.css`; pure helper cases are covered by `assignmentHistoryGrouping.test.js` with Node's test runner. |
| `components/ProductCard.jsx` | Loads five item reviews at a time when expanded, appending the next page with an IntersectionObserver rooted in the scrollable review list. Keeps the item rating summary current, shows Verified Buyer badges, and only exposes the review form to signed-in users with a completed order for that item. Other users see a sign-in or eligibility message. Unavailable items display an unavailable state and cannot be added or expanded. |
| `components/ProductGrid.jsx` | Renders menu cards and keeps the expanded card synchronized with menu availability updates. |
| `components/PromoAnnouncements.jsx` | Public announcement fetch by display location. |
| `components/AdminPromotions.jsx` | Promotion CRUD/activation and image upload. |
| `components/AdminReservations.jsx` | Shared reservations console (endpoint-base driven; rendered by `AdminMenu` against `/api/reservations/admin` and by `pages/OperatorReservations.jsx` against `/api/reservations/operator`). Takes an optional `token` and `handleAuthFailure` prop plus an `endpointBase`, falling back to `AuthContext`, and short-circuits protected responses through `handleAuthFailure` (401/403) while reading bodies with `readJsonResponse`. Provides reservations listing/status updates, live shared floor map, and walk-in creation. Requests shift-filtered table availability (`&shift=lunch|dinner`) and groups/list-labels records by shift code (`lunch`/`dinner`/unassigned), showing a Shift column via `formatShiftDescription`. The list view labels bookings as `Res-YYYY-MM-DD-NNN`, sequenced deterministically by date, start time, and raw reservation ID within loaded/filtered records; invalid dates get defensive unavailable-date labels. The Date column uses `dd/mm/yyyy` and preserves date-only/ISO calendar dates without UTC shifts. Raw IDs remain React keys and status API identifiers (and are searchable in the admin search box only). The view toggle label is "Shift Grid". Its walk-in modal is wide and scrollable within the viewport so the form and map remain accessible. It adds an `Assigned Waiter` column rendering `assigned_waiter_name` (fallback `Unassigned`, no raw waiter IDs) with a `Recent Table Handovers` disclosure built from the row's `takeover_history` (
ew_waiter_name took over from previous_waiter_name`, optional note, timestamp), and shows `Waiter: <assigned_waiter_name>` on calendar party cards when present. |
| `components/ReservationFloorMap.jsx` | Shared customer/admin/operator reference-inspired Patio, Indoor, and Bar floor layout; free tables are selectable in customer flows, while booked/occupied tables display status details and reservation time. It accepts `selectedIds` (numeric table IDs) and a `shift` prop and renders a "Serving shift: …" pill (`formatShiftDescription`) when a shift is supplied. Bar positions are compact one-seat spots. The `admin` prop makes every table read-only and shows guest names when available; when the availability payload supplies `assigned_waiter_name`, the admin view also renders a `Waiter: <assigned_waiter_name>` line (defensive; absent for current payloads, so no raw IDs are shown). |
| `utils/reservationSlots.js` | Provides the two fixed shifts (`RESERVATION_SHIFTS`/`SHIFTS`, `RESERVATION_SHIFT_LIST`), `deriveShiftFromTime`,
ormalizeShiftCode`, `getShiftDefinition`, `isReservationShiftInPast`, `getLocalReservationDate`, and display helpers `formatReservationRange`, `formatShiftName`, `formatShiftLabel`, and `formatShiftDescription` (e.g. `Lunch · 11:00 AM – 4:00 PM`). |
| `components/AdminReviews.jsx` | Admin review listing/moderation. Sends `page`, `limit=10`, selected `status`, and submitted `search` filters to the protected admin endpoint, then appends further matching reviews as the list-end sentinel enters view. |
| `components/AdminCRM.jsx` | Customer segment fetch, protected by Bearer token. |
| `components/ContactForm.jsx` | JSON POST `{ name, email, message }` to `/api/contact`; prefills name/email from current user when available. |
| `components/Navbar.jsx` | Role-specific customer/admin/driver/kitchen navigation with a shared mobile hamburger drawer. Driver drawer navigation links to Assigned Deliveries (`/driver`); operator desktop and drawer navigation link to the orders dashboard (`/operator`, `end`-matched), Availability (`/operator/availability`), and Reservation (`/operator/reservations`). For kitchen sessions the navbar is read-only: the brand is a non-interactive `span`, the `Kitchen · N active` badge is a plain list item (polling `/api/kds/orders` for its count, with no `/kitchen` or History links), and **Log Out** is the only interactive control. Drawer closes on route changes, backdrop clicks, Escape, and desktop resizing. Admin Mailtrap inbox/read-state behavior remains here. |

## Important payload/response expectations visible in the client

- Auth success: `data.user` and `data.token`; public registration always assigns `role: user`, irrespective of any client-supplied role. Driver and kitchen accounts are created through admin-only employee management.
- Reservation availability: `GET /api/reservations/availability?date=YYYY-MM-DD` returns `{ date, capacity, shifts: [{ code, label, start_time, end_time, available_tables, total_tables }] }` (read via `data.shifts`); reservation success: `data.reservation` with `shift`/`shift_code`/`shift_label` fields.
- Table APIs: `GET /api/tables` returns `{ tables }`; `GET /api/tables/availability?date=YYYY-MM-DD&shift=lunch|dinner` returns `{ date, shift, shift_label, start_time, end_time, tables }`, including `table_status` (`Free`, `Booked`, `Occupied`) and table identity/capacity.
- A table becomes `Occupied` for the shift when its reservation status is `Seated`; Pending and Confirmed reservations show as `Booked`, and `Cancelled`/`Completed` reservations release the table. The floor-map component consumes these statuses, and customer selection is limited to Free tables.
- Customer cancellation: `PUT /api/reservations/:id/cancel` uses Bearer auth; only the reservation owner can cancel a Pending or Confirmed booking.
- Promotion validation: client sends `promo_code`, `cart_total`, and `user_id` (which is a client value, not authorization); UI reads discount fields including `discount` or `discount_amount` depending on the call path. Check backend/controller and both call sites before changing this response.
- Order creation: JSON object with `items` array plus `promo_code`. Items include normal line-item fields and optional address/coordinates and `table_id`; multi-table dine-in items send `table_ids` (number[]) alongside the legacy `table_id`. All rows in a grouped order must use the same table set. The server persists the legacy FK `table_id` plus the complete `orders.table_ids` JSON list, and order read endpoints resolve `table_id`, `table_ids`, `table_number`, and `table_zone` for display/history; the associated reservation stores the selected guest count and shift.
- Delivery order creation also sends `tip_percent` (0, 10, or 20) and `tip_amount`; the server calculates the authoritative fee from destination coordinates and validates the tip. Success includes `delivery_fee`, `tip_amount`, and `total`. Fee and tip are stored once on the first line item in an order group.
- Order history/status: `/api/orders/user` and `/api/orders/status/:orderId` include table ID and table number/zone when assigned, plus driver status fields on deliveries. Status also returns `order_id`, `order_type`, `completed`, `coordinates`, `address`, `stage`, `created_at`, and `items`; stages include `placed`, `preparing`, `ready`, `out_for_delivery`, `awaiting_delivery_otp`, `completed`, and `delivery_failed`.
- Kitchen order state: order history/status also include `kitchen_status` (`pending`, `preparing`, `ready`). It drives customer-facing preparation stages ahead of the age-based fallback; delivery progression continues to use delivery status. For Takeout and Dine-in orders, kitchen readiness automatically completes the order and transitions its admin status to Ready without manual admin actions. Item completion (`is_cooked`) is tracked independently by the backend; the read-only KDS no longer exposes item bumping.
- Kitchen APIs: `/api/kds/orders` returns active kitchen tickets (the read-only wall no longer sends an order-type filter, though the backend still accepts `?type=`); `/api/kds/history` returns recent ready/completed tickets; `/api/kds/delivered?page=N` returns chronological delivered orders with a fixed page size of 20 and `{ orders, page, limit, total, totalPages }` metadata. All KDS routes require a kitchen-role Bearer token. The client renders a multi-column ticket wall and does not call the mutation endpoints. `PUT /api/kds/orders/:id/status` (`preparing`/`ready`) and `PUT /api/kds/orders/items/:itemId/bump` remain implemented and kitchen-protected but are unused by the read-only UI; both reject Takeout, Delivery, and Dine-in tickets with HTTP 400 because ticket state is transitioned by the operator. Takeout tickets appear in `/api/kds/orders` only after `kot_generated = 1` and are excluded once `kitchen_status = 'ready'`.
- Menu availability: public `/api/menu` records include `is_available`; `PUT /api/menu/:id/availability` toggles it for admin or operator staff. Unavailable items remain visible but cannot be added to cart.
- Employee admin API: `GET/POST /api/users/admin/employees`, `PUT/DELETE /api/users/admin/employees/:id`; all require an admin Bearer token. Create accepts `{ name, email, password, role: "driver"|"kitchen" }`; update accepts name/email and an optional password reset. Password hashes are not exposed by the list API.
- Driver availability: `GET /api/orders/driver/availability` returns `{ available }` and `PUT` accepts `{ available: boolean }`; both require the driver's Bearer token. The dashboard refreshes state when opened and when focus returns, and the admin employee list shows each driver's current status. New drivers default to available; offline drivers are excluded from delivery assignment.
- Fair driver assignment: `POST /api/orders` considers only available drivers, ranks by active delivery count, then by oldest last-assigned delivery and stable driver ID. Driver rows are locked in a stable order inside the existing order transaction so concurrent checkouts use a fair, serialized assignment.
- Driver API: delivery drivers are assigned automatically during `POST /api/orders`; `GET /api/orders/driver/assigned` returns each active assigned order group's `kitchen_status` as well as delivery status and existing customer/item fields. The dashboard polls every five seconds, shows kitchen progress/readiness on each card, and displays a one-time-per-transition alert when an assigned or accepted delivery becomes ready. Acceptance sets `accepted`; admins confirm pickup through `PUT /api/orders/:orderId/picked-up` after kitchen readiness and driver acceptance. The driver generates/regenerates a code through `POST /api/orders/driver/:orderId/delivery-otp` (driver JWT, no body), which returns `{ otp, expires_at }` only to the assigned driver. The code is four digits, expires after five minutes, and is hash-stored; up to five customer verification attempts are allowed. Customer owners submit `{ otp }` to `POST /api/orders/:orderId/verify-delivery-otp`; only successful verification changes status to `delivered`. Drivers use `PUT /api/orders/driver/:orderId/status` with `{ status, reason?, details? }` to report failure; failure clears the active OTP. Customer stages include `awaiting_delivery_otp`; only OTP verification completes delivery. |
- Contact: `POST /api/contact` takes
ame`, `email`, and `message`. `POST /api/contact/order-issue` requires Bearer auth and takes `{ order_id, issue_tag, message? }`; the tag must be one of the three customer issue tags and the order must belong to the caller.
- Admin menu/promotion upload: multipart form with file field `image`; match remaining form fields to the respective controllers.
- Admin order pagination: `GET /api/orders?page=N&limit=10` returns `{ orders: [...line item rows], pagination: { page, limit, total, totalPages, hasMore }, unreadFailureCount }`. Pagination is applied to distinct order groups first; the response includes every line item for each group and retains delivery failure read/reason/details fields. `unreadFailureCount` counts unread failed order groups across all pages. The admin client appends/deduplicates groups and refreshes page 1 during its existing polling. Deleting an order group sends authenticated `DELETE /api/orders/:id` requests for its line items, checks JSON errors, removes successful deletions from the rendered state without reloading the page, updates local totals/unread counts, and refreshes the currently loaded page; deleted group IDs are filtered from overlapping responses so polling cannot restore them.
- Admin review pagination: `GET /api/ratings/admin?page=N&limit=10&status=all|active|flagged&search=text` returns `{ reviews: [...], pagination: { page, limit, total, totalPages, hasMore } }`. Status/search filtering happens before the count and page query, so lazy loading covers all matching reviews rather than only the currently rendered batch.
- Customer item reviews: `GET /api/ratings/item/:itemId?page=N&limit=5` returns `{ reviews, avg_rating, review_count, pagination: { page, limit, total, totalPages, hasMore } }`; review entries include `verified_buyer`. Authenticated clients check `GET /api/ratings/item/:itemId/eligibility` before exposing submission. `POST /api/ratings/item/:itemId` requires a completed order containing that item. The expanded ProductCard fetches page 1 on open and requests more when the bottom of its review scroller enters view; review submission refreshes the first page and summary.
- Delivery ratings persistence boundary: post-delivery ratings and tips are stored in `delivery_ratings` (unique per order group `order_id`), separate from `ProductCard` item reviews (`ratings`) and checkout-time tips (`orders.tip_amount`).
- Post-delivery feedback API: `POST /api/orders/:orderId/delivery-feedback` (JWT required) accepts `{ rating: 1..5, comment?, tip_percent?: 0|10|15|20 }`, returns `{ success, rating, tip_amount, tip_percent }`, rejects duplicates with `409 { error }`, and ignores post-delivery tips if checkout `tip_amount > 0`. `GET /api/orders/status/:orderId` additively includes `has_checkout_tip` and `has_delivery_feedback` booleans.
- `OrderTracker` post-delivery rating & tip modal: opens on `/track/:orderId` when `order_type` is `Delivery`, `delivery_status === 'delivered'`, `has_delivery_feedback === false`, and `localStorage` key `freshbite_delivery_rating_dismissed_<orderId>` is not set. Uses a required 1–5 star rating, optional comment, and `10%`/`15%`/`20%` (or `₹0`) tip presets gated on `!has_checkout_tip`. Dismissing writes `freshbite_delivery_rating_dismissed_<orderId>` to `localStorage`. Separate from `ProductCard` item reviews.

Do not infer that a similarly named field is interchangeable. Search the caller and server controller together before changing a field or response shape.

## Asset URL considerations

Vite's proxy includes `/uploads` but not `/assets`. Files in `client/public` are normally served directly by Vite during frontend development. Express serves `/assets` from `client/public/assets` and `/uploads` from `client/public/uploads`.

Current backend image storage is mixed: menu images are saved in `client/public/assets/images` and DB paths use `assets/images/...`; promotion images are saved in `client/public/uploads/promos` and exposed under `/uploads/promos/...`. Coordinate UI URL resolution with `BACKEND_CONTEXT.md` before changing image paths. Avoid adding a path prefix twice (e.g. converting a stored `assets/...` path to `/assets/assets/...`).

## Client configuration

The Google Maps components read `VITE_GOOGLE_MAPS_API_KEY` and Google OAuth reads `VITE_GOOGLE_CLIENT_ID` from Vite's `import.meta.env`. Configure them in a local client env file for development and in the frontend build environment for deployment. The backend loads `server/.env` from a path relative to `server/server.js` before feature modules initialize, regardless of launch working directory; it resolves the OAuth client ID per request from `GOOGLE_CLIENT_ID` first, then `VITE_GOOGLE_CLIENT_ID`. Keep actual values out of context docs and source control; only variable names belong here. Vite exposes `VITE_` values in the browser bundle, so these are client configuration values rather than private server secrets.

## UI implementation conventions

- Route-level screens live in `pages/`; reusable visual behavior belongs in `components/`.
- Auth state is shared through context; most other state is local to the screen.
- Styles are imported near the relevant page/component; global styles come from `App.css`.
- Loading, empty, error, and success states are managed by the calling component rather than a common request abstraction.
- Menu filtering uses item categories and local search state; cart totals and promotion status are derived from local cart state.
- If introducing a shared hook or API utility, preserve the existing relative URLs, auth header conventions, JSON error parsing, and upload boundary behavior.

## New-chat handoff

> Read `PROJECT_CONTEXT.md` for the overall architecture, then read `CLIENT_CONTEXT.md` or `BACKEND_CONTEXT.md` based on the task. Preserve the existing frontend/backend API, auth, payload, and asset-path contracts; inspect relevant source files before changing behavior.

## Multi-table reservation UI
ReservationFloorMap accepts numeric selectedIds and toggles Free seats by table ID, including across zones with repeated table numbers; Booked and Occupied seats are disabled. Admin status view is read-only; admin walk-ins can select multiple free tables. Reservations and Menu dine-in checkout display selected zone/table labels and combined capacity. The .res-form-group.selected-table-guests input uses max equal to summed selected capacity and clamps values on change/blur and deselection. Reservation and walk-in POST payloads include table_ids: number[]; Menu dine-in reservation sends the same list and order rows preserve singular legacy table fields plus table_ids.

## Fixed full-shift reservations
`reservationSlots.js` exposes the two fixed shifts (lunch `11:00 AM – 4:00 PM`, dinner `7:00 PM – 11:00 PM`) instead of hourly slots. Customer Reservations, Menu dine-in reservation, and admin walk-in flows pick a shift from `RESERVATION_SHIFT_LIST`, request shift availability (`/api/reservations/availability?date=` and `/api/tables/availability?date=&shift=`), and POST `shift` (plus `table_ids`); the client no longer sends `time_slot` or `duration_hours`. Availability and the shared floor map report tables for that shift; a `Seated` reservation marks them Occupied and Cancelled/Completed release them. Confirmation and history show the shift description (`formatShiftDescription`, e.g. `Lunch · 11:00 AM – 4:00 PM`) alongside selected zone/table labels and combined capacity. Menu dine-in rollback still cancels the just-created reservation on order failure for authenticated callers.

## Order confirmation behavior
Menu checkout uses the authenticated order status endpoint for Track Order, so only orders placed with both `user` and `token` show the post-order `success-modal` with Track Order and Continue Ordering. Guest dine-in orders clear the cart and append an inline receipt with order reference, sequence/time, table details when present, line items, and total. Receipts are defensively parsed from `sessionStorage`, accumulate during the current tab session, survive reloads, and are removed on session end or when the guest clears confirmations. Guest receipts never link to `/track/:orderId`. Both success paths preserve the `POST /api/orders` response and guest/auth request behavior.

## Waiter table takeover and order attribution (2026-12)
The waiter floor UI lives in `pages/WaiterDashboard.jsx` (`/waiter`, waiter-role gated) with markup/CSS in `assets/style/waiter.css`. **My Tables** fetches `scope=mine`; **Other Tables** fetches `scope=other`, which excludes tables owned by the logged-in waiter. Temporary takeovers remain in My Tables. Temporary tables and the detail header receive a blue outline and show a compact `Temporary` badge with the previous waiter's name when available; labels never show raw MySQL IDs. Takeover works with or without an active booking, sends an optional note, and refreshes the table list and detail. A current owner of a temporary table sees **Untake Over**, which posts `{ note }` to `/api/waiter/tables/:tableId/untakeover`. Per-round cards retain cancelled items with muted strikethrough styling, a `Cancelled` badge, and optional reason/actor name; optional reasons are sent to `/api/waiter/orders/items/:itemId/cancel`. A cancellation 409 displays the server `{ error }` and refreshes detail. Protected 401/403 replies go through `handleAuthFailure`; API calls use `AuthContext`, `readJsonResponse`, and relative `/api` paths.

Attribution rendering is consistent across roles, using the `taken_by_name`, `taken_by_role`, `table_owner_waiter_name`, and `is_on_behalf` fields returned by the read endpoints:

- `WaiterDashboard` per-round cards show `Taken by: <taken_by_name || 'Customer / Legacy'>` (with a `(role)` suffix when `taken_by_role` is present and not `waiter`) and an `On behalf of <table_owner_waiter_name || 'another waiter'>` badge when `is_on_behalf` is true. A `Recent Table Handovers` disclosure lists `takeover_history` entries.
- `OperatorDashboard` Takeout cards show the same `Taken by:` line and on-behalf badge; dine-in session rounds fall back to `placed_by_waiter_name` because those rounds omit `taken_by_*`. KOT/bill download and payment-closure behavior are untouched.
- `AdminMenu` Order Management rows/expanded details show `Taken by:` plus an `On behalf` badge / `On behalf of …` note; `AdminReservations` adds an `Assigned Waiter` column (fallback `Unassigned`) with a `Recent Table Handovers` disclosure, and the calendar party card shows the assigned waiter when present. `ReservationFloorMap` renders an admin-only `Waiter: <assigned_waiter_name>` line; `GET /api/tables/availability` supplies `assigned_waiter_name`, so the admin reservation floor map reflects the current owner and updates on its 15s refresh.
- Customer/guest orders are not staff-attributed, so their `taken_by_name` is null and every view shows the `Customer / Legacy` fallback (the customer's own name still appears in the Admin username column via `orders.user_id`).

Legacy/absent-field fallbacks: `Customer / Legacy` (order with no recorded actor), `another waiter` (on-behalf order whose owner name is unavailable), `Assigned`/`Unassigned` (table/reservation owner name missing), and `Waiter` (takeover log row with no
ew_waiter_name`). All new styles are external modular CSS (`waiter.css`, `operator.css`, `menu.css`, `reservations.css`, `reservationFloorMap.css`, `tableAssignments.css`) with flex/`flex-wrap` layouts so action buttons and badges wrap cleanly across mobile, tablet, and desktop; inline styles are used only for strictly dynamic values.

Operator/waiter workflow guards: operator **Mark Done** is disabled until the dine-in round has a generated KOT; **Generate Final Bill** and session payment closure are disabled until the waiter requests the bill. Takeout final bills retain their existing KOT requirement and do not require a waiter request. Waiter **Cancel Item** is hidden for ready, served, cancelled, or completed items; a raced 409 is displayed from { error } and refreshes table detail. Operator/waiter protected requests continue to use eadJsonResponse and handleAuthFailure.
Customer reservation screens use the same capacity minimums (5 guests for 8+ seats), greedily allocate multi-table guests by ascending numeric table ID, show per-table shortfalls, and offer free table recommendations; floor map props `recommendedIds` and `belowMinimumIds` control the recommendation badge/ring and warning outline.
