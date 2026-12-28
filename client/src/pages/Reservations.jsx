import React, { useState, useEffect, useContext } from 'react';
import { AuthContext } from '../context/AuthContext';
import { Link } from 'react-router-dom';
import ReservationFloorMap from '../components/ReservationFloorMap';
import AuthModal from './AuthModal';
import { evaluateMultiTableMinimums, formatReservationRange, formatShiftDescription, getLocalReservationDate, getRecommendedTables, isReservationShiftInPast, RESERVATION_SHIFT_LIST } from '../utils/reservationSlots';
import { readJsonResponse } from '../utils/readJsonResponse';
import '../assets/style/reservations.css';

export default function Reservations() {
  const { user, token, handleAuthFailure } = useContext(AuthContext);
  const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);

  useEffect(() => {
  window.scrollTo(0, 0);
  }, []);

  // Form state
  const [currentTime, setCurrentTime] = useState(() => new Date());
  const todayStr = getLocalReservationDate(currentTime);

  useEffect(() => {
    const timer = setInterval(() => setCurrentTime(new Date()), 30000);
    return () => clearInterval(timer);
  }, []);
  const [formData, setFormData] = useState({
    guest_name: user?.name || '',
    guest_email: user?.email || '',
    reservation_date: todayStr,
    shift: '',
    party_size: '',
    special_requests: '',
  });

  // Keep guest info updated if user signs in
  useEffect(() => {
    if (user) {
      setFormData((prev) => ({
        ...prev,
        guest_name: prev.guest_name || user.name || '',
        guest_email: prev.guest_email || user.email || '',
      }));
    }
  }, [user]);

  // Availability state
  const [availability, setAvailability] = useState([]);
  const [loadingSlots, setLoadingSlots] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState({ msg: '', type: '' });
  const [confirmedBooking, setConfirmedBooking] = useState(null);
  const [tableAvailability, setTableAvailability] = useState([]);
  const [selectedTables, setSelectedTables] = useState([]);
  const maxGuests = selectedTables.reduce((total, table) => total + Number(table.capacity || 0), 0);
  const minimumEvaluation = evaluateMultiTableMinimums(selectedTables, Number(formData.party_size));
  const minimumGuests = minimumEvaluation.min_guests_required;
  const belowMinimum = selectedTables.length > 0 && Number(formData.party_size) <= maxGuests && !minimumEvaluation.valid;
  const recommendedTables = getRecommendedTables(tableAvailability, Number(formData.party_size));
  const [loadingTables, setLoadingTables] = useState(false);
  // Merge the fixed shift definitions with the server-reported availability counts.
  const shiftOptions = RESERVATION_SHIFT_LIST.map((shiftDef) => {
    const info = availability.find((item) => item.code === shiftDef.code) || {};
    return {
      ...shiftDef,
      available: Number(info.available_tables ?? 0),
      total_tables: Number(info.total_tables ?? 0),
      isPast: isReservationShiftInPast(formData.reservation_date, shiftDef, currentTime),
    };
  });

  useEffect(() => {
    if (formData.shift && isReservationShiftInPast(formData.reservation_date, formData.shift, currentTime)) {
      setFormData((current) => ({ ...current, shift: '' }));
      setSelectedTables([]);
    }
  }, [formData.reservation_date, formData.shift, currentTime]);

  // Fetch slot availability whenever reservation_date changes
  useEffect(() => {
    fetchAvailability(formData.reservation_date);
  }, [formData.reservation_date]);

  useEffect(() => {
    setSelectedTables([]);
    setTableAvailability([]);
    if (!formData.reservation_date || !formData.shift) return;
    let cancelled = false;
    setLoadingTables(true);
    let firstLoad = true;
    const refreshTables = async () => {
      try {
        const params = new URLSearchParams({ date: formData.reservation_date, shift: formData.shift });
        const res = await fetch(`/api/tables/availability?${params}`);
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Unable to load table availability.');
        if (!cancelled) {
          const nextTables = data.tables || [];
          setTableAvailability(nextTables);
          setSelectedTables((current) => {
            const next = current.filter((selected) => nextTables.some((table) => Number(table.id) === Number(selected.id) && table.table_status === 'Free'));
            const capacity = next.reduce((sum, table) => sum + Number(table.capacity || 0), 0);
            setFormData((prev) => ({ ...prev, party_size: Math.min(Number(prev.party_size) || 1, capacity) || '' }));
            return next;
          });
        }
      } catch (error) {
        if (!cancelled) setFeedback({ msg: error.message, type: 'error' });
      } finally {
        if (!cancelled && firstLoad) setLoadingTables(false);
        firstLoad = false;
      }
    };
    refreshTables();
    const refreshTimer = setInterval(refreshTables, 15000);
    return () => { cancelled = true; clearInterval(refreshTimer); };
  }, [formData.reservation_date, formData.shift]);

  const fetchAvailability = async (date) => {
    if (!date) return;
    setLoadingSlots(true);
    try {
      const res = await fetch(`/api/reservations/availability?date=${date}`);
      if (res.ok) {
        const data = await res.json();
        setAvailability(data.shifts || []);
      }
    } catch (err) {
      console.error('Failed to load shift availability:', err);
    } finally {
      setLoadingSlots(false);
    }
  };

  const handleInputChange = (e) => {
    const { name, value } = e.target;
    setFormData((prev) => ({ ...prev, [name]: value }));
    // If date changed, reset shift selection
    if (name === 'reservation_date') {
      setFormData((prev) => ({ ...prev, shift: '' }));
    }
  };

  const handleShiftSelect = (shiftCode) => {
    setFormData((prev) => ({ ...prev, shift: shiftCode, party_size: '' }));
    setSelectedTables([]);
    setFeedback({ msg: '', type: '' });
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setFeedback({ msg: '', type: '' });

    if (!token) {
      setFeedback({ msg: 'Please log in or create an account to reserve a table.', type: 'error' });
      setIsAuthModalOpen(true);
      return;
    }

    if (!formData.shift) {
      setFeedback({ msg: 'Please choose a lunch or dinner shift.', type: 'error' });
      return;
    }
    if (!selectedTables.length) {
      setFeedback({ msg: 'Please choose an available table from the floor map.', type: 'error' });
      return;
    }
    if (!formData.party_size || !minimumEvaluation.valid || Number(formData.party_size) > maxGuests) {
      setFeedback({ msg: `Guests cannot be allocated to meet every selected table's minimum. Choose a recommended table or adjust your guests.`, type: 'error' });
      return;
    }

    setSubmitting(true);
    try {
      const headers = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      };

      const res = await fetch('/api/reservations', {
        method: 'POST',
        headers,
        body: JSON.stringify({ ...formData, table_ids: selectedTables.map((table) => Number(table.id)) }),
      });

      if (handleAuthFailure(res)) return;
      const data = await readJsonResponse(res);
      if (!res.ok) {
        setFeedback({ msg: data.error || 'Failed to complete reservation.', type: 'error' });
        fetchAvailability(formData.reservation_date);
        const query = new URLSearchParams({ date: formData.reservation_date, shift: formData.shift });
        fetch(`/api/tables/availability?${query}`)
          .then(async (tableRes) => {
            const tableData = await readJsonResponse(tableRes);
            if (tableRes.ok) setTableAvailability(tableData.tables || []);
          })
          .catch(() => {});
        if (data.code !== 'BELOW_MIN_SEATS') setSelectedTables([]);
      } else {
        setConfirmedBooking({
          ...data.reservation,
          tables: selectedTables.map(({ id, table_number, zone, capacity }) => ({ table_id: id, table_number, zone, capacity })),
        });
        setFeedback({
          msg: `Table reserved successfully for ${formData.reservation_date} · ${formatShiftDescription(data.reservation) || formatShiftDescription(formData.shift) || 'selected shift'}.`,
          type: 'success',
        });
        // Refresh shift availability
        fetchAvailability(formData.reservation_date);
      }
    } catch (err) {
      setFeedback({ msg: 'Network error. Please try again later.', type: 'error' });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="reservation-page">
      <div className="reservation-container">
        <div className="reservation-header">
          {/* <h1>Reserve Your Table</h1>
          <p>
            Experience artisan dining at FreshBite. Book your spot in real-time with instant capacity verification.
          </p> */}
        </div>

        {confirmedBooking ? (
          <div className="reservation-card reservation-confirmation">
            <div className="reservation-confirmation-icon"></div>
            <h2 className="reservation-confirmation-title">Reservation Confirmed!</h2>
            <p className="reservation-confirmation-intro">
              We look forward to welcoming you, <strong>{confirmedBooking.guest_name}</strong>!
            </p>

            <div className="reservation-confirmation-details">
              <p>
                <strong>Date &amp; Shift:</strong> {confirmedBooking.reservation_date} · {formatShiftDescription(confirmedBooking) || (confirmedBooking.shift ? formatReservationRange(confirmedBooking.start_time, confirmedBooking.end_time) : 'Shift unavailable')}
              </p>
              <p>
                <strong>Party Size:</strong> {confirmedBooking.party_size} Guests
              </p>
              {(confirmedBooking.tables?.length > 0 || confirmedBooking.table_number) && (
                <p><strong>Table{confirmedBooking.tables?.length > 1 ? 's' : ''}:</strong> {confirmedBooking.tables?.length
                  ? confirmedBooking.tables.map((table) => `${table.zone} ${table.table_number}`).join(', ')
                  : `${confirmedBooking.table_zone} ${confirmedBooking.table_number}`}</p>
              )}
              <p className="reservation-confirmation-status">
                <strong>Status:</strong>{' '}
                <span className="res-status-badge status-Confirmed">
                  {confirmedBooking.status}
                </span>
              </p>
            </div>

            <div className="reservation-confirmation-actions">
              <button
                className="res-book-another-btn"
                onClick={() => {
                  setConfirmedBooking(null);
                  setFormData((prev) => ({ ...prev, shift: '', party_size: '', special_requests: '' }));
                  setSelectedTables([]);
                }}
              >
                Book Another Table
              </button>
              {user && (
                <Link to="/profile" className="tracker-back-btn reservation-profile-link">
                  View in My Profile
                </Link>
              )}
            </div>
          </div>
        ) : (
          <div className="reservation-card">
          <h2>Guest Details</h2>

            <form onSubmit={handleSubmit} noValidate>
              <div className="res-form-grid">
                <div className="res-form-group">
                  <label htmlFor="guest_name">Full Name *</label>
                  <input
                    id="guest_name"
                    name="guest_name"
                    type="text"
                    required
                    placeholder="e.g. Maya Sharma"
                    value={formData.guest_name}
                    onChange={handleInputChange}
                  />
                </div>

                <div className="res-form-group">
                  <label htmlFor="guest_email">Email Address *</label>
                  <input
                    id="guest_email"
                    name="guest_email"
                    type="email"
                    required
                    placeholder="e.g. maya@example.com"
                    value={formData.guest_email}
                    onChange={handleInputChange}
                  />
                </div>

                <div className="res-form-group">
                  <label htmlFor="reservation_date">Date of Visit *</label>
                  <input
                    id="reservation_date"
                    name="reservation_date"
                    type="date"
                    min={todayStr}
                    required
                    value={formData.reservation_date}
                    onChange={handleInputChange}
                  />
                </div>

                <div className="res-form-group">
                  <label htmlFor="special_requests">Special Requests / Occasion</label>
                  <input
                    id="special_requests"
                    name="special_requests"
                    type="text"
                    placeholder="e.g. Anniversary, high chair, quiet corner"
                    value={formData.special_requests}
                    onChange={handleInputChange}
                  />
                </div>
              </div>

              {/* -- Two-Shift Availability Selector -- */}
              <div className="slots-section">
                <div className="slots-header">
                  <h3>
                    Choose a shift for {formData.reservation_date}
                  </h3>
                  <div className="slots-legend">
                    <span className="legend-item">
                      <span className="legend-dot available" /> Available
                    </span>
                    <span className="legend-item">
                      <span className="legend-dot filling" /> Few Tables Left
                    </span>
                    <span className="legend-item">
                      <span className="legend-dot full" /> Full / Unavailable
                    </span>
                  </div>
                </div>

                {loadingSlots ? (
                  <p className="reservation-slots-loading">Checking live shift availability…</p>
                ) : (
                  <div className="slots-grid slots-grid--shifts">
                    {shiftOptions.map((shift) => {
                      const isSelected = formData.shift === shift.code;
                      const isLow = shift.available > 0 && shift.available <= 3;
                      const isFull = shift.available === 0 || shift.isPast;

                      return (
                        <button
                          key={shift.code}
                          type="button"
                          className={`slot-btn slot-btn--shift ${isSelected ? 'selected' : ''} ${
                            isFull ? 'slot-full' : ''
                          }`}
                          disabled={isFull}
                          onClick={() => handleShiftSelect(shift.code)}
                          title={`${shift.name} (${shift.label}): ${shift.available} tables left of ${shift.total_tables}`}
                        >
                          <span className="slot-shift-name">{shift.name}</span>
                          <span className="slot-time">{shift.label}</span>
                          <span className={`slot-seats ${isLow ? 'low-seats' : ''}`}>
                            {shift.isPast
                              ? 'Passed'
                              : shift.available === 0
                                ? 'Full'
                                : `${shift.available} table${shift.available === 1 ? '' : 's'}`}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {formData.shift && (
                <section className="slots-section" aria-live="polite">
                  <div className="slots-header">
                    <h3>Choose your table · {formatShiftDescription(formData.shift)}</h3>
                    {selectedTables.length > 0 && <span>Combined capacity: {maxGuests} seats</span>}
                  </div>
                  {loadingTables ? <p className="reservation-slots-loading">Loading table availability…</p> : (
                    <ReservationFloorMap
                      tables={tableAvailability}
                      shift={formData.shift}
                      selectedIds={selectedTables.map((table) => Number(table.id))}
                      recommendedIds={belowMinimum ? recommendedTables.map((table) => Number(table.id)) : []}
                      belowMinimumIds={belowMinimum ? minimumEvaluation.below_minimum_table_ids.map(Number) : []}
                      onSelect={(table) => {
                        setSelectedTables((current) => {
                          const next = current.some((item) => Number(item.id) === Number(table.id))
                            ? current.filter((item) => Number(item.id) !== Number(table.id)) : [...current, table];
                          const capacity = next.reduce((sum, item) => sum + Number(item.capacity || 0), 0);
                          setFormData((prev) => ({ ...prev, party_size: Math.min(Number(prev.party_size) || 1, capacity) || '' }));
                          return next;
                        });
                      }}
                    />
                  )}
                  {/* {belowMinimum && <div className="reservation-minimum-banner" role="alert">
                    <p>Guests cannot be allocated to meet every selected table’s minimum. Choose a recommended free table, or adjust guests, shift, or date.</p>
                    {minimumEvaluation.table_minimum_shortfalls.map((detail) => {
                      const table = selectedTables.find((item) => Number(item.id) === Number(detail.table_id));
                      return <p key={detail.table_id}>{table ? `${table.zone} ${table.table_number}` : `Table ${detail.table_id}`}: {detail.assigned_guests} guests assigned; needs {detail.min_guests_required} (short by {detail.shortfall}).</p>;
                    })}
                    {recommendedTables.map((table) => <button type="button" key={table.id} onClick={() => setSelectedTables([table])}>Use {table.zone} {table.table_number} · {table.capacity} seats</button>)}
                    {!recommendedTables.length && <span>No suitable free tables are available for this party size.</span>}
                  </div>} */}
                  {selectedTables.length > 0 && (
                    <div className="res-form-group selected-table-guests">
                      <label htmlFor="selected-table-party">Guests · {selectedTables.map((table) => `${table.zone} ${table.table_number}`).join(', ')} (combined maximum {maxGuests} seats)</label>
                      <input
                        id="selected-table-party"
                        type="number"
                        // min={minimumGuests}
                        // max={maxGuests}
                        required
                        value={formData.party_size}
                        onChange={(event) => setFormData((prev) => ({ ...prev, party_size: event.target.value === '' ? '' : Math.max(1, Math.min(Number(event.target.value), maxGuests)) }))}
                        onBlur={() => setFormData((prev) => ({ ...prev, party_size: Math.max(1, Math.min(Number(prev.party_size) || 1, maxGuests)) }))}
                      />
                    </div>
                  )}
                </section>
              )}

              {feedback.msg && (
                <div className={`res-feedback ${feedback.type}`}>{feedback.msg}</div>
              )}

              <button
                type="submit"
                className="res-submit-btn"
                disabled={submitting || !formData.shift || !selectedTables.length || loadingTables || !formData.party_size || !minimumEvaluation.valid || formData.party_size > maxGuests}
              >
                {submitting
                  ? 'Confirming Table…'
                  : `Reserve Table for ${formData.party_size} Guest${
                      formData.party_size > 1 ? 's' : ''
                    } at ${formData.shift ? formatShiftDescription(formData.shift) : '...'}`}
              </button>
            </form>
          </div>
        )}
      </div>
      <AuthModal isOpen={isAuthModalOpen} onClose={() => setIsAuthModalOpen(false)} />
    </main>
  );
}
