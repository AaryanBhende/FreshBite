import React, { useState, useEffect } from 'react';
import '../assets/style/reservations.css';
import ReservationFloorMap from './ReservationFloorMap';
import { formatReservationRange, formatReservationSlot, getLocalReservationDate, getReservationRange, RESERVATION_TIME_SLOTS } from '../utils/reservationSlots';

function reservationCalendarDay(value) {
  if (!value) return null;
  const text = String(value);
  const dateOnly = text.match(/^(\d{4})-(\d{2})-(\d{2})(?:$|T|\s)/);
  if (dateOnly) {
    const [, year, month, day] = dateOnly;
    const check = new Date(Number(year), Number(month) - 1, Number(day));
    return check.getFullYear() === Number(year) && check.getMonth() === Number(month) - 1 && check.getDate() === Number(day) ? `${year}-${month}-${day}` : null;
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : `${parsed.getFullYear()}-${String(parsed.getMonth() + 1).padStart(2, '0')}-${String(parsed.getDate()).padStart(2, '0')}`;
}

function formatReservationDate(value) {
  const day = reservationCalendarDay(value);
  if (!day) return 'Date unavailable';
  const [year, month, date] = day.split('-');
  return `${date}/${month}/${year}`;
}

function reservationSequenceLabels(records) {
  const ordered = [...records].sort((a, b) => {
    const dayA = reservationCalendarDay(a.reservation_date);
    const dayB = reservationCalendarDay(b.reservation_date);
    if (dayA && dayB && dayA !== dayB) return dayA.localeCompare(dayB);
    if (dayA && !dayB) return -1;
    if (!dayA && dayB) return 1;
    const timeA = String(a.start_time || a.time_slot || '');
    const timeB = String(b.start_time || b.time_slot || '');
    return timeA.localeCompare(timeB) || String(a.id ?? '').localeCompare(String(b.id ?? ''), undefined, { numeric: true });
  });
  const counters = new Map();
  const labels = new Map();
  ordered.forEach((record) => {
    const day = reservationCalendarDay(record.reservation_date);
    const rawId = String(record.id ?? '');
    if (!rawId) return;
    if (!day) {
      const sequence = (counters.get('invalid') || 0) + 1;
      counters.set('invalid', sequence);
      labels.set(rawId, `Res-Date-unavailable-${String(sequence).padStart(3, '0')}`);
      return;
    }
    const sequence = (counters.get(day) || 0) + 1;
    counters.set(day, sequence);
    labels.set(rawId, `Res-${day}-${String(sequence).padStart(3, '0')}`);
  });
  return labels;
}

export default function AdminReservations({ token }) {
  const [currentTime, setCurrentTime] = useState(() => new Date());
  const todayStr = getLocalReservationDate(currentTime);

  useEffect(() => {
    const timer = setInterval(() => setCurrentTime(new Date()), 30000);
    return () => clearInterval(timer);
  }, []);

  // Filters state
  const [selectedDate, setSelectedDate] = useState(todayStr);
  const [selectedStatus, setSelectedStatus] = useState('All');
  const [searchQuery, setSearchQuery] = useState('');
  const [viewMode, setViewMode] = useState('list'); // 'list' or 'calendar'
  const [mapSlot, setMapSlot] = useState('12:00');
  const [floorTables, setFloorTables] = useState([]);
  const [loadingFloor, setLoadingFloor] = useState(false);

  // Data state
  const [reservations, setReservations] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  // Walk-in modal state
  const [showWalkinModal, setShowWalkinModal] = useState(false);
  const [walkinData, setWalkinData] = useState({
    guest_name: 'Walk-in Guest',
    guest_email: 'walkin@freshbite.cafe',
    reservation_date: todayStr,
    time_slot: '12:00',
    duration_hours: 1,
    party_size: '',
    table_ids: [],
    special_requests: 'Walk-in party',
    status: 'Seated',
  });
  const [walkinFeedback, setWalkinFeedback] = useState({ msg: '', type: '' });
  const [walkinSubmitting, setWalkinSubmitting] = useState(false);
  const [walkinTables, setWalkinTables] = useState([]);
  const [selectedWalkinTables, setSelectedWalkinTables] = useState([]);
  const walkinMaxGuests = selectedWalkinTables.reduce((sum, table) => sum + Number(table.capacity || 0), 0);

  useEffect(() => {
    fetchReservations();
  }, [selectedDate, selectedStatus, token]);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    const date = selectedDate || todayStr;
    const refreshFloor = async () => {
      setLoadingFloor(true);
      try {
        const res = await fetch(`/api/tables/availability?date=${encodeURIComponent(date)}&time_slot=${encodeURIComponent(mapSlot)}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Failed to load floor map.');
        if (!cancelled) setFloorTables(data.tables || []);
      } catch (err) {
        if (!cancelled) setError(err.message);
      } finally {
        if (!cancelled) setLoadingFloor(false);
      }
    };
    refreshFloor();
    const refreshTimer = setInterval(refreshFloor, 15000);
    return () => { cancelled = true; clearInterval(refreshTimer); };
  }, [selectedDate, mapSlot, token]);

  useEffect(() => {
    if (!showWalkinModal) return;
    let cancelled = false;
    setSelectedWalkinTable(null);
    setWalkinData((prev) => ({ ...prev, table_ids: [], party_size: '' }));
    setSelectedWalkinTables([]);
    setWalkinTables([]);
    if (!walkinData.reservation_date || !walkinData.time_slot) {
      return () => { cancelled = true; };
    }
    fetch(`/api/tables/availability?date=${encodeURIComponent(walkinData.reservation_date)}&time_slot=${encodeURIComponent(walkinData.time_slot)}&duration_hours=${encodeURIComponent(walkinData.duration_hours)}`, {
      headers: { Authorization: `Bearer ${token}` },
    }).then(async (res) => {
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load table availability.');
      if (!cancelled) setWalkinTables(data.tables || []);
    }).catch((err) => { if (!cancelled) setWalkinFeedback({ msg: err.message, type: 'error' }); });
    return () => { cancelled = true; };
  }, [showWalkinModal, walkinData.reservation_date, walkinData.time_slot, walkinData.duration_hours, token]);

  const fetchReservations = async () => {
    if (!token) return;
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams();
      if (selectedDate) params.append('date', selectedDate);
      if (selectedStatus && selectedStatus !== 'All') params.append('status', selectedStatus);
      if (searchQuery.trim()) params.append('search', searchQuery.trim());

      const res = await fetch(`/api/reservations/admin?${params.toString()}`, {
        headers: { Authorization: `Bearer ${token}` },
      });

      if (!res.ok) {
        const d = await res.json();
        throw new Error(d.error || 'Failed to fetch reservations.');
      }
      const data = await res.json();
      setReservations(data);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleSearchSubmit = (e) => {
    e.preventDefault();
    fetchReservations();
  };

  const handleStatusChange = async (resId, newStatus) => {
    try {
      const res = await fetch(`/api/reservations/admin/${resId}/status`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ status: newStatus }),
      });

      if (res.ok) {
        // Update local state smoothly
        setReservations((prev) =>
          prev.map((r) => (r.id === resId ? { ...r, status: newStatus } : r))
        );
        const mapRes = await fetch(`/api/tables/availability?date=${encodeURIComponent(selectedDate || todayStr)}&time_slot=${encodeURIComponent(mapSlot)}`, { headers: { Authorization: `Bearer ${token}` } });
        const mapData = await mapRes.json();
        if (mapRes.ok) setFloorTables(mapData.tables || []);
      } else {
        const d = await res.json();
        alert(d.error || 'Failed to update status.');
      }
    } catch (err) {
      alert('Network error updating status.');
    }
  };

  const handleWalkinSubmit = async (e) => {
    e.preventDefault();
    setWalkinFeedback({ msg: '', type: '' });
    setWalkinSubmitting(true);

    try {
      const res = await fetch('/api/reservations/admin/walkin', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(walkinData),
      });

      const data = await res.json();
      if (!res.ok) {
        setWalkinFeedback({ msg: data.error || 'Failed to record walk-in.', type: 'error' });
      } else {
        setWalkinFeedback({ msg: 'Walk-in seated successfully!', type: 'success' });
        setTimeout(() => {
          setShowWalkinModal(false);
          setWalkinFeedback({ msg: '', type: '' });
          fetchReservations();
        }, 800);
      }
    } catch (err) {
      setWalkinFeedback({ msg: 'Network error.', type: 'error' });
    } finally {
      setWalkinSubmitting(false);
    }
  };

  // Stats calculation
  const totalGuests = reservations
    .filter((r) => r.status !== 'Cancelled')
    .reduce((sum, r) => sum + r.party_size, 0);
  const countPending = reservations.filter((r) => r.status === 'Pending').length;
  const countConfirmed = reservations.filter((r) => r.status === 'Confirmed').length;
  const countSeated = reservations.filter((r) => r.status === 'Seated').length;
  const countCompleted = reservations.filter((r) => r.status === 'Completed').length;

  // Group by time_slot for Calendar/Timeline view
  const timeSlotGroups = {};
  for (const r of reservations) {
    if (!timeSlotGroups[r.time_slot]) {
      timeSlotGroups[r.time_slot] = [];
    }
    timeSlotGroups[r.time_slot].push(r);
  }
  const sortedSlots = Object.keys(timeSlotGroups).sort();
  const bookingLabels = reservationSequenceLabels(reservations);

  return (
    <div className="admin-res-container">
      {/* ── Toolbar & Filters ── */}
      <div className="admin-res-toolbar">
        <div className="admin-res-filters">
          <div className="admin-filter-item">
            <label htmlFor="filter-date">Date:</label>
            <input
              id="filter-date"
              type="date"
              value={selectedDate}
              onChange={(e) => setSelectedDate(e.target.value)}
            />
            {selectedDate && (
              <button
                type="button"
                className="btn-secondary admin-filter-clear"
                onClick={() => setSelectedDate('')}
              >
                All Dates
              </button>
            )}
          </div>

          <div className="admin-filter-item">
            <label htmlFor="filter-status">Status:</label>
            <select
              id="filter-status"
              value={selectedStatus}
              onChange={(e) => setSelectedStatus(e.target.value)}
            >
              <option value="All">All Statuses</option>
              <option value="Pending">Pending</option>
              <option value="Confirmed">Confirmed</option>
              <option value="Seated">Seated</option>
              <option value="Completed">Completed</option>
              <option value="Cancelled">Cancelled</option>
            </select>
          </div>

          <form onSubmit={handleSearchSubmit} className="admin-res-search">
            <input
              type="text"
              placeholder="Search guest or email..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="admin-res-search-input"
            />
            <button
              type="submit"
              className="btn-secondary admin-res-search-button"
            >
              Search
            </button>
          </form>
        </div>

        <div className="admin-res-actions">
          {/* View toggle */}
          <div className="admin-view-toggle">
            <button
              type="button"
              className={`admin-view-btn ${viewMode === 'list' ? 'active' : ''}`}
              onClick={() => setViewMode('list')}
            >
              📋 List View
            </button>
            <button
              type="button"
              className={`admin-view-btn ${viewMode === 'calendar' ? 'active' : ''}`}
              onClick={() => setViewMode('calendar')}
            >
              📅 Slot Grid
            </button>
          </div>

          {/* Action: Record Walk-in Party */}
          <button
            type="button"
            className="btn-primary admin-res-walkin-button"
            onClick={() => {
              setWalkinData((prev) => ({
                ...prev,
                reservation_date: selectedDate || todayStr,
              }));
              setShowWalkinModal(true);
            }}
          >
            + Record Walk-in
          </button>
        </div>
      </div>

      {/* ── Stats Summary Bar ── */}
      <div className="admin-res-stats">
        <div className="res-stat-card">
          <div className="res-stat-number">{reservations.length}</div>
          <div className="res-stat-label">Total Bookings</div>
        </div>
        <div className="res-stat-card">
          <div className="res-stat-number">{totalGuests}</div>
          <div className="res-stat-label">Total Guests</div>
        </div>
        <div className="res-stat-card">
          <div className="res-stat-number stat-pending">
            {countPending}
          </div>
          <div className="res-stat-label">Pending</div>
        </div>
        <div className="res-stat-card">
          <div className="res-stat-number stat-confirmed">
            {countConfirmed}
          </div>
          <div className="res-stat-label">Confirmed</div>
        </div>
        <div className="res-stat-card">
          <div className="res-stat-number stat-seated">
            {countSeated}
          </div>
          <div className="res-stat-label">Seated</div>
        </div>
        <div className="res-stat-card">
          <div className="res-stat-number stat-completed">
            {countCompleted}
          </div>
          <div className="res-stat-label">Completed</div>
        </div>
      </div>

      {loading && <p className="admin-res-loading">Loading reservations…</p>}
      {error && <p className="admin-res-error">{error}</p>}

      <section className="admin-floor-panel">
        <div className="admin-floor-heading">
          <div><h3>Restaurant floor map</h3><p>Table status for {selectedDate || todayStr}</p></div>
          <label className="admin-filter-item" htmlFor="floor-map-slot">Time slot:
            <select id="floor-map-slot" value={mapSlot} onChange={(e) => setMapSlot(e.target.value)}>
              {RESERVATION_TIME_SLOTS.map((slot) => <option key={slot} value={slot}>{formatReservationSlot(slot)}</option>)}
            </select>
          </label>
        </div>
        {loadingFloor ? <p>Refreshing table statuses…</p> : <ReservationFloorMap tables={floorTables} admin />}
      </section>

      {/* ── View 1: List / Table View ── */}
      {!loading && viewMode === 'list' && (
        <div className="admin-table-wrapper">
          {reservations.length === 0 ? (
            <p className="admin-res-empty">
              No reservations found matching the selected filters.
            </p>
          ) : (
            <table className="admin-res-table">
              <thead>
                <tr>
                  <th>Booking ID</th>
                  <th>Guest Name</th>
                  <th>Contact Email</th>
                  <th>Date</th>
                  <th>Time Slot</th>
                  <th>Party</th>
                  <th>Table</th>
                  <th>Requests</th>
                  <th>Status Action</th>
                </tr>
              </thead>
              <tbody>
                {reservations.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <code className="admin-res-id">{bookingLabels.get(String(r.id)) || 'Res-Date-unavailable-001'}</code>
                    </td>
                    <td>
                      <strong>{r.guest_name}</strong>
                    </td>
                    <td>
                      <a className="admin-res-email" href={`mailto:${r.guest_email}`}>
                        {r.guest_email}
                      </a>
                    </td>
                    <td className="admin-res-date">{formatReservationDate(r.reservation_date)}</td>
                    <td>
                      <strong>{formatReservationRange(String(r.start_time || r.time_slot).slice(0, 5), String(r.end_time || '').slice(0, 5) || getReservationRange(String(r.time_slot).slice(0, 5)).end)}</strong>
                    </td>
                    <td>
                      <strong>{r.party_size}</strong> {r.party_size === 1 ? 'guest' : 'guests'}
                    </td>
                    <td>{r.tables?.length ? r.tables.map((table) => `${table.zone || r.table_zone} ${table.table_number || ''}`.trim()).join(', ') : (r.table_number ? `${r.table_zone === 'Bar' ? 'Bar-' : ''}${r.table_number} · ${r.table_zone}` : 'Unassigned')}</td>
                    <td className="admin-res-requests">
                      {r.special_requests || '—'}
                    </td>
                    <td>
                      <select
                        className={`status-select status-${r.status}`}
                        value={r.status}
                        onChange={(e) => handleStatusChange(r.id, e.target.value)}
                      >
                        <option value="Pending">Pending</option>
                        <option value="Confirmed">Confirmed</option>
                        <option value="Seated">Seated</option>
                        <option value="Completed">Completed</option>
                        <option value="Cancelled">Cancelled</option>
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {/* ── View 2: Calendar / Hourly Slot Grid View ── */}
      {!loading && viewMode === 'calendar' && (
        <div className="calendar-view-container">
          <div className="calendar-day-header">
            <div>
              <h3 className="admin-res-timeline-title">
                Timeline Schedule for {selectedDate || 'All Dates'}
              </h3>
      <p className="admin-res-timeline-description">
                Visual view of booked tables organized by one-hour intervals
              </p>
            </div>
            <span className="admin-res-capacity-note">Availability is tracked by table</span>
          </div>

          {sortedSlots.length === 0 ? (
            <div className="reservation-card admin-res-empty-calendar">
              No reservations scheduled for this date.
            </div>
          ) : (
            <div className="calendar-slots-grid">
              {sortedSlots.map((slot) => {
                const parties = timeSlotGroups[slot];
                const activeParties = parties.filter((p) => ['Pending', 'Confirmed', 'Seated'].includes(p.status));
                const assignedTables = new Set(activeParties.flatMap((party) => party.table_ids?.length ? party.table_ids : (party.table_id ? [party.table_id] : [])).map(Number));
                const slotOccupancy = assignedTables.size + activeParties.filter((party) => !party.table_id && !party.table_ids?.length).length;

                return (
                  <div className="slot-block" key={slot}>
                    <div className="slot-block-header">
                      <span className="slot-block-time">🕒 {formatReservationSlot(slot)}</span>
                      <span className="slot-occupancy-pill">{slotOccupancy} reserved table{slotOccupancy === 1 ? '' : 's'}</span>
                    </div>

                    <div className="slot-reservations-list">
                      {parties.map((p) => (
                        <div className="slot-party-card" key={p.id}>
                          <div className="party-card-top">
                            <span className="party-guest-name">{p.guest_name}</span>
                            <select
                              className={`status-select status-${p.status} admin-res-calendar-status`}
                              value={p.status}
                              onChange={(e) => handleStatusChange(p.id, e.target.value)}
                            >
                              <option value="Pending">Pending</option>
                              <option value="Confirmed">Confirmed</option>
                              <option value="Seated">Seated</option>
                              <option value="Completed">Completed</option>
                              <option value="Cancelled">Cancelled</option>
                            </select>
                          </div>
                          <div className="party-card-details">
                            <span>👥 {p.party_size} guests</span>
                            <span>• {p.tables?.length ? p.tables.map((table) => `${table.zone || p.table_zone} ${table.table_number || ''}`.trim()).join(', ') : (p.table_number ? `${p.table_zone === 'Bar' ? 'Bar-' : ''}${p.table_number}` : 'Unassigned table')}</span>
                          </div>
                          {p.special_requests && (
                            <div className="admin-res-special-requests">
                              "{p.special_requests}"
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ── Walk-in Modal ── */}
      {showWalkinModal && (
        <div className="modal-backdrop">
          <div className="walkin-modal-content">
            <h3>Record Walk-in Party</h3>
            <p className="admin-res-walkin-description">
              Directly assign table capacity to walk-in guests with real-time capacity check.
            </p>

            <form onSubmit={handleWalkinSubmit}>
              <div className="res-form-grid">
                <div className="res-form-group">
                  <label htmlFor="w-name">Guest Name</label>
                  <input
                    id="w-name"
                    type="text"
                    required
                    value={walkinData.guest_name}
                    onChange={(e) => setWalkinData({ ...walkinData, guest_name: e.target.value })}
                  />
                </div>

                <div className="res-form-group">
                  <label htmlFor="w-date">Date</label>
                  <input
                    id="w-date"
                    type="date"
                    required
                    min={todayStr}
                    value={walkinData.reservation_date}
                    onChange={(e) =>
                      setWalkinData({ ...walkinData, reservation_date: e.target.value })
                    }
                  />
                </div>

                <div className="res-form-group">
                  <label htmlFor="w-slot">Hourly walk-in slot</label>
                  <select id="w-slot" required value={walkinData.time_slot} onChange={(e) => setWalkinData({ ...walkinData, time_slot: e.target.value, duration_hours: 1 })}>{RESERVATION_TIME_SLOTS.map((slot) => <option key={slot} value={slot}>{formatReservationSlot(slot)}</option>)}</select>
                </div>
                <div className="res-form-group"><label htmlFor="w-duration">Duration (hours)</label><select id="w-duration" value={walkinData.duration_hours} onChange={(e) => setWalkinData((prev) => ({ ...prev, duration_hours: Number(e.target.value) }))}>{[1, 2, 3, 4].filter((hours) => Number(walkinData.time_slot.slice(0, 2)) + hours <= 22).map((hours) => <option key={hours} value={hours}>{hours}</option>)}</select></div>

                <div className="res-form-group">
                  <label htmlFor="w-status">Initial Status</label>
                  <select
                    id="w-status"
                    value={walkinData.status}
                    onChange={(e) => setWalkinData({ ...walkinData, status: e.target.value })}
                  >
                    <option value="Seated">Seated (Active)</option>
                    <option value="Confirmed">Confirmed</option>
                  </select>
                </div>

                <div className="res-form-group span-full">
                  <label htmlFor="w-notes">Notes</label>
                  <input
                    id="w-notes"
                    type="text"
                    value={walkinData.special_requests}
                    onChange={(e) =>
                      setWalkinData({ ...walkinData, special_requests: e.target.value })
                    }
                  />
                </div>
              </div>

              <section className="walkin-table-selection">
                <h4>Select an available table</h4>
                <ReservationFloorMap
                  tables={walkinTables}
                  selectedIds={selectedWalkinTables.map((table) => Number(table.id))}
                  onSelect={(table) => {
                    setSelectedWalkinTables((current) => {
                      const next = current.some((item) => Number(item.id) === Number(table.id))
                        ? current.filter((item) => Number(item.id) !== Number(table.id)) : [...current, table];
                      const capacity = next.reduce((sum, item) => sum + Number(item.capacity || 0), 0);
                      setWalkinData((prev) => ({ ...prev, table_ids: next.map((item) => Number(item.id)), party_size: Math.min(Number(prev.party_size) || 1, capacity) || '' }));
                      return next;
                    });
                  }}
                />
                {selectedWalkinTables.length > 0 && (
                  <div className="res-form-group selected-table-guests">
                    <label htmlFor="w-size">Guests · {selectedWalkinTables.map((table) => `${table.zone} ${table.table_number}`).join(', ')} (combined maximum {walkinMaxGuests} seats)</label>
                    <input
                      id="w-size"
                      type="number"
                      min="1"
                      max={walkinMaxGuests}
                      required
                      value={walkinData.party_size}
                      onChange={(event) => setWalkinData((prev) => ({ ...prev, party_size: event.target.value === '' ? '' : Math.min(Number(event.target.value), walkinMaxGuests) }))}
                      onBlur={() => setWalkinData((prev) => ({ ...prev, party_size: Math.min(Number(prev.party_size) || 1, walkinMaxGuests) }))}
                    />
                  </div>
                )}
              </section>

              {walkinFeedback.msg && (
                <div className={`res-feedback admin-res-feedback ${walkinFeedback.type}`}>
                  {walkinFeedback.msg}
                </div>
              )}

              <div className="modal-btn-row">
                <button type="submit" className="btn-primary" disabled={walkinSubmitting || !selectedWalkinTables.length || !walkinData.party_size || walkinData.party_size > walkinMaxGuests}>
                  {walkinSubmitting ? 'Recording…' : 'Confirm & Seat Walk-in'}
                </button>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => setShowWalkinModal(false)}
                >
                  Cancel
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
