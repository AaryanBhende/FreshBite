import { useState, useEffect, useContext } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AuthContext } from '../context/AuthContext';
import { formatReservationRange, getReservationRange } from '../utils/reservationSlots';
import '../assets/style/profile.css';


// ─── Helpers ────────────────────────────────────────────────
function typeBadgeClass(type) {
  if (!type) return 'badge-dine';
  const t = type.toLowerCase();
  if (t === 'delivery') return 'badge-delivery';
  if (t === 'takeout')  return 'badge-takeout';
  return 'badge-dine';
}

function formatDate(dateStr) {
  const date = new Date(dateStr);
  if (Number.isNaN(date.getTime())) return 'Date unavailable';
  return date.toLocaleString('en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

function calcGroupTotal(items) {
  return items.reduce((sum, item) => sum + item.price * item.quantity, 0);
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function recordYearMonth(value) {
  if (!value) return null;
  // Date-only values are parsed as local calendar dates to avoid UTC shifting the month.
  const dateOnly = String(value).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (dateOnly) return { year: Number(dateOnly[1]), month: Number(dateOnly[2]) };
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : { year: date.getFullYear(), month: date.getMonth() + 1 };
}

function HistoryFilters({ records, dateField, month, year, onMonthChange, onYearChange, label }) {
  const recentYears = Array.from({ length: 6 }, (_, index) => new Date().getFullYear() - index);
  const years = [...new Set([...recentYears, ...records.map((record) => recordYearMonth(record[dateField])?.year).filter(Boolean)])]
    .sort((a, b) => b - a);
  const active = month !== 'all' || year !== 'all';
  return (
    <div className="profile-history-filters" aria-label={`${label} filters`}>
      <div className="profile-history-filter">
        <label htmlFor={`${label}-month`}>Month</label>
        <select id={`${label}-month`} value={month} onChange={(event) => onMonthChange(event.target.value)}>
          <option value="all">All Months</option>
          {MONTHS.map((name, index) => <option key={name} value={index + 1}>{name}</option>)}
        </select>
      </div>
      <div className="profile-history-filter">
        <label htmlFor={`${label}-year`}>Year</label>
        <select id={`${label}-year`} value={year} onChange={(event) => onYearChange(event.target.value)}>
          <option value="all">All Years</option>
          {years.map((value) => <option key={value} value={value}>{value}</option>)}
        </select>
      </div>
      {active && <button className="profile-filter-clear" type="button" onClick={() => { onMonthChange('all'); onYearChange('all'); }}>Clear Filters</button>}
    </div>
  );
}

function filterByMonthYear(records, dateField, month, year) {
  return records.filter((record) => {
    const date = recordYearMonth(record[dateField]);
    return date && (month === 'all' || date.month === Number(month)) && (year === 'all' || date.year === Number(year));
  });
}

function validCalendarDay(value) {
  if (!value) return null;
  const text = String(value);
  const dateOnly = text.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (dateOnly) {
    const [, year, month, day] = dateOnly;
    const check = new Date(Number(year), Number(month) - 1, Number(day));
    if (check.getFullYear() === Number(year) && check.getMonth() === Number(month) - 1 && check.getDate() === Number(day)) {
      return `${year}-${month}-${day}`;
    }
    return null;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function formatCalendarDay(day) {
  if (!day) return 'Date unavailable';
  const [year, month, date] = day.split('-').map(Number);
  return new Date(year, month - 1, date, 12).toLocaleDateString('en-IN', { dateStyle: 'medium' });
}

function daySequenceLabels(records, { keyOf, dayOf, sortOf, tieOf }) {
  const labels = new Map();
  if (!Array.isArray(records) || records.length === 0) return labels;
  const dated = records.map((record) => ({
    record,
    key: keyOf(record),
    day: validCalendarDay(dayOf(record)),
    sort: sortOf(record),
    tie: String(tieOf(record) ?? ''),
  }));
  dated.sort((a, b) => {
    if (a.day && b.day && a.day !== b.day) return a.day.localeCompare(b.day);
    if (a.day && !b.day) return -1;
    if (!a.day && b.day) return 1;
    return a.sort - b.sort || a.tie.localeCompare(b.tie);
  });
  const counters = new Map();
  for (const item of dated) {
    if (!item.key) continue;
    if (!item.day) {
      labels.set(item.key, 'Date unavailable');
      continue;
    }
    const sequence = (counters.get(item.day) || 0) + 1;
    counters.set(item.day, sequence);
    labels.set(item.key, String(sequence).padStart(3, '0'));
  }
  return labels;
}

function timestampFor(value) {
  const timestamp = new Date(value).getTime();
  return Number.isNaN(timestamp) ? Number.MAX_SAFE_INTEGER : timestamp;
}

function slotMinutes(value) {
  const match = String(value || '').match(/^(\d{1,2}):(\d{2})/);
  return match ? Number(match[1]) * 60 + Number(match[2]) : Number.MAX_SAFE_INTEGER;
}

function reservationTimeLabel(reservation) {
  const start = String(reservation.start_time || reservation.time_slot || '').slice(0, 5);
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(start)) return 'Time unavailable';
  const explicitEnd = String(reservation.end_time || '').slice(0, 5);
  const duration = Number(reservation.duration_hours || 1);
  const end = /^([01]\d|2[0-3]):[0-5]\d$/.test(explicitEnd)
    ? explicitEnd
    : Number.isInteger(duration) && duration > 0 && duration <= 24
      ? getReservationRange(start, duration).end
      : '';
  if (!end || !/^([01]\d|2[0-3]):[0-5]\d$/.test(end)) return 'Time unavailable';
  return formatReservationRange(start, end);
}

// ─── Order History tab ───────────────────────────────────────
function OrderHistory({ token, onReorder }) {
  const [orders, setOrders]     = useState([]);
  const [loading, setLoading]   = useState(true);
  const [error, setError]       = useState('');
  const [month, setMonth] = useState('all');
  const [year, setYear] = useState('all');

  useEffect(() => {
    fetchOrders();
  }, []);

  const fetchOrders = async () => {
    try {
      const res = await fetch('/api/orders/user', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        const d = await res.json();
        setError(d.error || 'Failed to fetch orders.');
        return;
      }
      const data = await res.json();
      setOrders(Array.isArray(data) ? data : []);
    } catch {
      setError('Could not reach the server.');
    } finally {
      setLoading(false);
    }
  };

  if (loading) {
    return (
      <div className="profile-card">
        <h2>Order History</h2>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
          {[1, 2, 3].map((n) => (
            <div key={n} className="skeleton" style={{ height: 72, borderRadius: 10 }} />
          ))}
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="profile-card">
        <h2>Order History</h2>
        <p style={{ color: '#c62828' }}>{error}</p>
      </div>
    );
  }

  if (orders.length === 0) {
    return (
      <div className="profile-card">
        <h2>Order History</h2>
        <div className="order-history-empty">
          <p>You haven't placed any orders yet.</p>
          <Link to="/menu" style={{ color: 'var(--color-primary, #2e7d32)', fontWeight: 600 }}>
            Browse the Menu →
          </Link>
        </div>
      </div>
    );
  }

  const filteredOrders = filterByMonthYear(orders, 'created_at', month, year);
  const orderLabels = daySequenceLabels(orders, {
    keyOf: (group) => group.order_id,
    dayOf: (group) => group.created_at,
    sortOf: (group) => timestampFor(group.created_at),
    tieOf: (group) => group.order_id,
  });

  return (
    <div className="profile-card">
      <h2>Order History</h2>
      <HistoryFilters records={orders} dateField="created_at" month={month} year={year} onMonthChange={setMonth} onYearChange={setYear} label="orders" />
      {(month !== 'all' || year !== 'all') && <p className="profile-filter-count" role="status">{filteredOrders.length} matching {filteredOrders.length === 1 ? 'order' : 'orders'}</p>}
      {filteredOrders.length === 0 ? <div className="order-history-empty"><p>No orders match these filters.</p></div> : filteredOrders.map((group) => {
        const total = calcGroupTotal(group.items);
        return (
          <div className="order-group" key={group.order_id}>
            {/* Header row */}
            <div className="order-group-header">
              <div className="order-group-meta">
                <span className="order-group-id">{orderLabels.get(group.order_id) || '—'}</span>
                <span className="order-group-date">{formatDate(group.created_at)}</span>
              </div>

              <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center', flexWrap: 'wrap' }}>
                <span className={`order-group-type-badge ${typeBadgeClass(group.order_type)}`}>
                  {group.order_type}
                </span>
                <span className={`order-status-badge ${group.completed ? 'badge-completed' : 'badge-pending'}`}>
                  {group.completed ? 'Completed' : 'Pending'}
                </span>
              </div>

              <div className="order-group-actions">
                {/* Re-order: push past items into cart state and navigate to /menu */}
                <button
                  className="btn-reorder"
                  title="Add these items to your cart"
                  onClick={() => onReorder(group.items)}
                >
                  🔄 Re-order
                </button>
                {/* Live tracker link */}
                <Link
                  to={`/track/${group.order_id}`}
                  className="btn-track"
                  title="Track this order"
                >
                  📍 Track
                </Link>
              </div>
            </div>

            {/* Nested items */}
            <ul className="order-items-list">
              {group.items.map((item) => (
                <li key={item.id} className="order-item-row">
                  <div className="order-item-info">
                    <div className="order-item-title-row">
                      {item.title}
                      {item.category && (
                        <span className="order-item-cat">{item.category}</span>
                      )}
                    </div>
                    <div className="order-item-sub">
                      Qty: {item.quantity}
                      {item.notes ? ` · Note: ${item.notes}` : ''}
                    </div>
                  </div>
                  <span className="order-item-price">
                    ₹{(item.price * item.quantity).toFixed(2)}
                  </span>
                </li>
              ))}
            </ul>

            {/* Group total */}
            <div className="order-group-total">
              <span>Order Total</span>
              <span>₹{total.toFixed(2)}</span>
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ─── My Reservations tab ─────────────────────────────────────
function UserReservations({ token }) {
  const [reservations, setReservations] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [month, setMonth] = useState('all');
  const [year, setYear] = useState('all');

  useEffect(() => {
    fetchReservations();
  }, []);

  const fetchReservations = async () => {
    try {
      const res = await fetch('/api/reservations/user', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        const d = await res.json();
        setError(d.error || 'Failed to fetch reservations.');
        return;
      }
      const data = await res.json();
      setReservations(Array.isArray(data) ? data : []);
    } catch {
      setError('Could not connect to the server.');
    } finally {
      setLoading(false);
    }
  };

  if (loading) {
    return (
      <div className="profile-card">
        <h2>Table Reservations</h2>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
          {[1, 2].map((n) => (
            <div key={n} className="skeleton" style={{ height: 60, borderRadius: 10 }} />
          ))}
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="profile-card">
        <h2>Table Reservations</h2>
        <p style={{ color: '#c62828' }}>{error}</p>
      </div>
    );
  }

  if (reservations.length === 0) {
    return (
      <div className="profile-card">
        <h2>Table Reservations</h2>
        <div className="order-history-empty">
          <p>You have no table reservations yet.</p>
          <Link to="/reservations" className="profile-book-btn">
            + Book New Table
          </Link>
        </div>
      </div>
    );
  }

  const filteredReservations = filterByMonthYear(reservations, 'reservation_date', month, year);
  const reservationLabels = daySequenceLabels(reservations, {
    keyOf: (reservation) => reservation.id,
    dayOf: (reservation) => reservation.reservation_date,
    sortOf: (reservation) => slotMinutes(reservation.start_time || reservation.time_slot),
    tieOf: (reservation) => `${reservation.created_at || ''}-${reservation.id ?? ''}`,
  });

  return (
    <div className="profile-card">
      <div className="profile-reservation-heading">
        <h2 style={{ margin: 0, padding: 0, border: 'none' }}>Table Reservations</h2>
        <Link to="/reservations" className="profile-book-btn">
          + Book New Table
        </Link>
      </div>
      <HistoryFilters records={reservations} dateField="reservation_date" month={month} year={year} onMonthChange={setMonth} onYearChange={setYear} label="reservations" />
      {(month !== 'all' || year !== 'all') && <p className="profile-filter-count" role="status">{filteredReservations.length} matching {filteredReservations.length === 1 ? 'reservation' : 'reservations'}</p>}
      {filteredReservations.length === 0 ? <div className="order-history-empty"><p>No reservations match these filters.</p></div> : filteredReservations.map((r) => (
        <div className="order-group" key={r.id}>
          <div className="order-group-header">
            <div className="order-group-meta">
              <span className="order-group-id">{reservationLabels.get(r.id) || '—'}</span>
              <span className="order-group-date">
                📅 {formatCalendarDay(validCalendarDay(r.reservation_date))} at 🕒 {reservationTimeLabel(r)}
              </span>
            </div>
            <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
              <span className="order-group-type-badge badge-dine">
                👥 {r.party_size} {r.party_size === 1 ? 'Guest' : 'Guests'}
              </span>
              <span className={`order-status-badge status-${r.status}`}>
                {r.status}
              </span>
            </div>
          </div>
          <div style={{ padding: '0.8rem 1.2rem', fontSize: '0.88rem', color: '#555' }}>
            <p style={{ margin: '0 0 0.35rem' }}>
              <strong>Seating:</strong> {r.seating_pref}
            </p>
            {r.special_requests && (
              <p style={{ margin: 0 }}>
                <strong>Requests:</strong> <em>"{r.special_requests}"</em>
              </p>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

// ─── My Details tab ──────────────────────────────────────────
function MyDetails({ user, token, onProfileUpdate }) {
  const [form, setForm] = useState({
    name: user?.name || '',
    email: user?.email || '',
    currentPassword: '',
    newPassword: '',
    confirmPassword: '',
  });
  const [saving, setSaving]       = useState(false);
  const [feedback, setFeedback]   = useState({ msg: '', type: '' });

  const handleChange = (e) =>
    setForm((prev) => ({ ...prev, [e.target.name]: e.target.value }));

  const handleSubmit = async (e) => {
    e.preventDefault();
    setFeedback({ msg: '', type: '' });

    if (form.newPassword && form.newPassword !== form.confirmPassword) {
      setFeedback({ msg: 'New passwords do not match.', type: 'error' });
      return;
    }

    setSaving(true);
    try {
      const body = {
        name: form.name,
        email: form.email,
      };
      if (form.newPassword) {
        body.currentPassword = form.currentPassword;
        body.newPassword = form.newPassword;
      }

      const res = await fetch('/api/users/profile', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(body),
      });

      const data = await res.json();
      if (!res.ok) {
        setFeedback({ msg: data.error || 'Update failed.', type: 'error' });
      } else {
        setFeedback({ msg: 'Profile updated successfully!', type: 'success' });
        // Clear password fields
        setForm((prev) => ({ ...prev, currentPassword: '', newPassword: '', confirmPassword: '' }));
        // Bubble the updated user object up so AuthContext + Navbar refresh
        if (data.user) onProfileUpdate(data.user);
      }
    } catch {
      setFeedback({ msg: 'Network error. Please try again.', type: 'error' });
    } finally {
      setSaving(false);
    }
  };

  const joinedDate = user?.created_at
    ? new Date(user.created_at).toLocaleDateString('en-IN', { dateStyle: 'medium' })
    : '—';

  return (
    <>
      {/* Contact info card */}
      <div className="profile-card">
        <h2>Contact Information</h2>
        <form onSubmit={handleSubmit} noValidate>
          <div className="profile-form-row">
            <div className="profile-form-group">
              <label htmlFor="pf-name">Full Name</label>
              <input
                id="pf-name"
                name="name"
                type="text"
                required
                value={form.name}
                onChange={handleChange}
                placeholder="Your name"
              />
            </div>
            <div className="profile-form-group">
              <label htmlFor="pf-email">Email Address</label>
              <input
                id="pf-email"
                name="email"
                type="email"
                required
                value={form.email}
                onChange={handleChange}
                placeholder="you@example.com"
              />
            </div>
          </div>

          {/* Password section */}
          <h2 style={{ marginTop: '1rem' }}>Change Password</h2>
          <p style={{ fontSize: '0.82rem', color: '#888', marginBottom: '0.8rem' }}>
            Leave all three blank to keep your current password.
          </p>
          <div className="profile-form-row">
            <div className="profile-form-group">
              <label htmlFor="pf-cur-pw">Current Password</label>
              <input
                id="pf-cur-pw"
                name="currentPassword"
                type="password"
                value={form.currentPassword}
                onChange={handleChange}
                placeholder="••••••••"
              />
            </div>
            <div className="profile-form-group">
              <label htmlFor="pf-new-pw">New Password</label>
              <input
                id="pf-new-pw"
                name="newPassword"
                type="password"
                value={form.newPassword}
                onChange={handleChange}
                placeholder="••••••••"
              />
            </div>
          </div>
          <div className="profile-form-group" style={{ maxWidth: 280 }}>
            <label htmlFor="pf-conf-pw">Confirm New Password</label>
            <input
              id="pf-conf-pw"
              name="confirmPassword"
              type="password"
              value={form.confirmPassword}
              onChange={handleChange}
              placeholder="••••••••"
            />
          </div>

          <button className="profile-save-btn" type="submit" disabled={saving}>
            {saving ? 'Saving…' : 'Save Changes'}
          </button>

          {feedback.msg && (
            <div className={`profile-feedback ${feedback.type}`}>{feedback.msg}</div>
          )}
        </form>
      </div>

      {/* Account info card */}
      {/* <div className="profile-card">
        <h2>Account Information</h2>
        <ul className="profile-meta-list">
          <li><strong>User ID:</strong> <code style={{ fontSize: '0.8rem' }}>{user?.id}</code></li>
          <li><strong>Role:</strong> {user?.role === 'admin' ? 'Admin' : 'User'}</li>
          <li><strong>Member since:</strong> {joinedDate}</li>
        </ul>
      </div> */}
    </>
  );
}

// ─── Main Profile page ───────────────────────────────────────
export default function Profile() {
  useEffect(() => { window.scrollTo(0, 0); }, []);

  const { user, token, login: loginUser } = useContext(AuthContext);
  const navigate = useNavigate();

  const [activeTab, setActiveTab]     = useState('details');
  const [toastMsg,  setToastMsg]      = useState('');
  const [toastVis,  setToastVis]      = useState(false);

  // Auth gate
  if (!user) {
    return (
      <div className="profile-page">
        <div className="profile-container">
          <div className="profile-auth-gate">
            <h2>Please log in</h2>
            <p>Sign in to view and edit your profile and order history.</p>
            <Link to="/menu" className="tracker-back-btn">Go to Menu</Link>
          </div>
        </div>
      </div>
    );
  }

  // When user updates their profile, refresh auth context so Navbar shows new name
  const handleProfileUpdate = (updatedUser) => {
    // Merge into existing user object and re-persist token + user
    loginUser({ ...user, ...updatedUser }, token);
  };

  // Re-order: convert past items into cart items and navigate to /menu
  const handleReorder = (items) => {
    // Build cart entries compatible with Menu.jsx cart shape
    const newCartItems = items.map((item) => ({
      id: `cart-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`,
      title: item.title,
      category: item.category,
      price: item.price,
      quantity: item.quantity,
      notes: item.notes || '',
      completed: 0,
    }));

    // Merge with existing cart (don't wipe existing items)
    const existing = (() => {
      try {
        return JSON.parse(localStorage.getItem('freshbite_cart') || '[]');
      } catch {
        return [];
      }
    })();

    localStorage.setItem('freshbite_cart', JSON.stringify([...existing, ...newCartItems]));

    // Show toast then navigate
    setToastMsg(`${items.length} item${items.length !== 1 ? 's' : ''} added to your cart!`);
    setToastVis(true);
    setTimeout(() => {
      setToastVis(false);
      navigate('/menu');
    }, 1400);
  };

  return (
    <div className="profile-page">
      <div className="profile-container">
        <h1 className="profile-page-title">My Account</h1>
        <p className="profile-page-subtitle">
          <span>Welcome back<strong> {user.name}</strong></span>
        </p>

        {/* Tabs */}
        <div className="profile-tabs">
          <button
            className={`profile-tab-btn ${activeTab === 'details' ? 'active' : ''}`}
            onClick={() => setActiveTab('details')}
          >
            My Details
          </button>
          <button
            className={`profile-tab-btn ${activeTab === 'history' ? 'active' : ''}`}
            onClick={() => setActiveTab('history')}
          >
            Order History
          </button>
          <button
            className={`profile-tab-btn ${activeTab === 'reservations' ? 'active' : ''}`}
            onClick={() => setActiveTab('reservations')}
          >
            Table Reservations
          </button>
        </div>

        {/* Tab content */}
        {activeTab === 'details' && (
          <MyDetails user={user} token={token} onProfileUpdate={handleProfileUpdate} />
        )}
        {activeTab === 'history' && (
          <OrderHistory token={token} onReorder={handleReorder} />
        )}
        {activeTab === 'reservations' && (
          <UserReservations token={token} />
        )}
      </div>

      {/* Re-order toast notification */}
      <div className={`reorder-toast ${toastVis ? 'show' : ''}`}>
        🛒 {toastMsg}
      </div>
    </div>
  );
}
