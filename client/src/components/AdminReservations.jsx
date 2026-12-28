import AssetIcon from './AssetIcon.jsx';
import React, { useContext, useEffect, useMemo, useState } from 'react';
import { AuthContext } from '../context/AuthContext';
import { readJsonResponse } from '../utils/readJsonResponse';
import '../assets/style/reservations.css';
import ReservationFloorMap from './ReservationFloorMap';
import { formatShiftDescription, getLocalReservationDate, normalizeShiftCode, RESERVATION_SHIFT_LIST } from '../utils/reservationSlots';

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

export default function AdminReservations({ token, endpointBase = '/api/reservations/admin', handleAuthFailure: authFailureProp }) {
  const { token: contextToken, handleAuthFailure: contextAuthFailure } = useContext(AuthContext);
  const authToken = token || contextToken;
  const onAuthFailure = authFailureProp || contextAuthFailure;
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
  const [mapShift, setMapShift] = useState('lunch');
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
    shift: 'lunch',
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
  }, [selectedDate, selectedStatus, authToken]);

  useEffect(() => {
    if (!authToken) return;
    let cancelled = false;
    const date = selectedDate || todayStr;
    const refreshFloor = async () => {
      setLoadingFloor(true);
      try {
        const res = await fetch(`/api/tables/availability?date=${encodeURIComponent(date)}&shift=${encodeURIComponent(mapShift)}`, {
          headers: { Authorization: `Bearer ${authToken}` },
        });
        if (onAuthFailure(res)) return;
        const data = await readJsonResponse(res);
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
  }, [selectedDate, mapShift, authToken]);

  useEffect(() => {
    if (!showWalkinModal) return;
    let cancelled = false;
    setWalkinData((prev) => ({ ...prev, table_ids: [], party_size: '' }));
    setSelectedWalkinTables([]);
    setWalkinTables([]);
    if (!walkinData.reservation_date || !walkinData.shift) {
      return () => { cancelled = true; };
    }
    fetch(`/api/tables/availability?date=${encodeURIComponent(walkinData.reservation_date)}&shift=${encodeURIComponent(walkinData.shift)}`, {
      headers: { Authorization: `Bearer ${authToken}` },
    }).then(async (res) => {
      if (onAuthFailure(res)) return;
      const data = await readJsonResponse(res);
      if (!res.ok) throw new Error(data.error || 'Failed to load table availability.');
      if (!cancelled) setWalkinTables(data.tables || []);
    }).catch((err) => { if (!cancelled) setWalkinFeedback({ msg: err.message, type: 'error' }); });
    return () => { cancelled = true; };
  }, [showWalkinModal, walkinData.reservation_date, walkinData.shift, authToken]);

  const fetchReservations = async () => {
    if (!authToken) return;
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams();
      if (selectedDate) params.append('date', selectedDate);
      if (selectedStatus && selectedStatus !== 'All') params.append('status', selectedStatus);
      if (searchQuery.trim()) params.append('search', searchQuery.trim());

      const res = await fetch(`${endpointBase}?${params.toString()}`, {
        headers: { Authorization: `Bearer ${authToken}` },
      });
      if (onAuthFailure(res)) return;

      const data = await readJsonResponse(res);
      if (!res.ok) {
        throw new Error(data.error || 'Failed to fetch reservations.');
      }
      setReservations(Array.isArray(data) ? data : []);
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
      const res = await fetch(`${endpointBase}/${resId}/status`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({ status: newStatus }),
      });
      if (onAuthFailure(res)) return;
      const data = await readJsonResponse(res);

      if (res.ok) {
        setReservations((prev) =>
          prev.map((r) => (r.id === resId ? { ...r, status: newStatus } : r))
        );
        const mapRes = await fetch(`/api/tables/availability?date=${encodeURIComponent(selectedDate || todayStr)}&shift=${encodeURIComponent(mapShift)}`, { headers: { Authorization: `Bearer ${authToken}` } });
        if (onAuthFailure(mapRes)) return;
        const mapData = await readJsonResponse(mapRes);
        if (mapRes.ok) setFloorTables(mapData.tables || []);
      } else {
        alert(data.error || 'Failed to update status.');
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
      const res = await fetch(`${endpointBase}/walkin`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify(walkinData),
      });
      if (onAuthFailure(res)) return;

      const data = await readJsonResponse(res);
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

  // Group same-day reservations into one row across lunch & dinner shifts
  const timelineRows = useMemo(() => {
    const byDate = new Map();

    for (const r of reservations) {
      const shiftKey = normalizeShiftCode(r) || 'unassigned';
      const dateKey = reservationCalendarDay(r.reservation_date) || 'undated';

      if (!byDate.has(dateKey)) {
        byDate.set(dateKey, { dateKey, shifts: {} });
      }
      const row = byDate.get(dateKey);
      (row.shifts[shiftKey] ||= []).push(r);
    }

    return Array.from(byDate.values()).sort((a, b) => {
      if (a.dateKey === 'undated') return 1;
      if (b.dateKey === 'undated') return -1;
      return b.dateKey.localeCompare(a.dateKey);
    });
  }, [reservations]);

  const bookingLabels = reservationSequenceLabels(reservations);

  return (
    <div className="admin-res-container">
      {/* -- Toolbar & Filters -- */}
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
              List View
            </button>
            <button
              type="button"
              className={`admin-view-btn ${viewMode === 'calendar' ? 'active' : ''}`}
              onClick={() => setViewMode('calendar')}
            >
              <AssetIcon name="calendar" /> Shift Grid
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

      {/* -- Stats Summary Bar -- */}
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
          <label className="admin-filter-item" htmlFor="floor-map-shift">Shift:
            <select id="floor-map-shift" value={mapShift} onChange={(e) => setMapShift(e.target.value)}>
              {RESERVATION_SHIFT_LIST.map((shift) => <option key={shift.code} value={shift.code}>{shift.name} · {shift.label}</option>)}
            </select>
          </label>
        </div>
        {loadingFloor ? <p>Refreshing table statuses…</p> : <ReservationFloorMap tables={floorTables} shift={mapShift} admin />}
      </section>

      {/* -- View 1: List / Table View -- */}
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
                  <th>Shift</th>
                  <th>Party</th>
                  <th>Table</th>
                  <th>Assigned Waiter</th>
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
                      <strong>{formatShiftDescription(r) || 'Shift unavailable'}</strong>
                    </td>
                    <td>
                      <strong>{r.party_size}</strong> {r.party_size === 1 ? 'guest' : 'guests'}
                    </td>
                    <td>{r.tables?.length ? r.tables.map((table) => `${table.zone || r.table_zone} ${table.table_number || ''}`.trim()).join(', ') : (r.table_number ? `${r.table_zone === 'Bar' ? 'Bar-' : ''}${r.table_number} · ${r.table_zone}` : 'Unassigned')}</td>
                    <td className="admin-res-waiter">
                      <strong>{r.assigned_waiter_name || 'Unassigned'}</strong>
                      {Array.isArray(r.takeover_history) && r.takeover_history.length > 0 && (
                        <details className="admin-res-takeover">
                          <summary>{r.takeover_history.length} handover{r.takeover_history.length === 1 ? '' : 's'}</summary>
                          <ul>
                            {r.takeover_history.map((log) => (
                              <li key={log.id}>
                                <div>
                                  <strong>{log.new_waiter_name || 'Waiter'}</strong>
                                  {log.previous_waiter_name ? ` took over from ${log.previous_waiter_name}` : ' was assigned to this table'}
                                </div>
                                {log.note && <div className="admin-res-takeover-note">Note: {log.note}</div>}
                                <span>
                                  {log.created_at ? new Date(log.created_at).toLocaleString() : ''}
                                  {log.acted_by_name && log.acted_by_name !== log.new_waiter_name ? ` · logged by ${log.acted_by_name}` : ''}
                                </span>
                              </li>
                            ))}
                          </ul>
                        </details>
                      )}
                    </td>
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

      {/* -- View 2: Calendar / Shift Grid View -- */}
      {!loading && viewMode === 'calendar' && (
        <div className="calendar-view-container">
          <div className="calendar-day-header">
            <div>
              <h3 className="admin-res-timeline-title">
                Timeline Schedule for {selectedDate ? formatReservationDate(selectedDate) : 'All Dates'}
              </h3>
              <p className="admin-res-timeline-description">
                Same-day reservations aligned in one row across lunch and dinner shifts
              </p>
            </div>
            <span className="admin-res-capacity-note">Availability is tracked by table</span>
          </div>

          {timelineRows.length === 0 ? (
            <div className="reservation-card admin-res-empty-calendar">
              No reservations scheduled for this date.
            </div>
          ) : (
            <div className="timeline-matrix">
              <div className="timeline-matrix-head" aria-hidden="true">
                <span>Date</span>
                <span> Lunch · 11:00 AM – 4:00 PM</span>
                <span> Dinner · 7:00 PM – 11:00 PM</span>
              </div>

              {timelineRows.map(({ dateKey, shifts }) => {
                const totalRowBookings = (shifts.lunch?.length || 0) + (shifts.dinner?.length || 0) + (shifts.unassigned?.length || 0);
                const shiftKeys = shifts.unassigned?.length ? ['lunch', 'dinner', 'unassigned'] : ['lunch', 'dinner'];

                return (
                  <section className="timeline-day-row" key={dateKey}>
                    <div className="timeline-day-label">
                      <strong>{dateKey === 'undated' ? 'Date unavailable' : formatReservationDate(dateKey)}</strong>
                      <span>{totalRowBookings} booking{totalRowBookings === 1 ? '' : 's'}</span>
                    </div>

                    {shiftKeys.map((shiftKey) => {
                      const parties = shifts[shiftKey] || [];
                      const activeParties = parties.filter((p) => ['Pending', 'Confirmed', 'Seated'].includes(p.status));
                      const assignedTables = new Set(activeParties.flatMap((party) => party.table_ids?.length ? party.table_ids : (party.table_id ? [party.table_id] : [])).map(Number));
                      const slotOccupancy = assignedTables.size + activeParties.filter((party) => !party.table_id && !party.table_ids?.length).length;

                      return (
                        <div className="slot-block" key={shiftKey}>
                          <div className="slot-block-header">
                            <span className="slot-block-time">{formatShiftDescription(shiftKey) || 'Shift unavailable'}</span>
                            <span className="slot-occupancy-pill">{slotOccupancy} reserved table{slotOccupancy === 1 ? '' : 's'}</span>
                          </div>

                          {parties.length === 0 ? (
                            <div className="slot-empty-cell">No bookings</div>
                          ) : (
                            <div className="slot-reservations-list">
                              {parties.map((p) => {
                                const tableLabel = p.tables?.length
                                  ? p.tables.map((table) => `${table.zone || p.table_zone} ${table.table_number || ''}`.trim()).join(', ')
                                  : (p.table_number ? `${p.table_zone === 'Bar' ? 'Bar-' : ''}${p.table_number}` : 'Unassigned table');

                                return (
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
                                      <span>&bull; {tableLabel}</span>
                                      {p.assigned_waiter_name && <span className="party-waiter-chip">Waiter: {p.assigned_waiter_name}</span>}
                                    </div>
                                    {p.special_requests && (
                                      <div className="admin-res-special-requests">
                                        "{p.special_requests}"
                                      </div>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </section>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* -- Walk-in Modal -- */}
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
                  <label htmlFor="w-shift">Shift</label>
                  <select id="w-shift" required value={walkinData.shift} onChange={(e) => setWalkinData({ ...walkinData, shift: e.target.value })}>
                    {RESERVATION_SHIFT_LIST.map((shift) => <option key={shift.code} value={shift.code}>{shift.name} · {shift.label}</option>)}
                  </select>
                </div>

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
                  shift={walkinData.shift}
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

