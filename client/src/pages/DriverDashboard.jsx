import React, { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { GoogleMap, OverlayView, Polyline, useLoadScript } from '@react-google-maps/api';
import restaurantIcon from '../assets/icons/restaurant-icon.svg';
import deliveryBikeIcon from '../assets/icons/food-bike-delivery-icon.svg';
import homeIcon from '../assets/icons/home-icon.svg';
import { AuthContext } from '../context/AuthContext';
import { readJsonResponse } from '../utils/readJsonResponse';
import { validCalendarDay } from '../utils/dailySequenceLabels';
import '../assets/style/profile.css';

const FAILURE_REASONS = [
  'Customer not available',
  'Missing/destroyed one or more item',
  'Wrong order',
];

const CAFE_LOCATION = { lat: 15.48, lng: 73.808 };
const CHART_WIDTH = 900;
const CHART_HEIGHT = 340;
const CHART_MARGIN = { top: 25, right: 24, bottom: 54, left: 66 };

function formatCurrency(value) {
  return `₹${(Number(value) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function dateKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function localDateFromKey(key) {
  const match = String(key || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12);
  return Number.isNaN(date.getTime()) ? null : date;
}

function buildChartRows(analytics, range) {
  const source = range === 'daily' ? analytics?.daily || [] : analytics?.weekly || [];
  const values = new Map(source.map((row) => [range === 'daily' ? row.date : row.week_start, row]));
  const today = new Date();
  today.setHours(12, 0, 0, 0);
  const dates = [];
  if (range === 'daily') {
    for (let offset = 6; offset >= 0; offset -= 1) {
      const date = new Date(today);
      date.setDate(date.getDate() - offset);
      dates.push(date);
    }
  } else {
    const monday = new Date(today);
    monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
    for (let offset = 7; offset >= 0; offset -= 1) {
      const date = new Date(monday);
      date.setDate(date.getDate() - offset * 7);
      dates.push(date);
    }
  }
  return dates.map((date) => {
    const key = dateKey(date);
    const row = values.get(key) || {};
    return {
      key,
      date,
      label: date.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }),
      period: range === 'weekly'
        ? `Week of ${date.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' })}`
        : date.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }),
      earnings: Number(row.earnings) || 0,
      fees: Number(row.fees) || 0,
      tips: Number(row.tips) || 0,
      deliveries: Number(row.deliveries) || 0,
    };
  });
}

function currencyTick(value) {
  if (value === 0) return '₹0';
  if (value >= 1000 && value % 1000 === 0) return `₹${value / 1000}k`;
  return `₹${value.toLocaleString('en-IN')}`;
}

function EarningsAreaChart({ rows, range }) {
  const [activeIndex, setActiveIndex] = useState(null);
  const plotLeft = CHART_MARGIN.left;
  const plotRight = CHART_WIDTH - CHART_MARGIN.right;
  const plotTop = CHART_MARGIN.top;
  const plotBottom = CHART_HEIGHT - CHART_MARGIN.bottom;
  const plotHeight = plotBottom - plotTop;
  const maxEarnings = Math.max(0, ...rows.map((row) => row.earnings));
  const tickStep = Math.max(500, Math.ceil((maxEarnings / 3) / 500) * 500);
  const maxY = tickStep * 3;
  const points = rows.map((row, index) => ({
    ...row,
    x: plotLeft + (rows.length <= 1 ? 0 : (index / (rows.length - 1)) * (plotRight - plotLeft)),
    y: plotBottom - (row.earnings / maxY) * plotHeight,
  }));
  const linePath = points.map((point, index) => `${index === 0 ? 'M' : 'L'} ${point.x} ${point.y}`).join(' ');
  const areaPath = points.length
    ? `${linePath} L ${points[points.length - 1].x} ${plotBottom} L ${points[0].x} ${plotBottom} Z`
    : '';
  const average = rows.length ? rows.reduce((sum, row) => sum + row.earnings, 0) / rows.length : 0;
  const averageY = plotBottom - (average / maxY) * plotHeight;
  const selected = activeIndex === null ? null : points[activeIndex];
  const selectedSide = activeIndex === 0 ? 'left' : activeIndex === points.length - 1 ? 'right' : 'center';
  const tooltipClass = selected
    ? `driver-chart-tooltip driver-chart-tooltip--${selectedSide}${selected.y < 95 ? ' driver-chart-tooltip--below' : ''}`
    : '';

  return <div className="driver-chart-plot" onMouseLeave={() => setActiveIndex(null)}>
    <svg className="driver-chart-svg" viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`} role="img" aria-label={`${range === 'daily' ? 'Daily' : 'Weekly'} delivery earnings area chart`}>
      <defs>
        <linearGradient id="driver-earnings-area" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stopColor="#15803d" stopOpacity="0.24" />
          <stop offset="100%" stopColor="#15803d" stopOpacity="0.015" />
        </linearGradient>
      </defs>
      {[0, 1, 2, 3].map((tick) => {
        const value = tickStep * tick;
        const y = plotBottom - (value / maxY) * plotHeight;
        return <g key={tick}>
          <line x1={plotLeft} x2={plotRight} y1={y} y2={y} stroke="#e5e7eb" strokeDasharray="4 5" />
          <text className="driver-chart-y-label" x={plotLeft - 12} y={y + 4} textAnchor="end">{currencyTick(value)}</text>
        </g>;
      })}
      <line className="driver-chart-average-line" x1={plotLeft} x2={plotRight} y1={averageY} y2={averageY} />
      <text className="driver-chart-average-label" x={plotRight - 2} y={Math.max(plotTop + 12, averageY - 7)} textAnchor="end">Avg: {formatCurrency(average)}</text>
      {areaPath && <path d={areaPath} fill="url(#driver-earnings-area)" />}
      <path d={linePath} className="driver-chart-line" />
      {points.map((point, index) => <g key={point.key}>
        <circle
          className={`driver-chart-point${activeIndex === index ? ' is-active' : ''}`}
          cx={point.x}
          cy={point.y}
          r={activeIndex === index ? 6 : 4.5}
          tabIndex={0}
          role="button"
          aria-label={`${point.period}: ${formatCurrency(point.earnings)}, ${point.deliveries} ${point.deliveries === 1 ? 'delivery' : 'deliveries'}`}
          onMouseEnter={() => setActiveIndex(index)}
          onFocus={() => setActiveIndex(index)}
          onClick={() => setActiveIndex(index)}
        />
        <text className="driver-chart-x-label" x={point.x} y={CHART_HEIGHT - 22} textAnchor="middle">{point.label}</text>
      </g>)}
    </svg>
    {selected && <div className={tooltipClass} style={{ left: `${(selected.x / CHART_WIDTH) * 100}%`, top: `${(selected.y / CHART_HEIGHT) * 100}%` }} role="status">
      <strong>{selected.period}</strong>
      <span>{formatCurrency(selected.earnings)} total earnings</span>
      <small>{formatCurrency(selected.fees)} fees + {formatCurrency(selected.tips)} tips</small>
      <small>{selected.deliveries} {selected.deliveries === 1 ? 'delivery' : 'deliveries'}</small>
    </div>}
  </div>;
}

function KpiBadgeIcon({ type }) {
  if (type === 'deliveries') return <svg viewBox="0 0 24 24"><path d="M3 7.5 12 3l9 4.5v9L12 21l-9-4.5zM3 7.5l9 4.7 9-4.7M12 12.2V21m-4.5-9.9 9-4.8" /></svg>;
  if (type === 'tip') return <svg viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M7 5h11M7 8h11M8 5h3.5a3.5 3.5 0 0 1 0 7H8m0 0 8 7" /></svg>;
  return <svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M3 9h18m-5 5h2" /></svg>;
}

function deliveryStatusLabel(status) {
  return ({ assigned: 'Assigned', accepted: 'Accepted', picked_up: 'Out for delivery', awaiting_otp: 'Awaiting customer code', delivered: 'Delivered', failed: 'Failed' })[status] || 'Status unavailable';
}

function kitchenStatusLabel(status) {
  return ({ pending: 'In kitchen queue', preparing: 'In preparation', ready: 'Kitchen ready' })[status] || 'Kitchen status unavailable';
}

function historyTimestamp(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Date unavailable' : date.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
}

function deliveryGroupLabel(order) {
  const day = validCalendarDay(order.created_day || order.created_at);
  const sequence = Number(order.daily_sequence);
  if (!day) return 'Date unavailable';
  const [year, month, date] = day.split('-');
  const sequenceLabel = Number.isSafeInteger(sequence) && sequence > 0 ? String(sequence).padStart(3, '0') : '—';
  return `${date}${month}${year}-${sequenceLabel}`;
}

function createEmptyHistoryPage() {
  return {
    deliveries: [],
    pagination: { page: 1, limit: 5, total: 0, totalPages: 0, hasMore: false },
    summary: { deliveries: 0, fees: 0, tips: 0, payout: 0 },
  };
}

function DeliveryHistoryPagination({ idPrefix, pagination, value, onValueChange, onPageChange, disabled = false }) {
  const page = Number(pagination?.page) || 1;
  const limit = Number(pagination?.limit) || 5;
  const total = Number(pagination?.total) || 0;
  const totalPages = Number(pagination?.totalPages) || 0;
  const firstIndex = total ? (page - 1) * limit + 1 : 0;
  const lastIndex = total ? Math.min(page * limit, total) : 0;
  const boundaryDisabled = disabled || totalPages === 0;
  const jump = (event) => {
    event.preventDefault();
    const entered = Number(value);
    if (!Number.isSafeInteger(entered) || totalPages === 0) return;
    const target = Math.min(totalPages, Math.max(1, entered));
    onValueChange(String(target));
    onPageChange(target);
  };

  return <div className="driver-history-pagination">
    <p className="driver-history-range" aria-live="polite">{total ? `${firstIndex}–${lastIndex} of ${total}` : '0 of 0'}</p>
    <div className="driver-history-pagination-controls">
      <button type="button" onClick={() => onPageChange(1)} disabled={boundaryDisabled || page <= 1}>First</button>
      <button type="button" onClick={() => onPageChange(Math.max(1, page - 1))} disabled={boundaryDisabled || page <= 1}>Previous</button>
      <form onSubmit={jump} aria-label={`Jump to ${idPrefix} page`}>
        <label htmlFor={`${idPrefix}-page-input`}>Go to page</label>
        <input id={`${idPrefix}-page-input`} type="number" min="1" max={totalPages || 1} step="1" value={value} onChange={(event) => onValueChange(event.target.value)} disabled={boundaryDisabled} />
        <button type="submit" disabled={boundaryDisabled}>Go</button>
      </form>
      <button type="button" onClick={() => onPageChange(Math.min(totalPages, page + 1))} disabled={boundaryDisabled || page >= totalPages}>Next</button>
      <button type="button" onClick={() => onPageChange(totalPages)} disabled={boundaryDisabled || page >= totalPages}>Last</button>
    </div>
  </div>;
}

function DeliveryHistoryCards({ deliveries }) {
  return <div className="driver-history-list">
    {deliveries.map((order) => {
      const fees = Number(order.delivery_fee) || 0;
      const tips = Number(order.tip_amount) || 0;
      return <article className="driver-order-card driver-history-card" key={order.order_id}>
        <header className="driver-order-card-heading">
          <div><span className="driver-order-label">DELIVERY ORDER</span><h3>{deliveryGroupLabel(order)}</h3><time dateTime={order.created_at}>{historyTimestamp(order.created_at)}</time></div>
          <div className="driver-history-badges">
            <span className={`driver-status-pill driver-history-status--${order.delivery_status || 'unknown'}`}>{deliveryStatusLabel(order.delivery_status)}</span>
            <span className={`driver-history-kitchen driver-history-kitchen--${order.kitchen_status || 'unknown'}`}>{kitchenStatusLabel(order.kitchen_status)}</span>
          </div>
        </header>
        <div className="driver-order-facts driver-history-facts">
          <div><span>Customer</span><strong>{order.customer_name || 'Guest'}</strong></div>
          <div><span>Delivery address</span><strong>{order.address || 'Address unavailable'}</strong></div>
          <div className="driver-history-payout"><span>Driver payout</span><strong>{formatCurrency(fees + tips)}</strong><small>{formatCurrency(fees)} fees + {formatCurrency(tips)} tips</small></div>
        </div>
        <div className="driver-order-items driver-history-items">
          <h4>Items</h4>
          {order.items?.length ? <ul>{order.items.map((item, index) => <li key={`${item.title}-${index}`}><span>{item.title}</span><strong>&times; {item.quantity}</strong>{item.notes && <small>{item.notes}</small>}</li>)}</ul> : <p>Item details unavailable.</p>}
          {order.delivery_failure_reason && <p className="driver-history-failure">Failure reason: {order.delivery_failure_reason}</p>}
        </div>
      </article>;
    })}
  </div>;
}

function DriverDeliveryRoute({ coordinates, address }) {
  const { isLoaded, loadError } = useLoadScript({ googleMapsApiKey: import.meta.env.VITE_GOOGLE_MAPS_API_KEY });
  const [map, setMap] = useState(null);
  const [route, setRoute] = useState(null);
  const [error, setError] = useState('');
  const origin = CAFE_LOCATION;
  const destination = typeof coordinates === 'string' ? coordinates.split(',').map(Number) : [];
  const valid = destination.length === 2 && Number.isFinite(destination[0]) && Number.isFinite(destination[1]) && Math.abs(destination[0]) <= 90 && Math.abs(destination[1]) <= 180;

  useEffect(() => {
    if (!isLoaded || !map || !valid) return undefined;
    let cancelled = false;
    (async () => {
      try {
        const { Route } = await window.google.maps.importLibrary('routes');
        const result = await Route.computeRoutes({
          origin: CAFE_LOCATION,
          destination: { lat: destination[0], lng: destination[1] },
          travelMode: 'DRIVING',
          fields: ['path', 'viewport', 'distanceMeters', 'durationMillis'],
        });
        const data = result.routes?.[0];
        if (!data?.path?.length) throw new Error('No driving route returned.');
        if (cancelled) return;
        setRoute(data);
        setError('');
        const bounds = new window.google.maps.LatLngBounds();
        data.path.forEach(point => bounds.extend(point));
        map.fitBounds(bounds, 36);
      } catch {
        if (!cancelled) setError('A road route could not be calculated for this delivery location.');
      }
    })();
    return () => { cancelled = true; };
  }, [isLoaded, map, coordinates, valid]);

  if (!valid) return <p className="driver-route-message">Route coordinates are not available for this delivery.</p>;
  if (loadError) return <p className="driver-route-message">Google Maps could not be loaded.</p>;
  if (!isLoaded) return <div className="driver-route-map driver-route-loading" role="status">Loading delivery route…</div>;
  return <div className="driver-route-panel">
    <GoogleMap mapContainerClassName="driver-route-map" center={CAFE_LOCATION} zoom={13} options={{ scrollwheel: false, streetViewControl: false, mapTypeControl: false }} onLoad={setMap}>
      {route && <Polyline path={route.path} options={{ strokeColor: '#2e7d32', strokeOpacity: .88, strokeWeight: 5 }} />}
      <OverlayView position={origin} mapPaneName={OverlayView.OVERLAY_MOUSE_TARGET}>
        <div className="tracker-map-point tracker-map-point-origin" title="FreshBite Cafe · Miramar, Panaji">
          <img src={restaurantIcon} alt="FreshBite Cafe" className="tracker-map-icon" />
        </div>
      </OverlayView>
      <OverlayView position={{ lat: destination[0], lng: destination[1] }} mapPaneName={OverlayView.OVERLAY_MOUSE_TARGET}>
        <div className="tracker-map-point tracker-map-point-destination" title={address || 'Delivery destination'}>
          <img src={homeIcon} alt="Delivery destination" className="tracker-map-icon" />
        </div>
      </OverlayView>
    </GoogleMap>
    <div className="driver-route-summary"><strong>{"FreshBite Cafe -> Delivery address"}</strong>
      {route && <span>{(route.distanceMeters / 1000).toFixed(1)} km · {Math.max(1, Math.round(route.durationMillis / 60000))} min driving</span>}
      {error && <span role="status">{error}</span>}
    </div>
  </div>;
}

export default function DriverDashboard() {
  const { token, user, handleAuthFailure } = useContext(AuthContext);
  const [orders, setOrders] = useState([]);
  const [readyNotifications, setReadyNotifications] = useState([]);
  const observedKitchenStatuses = useRef(null);
  const [reasons, setReasons] = useState({});
  const [failureDetails, setFailureDetails] = useState({});
  const [deliveryOtps, setDeliveryOtps] = useState({});
  const [otpExpiries, setOtpExpiries] = useState({});
  const [driverOtpInputs, setDriverOtpInputs] = useState({});
  const [message, setMessage] = useState('');
  const [driverAvailability, setDriverAvailability] = useState(null);
  const [availabilityLoading, setAvailabilityLoading] = useState(true);
  const [availabilitySaving, setAvailabilitySaving] = useState(false);
  const [availabilityError, setAvailabilityError] = useState('');
  const availabilityRequestInFlight = useRef(false);
  const [activeView, setActiveView] = useState('deliveries');
  const [analytics, setAnalytics] = useState(null);
  const [analyticsLoading, setAnalyticsLoading] = useState(false);
  const [analyticsError, setAnalyticsError] = useState('');
  const [chartRange, setChartRange] = useState('daily');
  const [historyPageData, setHistoryPageData] = useState(createEmptyHistoryPage);
  const [historyPage, setHistoryPage] = useState(1);
  const [historyPageInput, setHistoryPageInput] = useState('1');
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyError, setHistoryError] = useState('');
  const historyRequestVersion = useRef(0);
  const [historyStartDate, setHistoryStartDate] = useState('');
  const [historyEndDate, setHistoryEndDate] = useState('');
  const [dateRangeError, setDateRangeError] = useState('');
  const loadDriverAvailability = useCallback(async () => {
    if (!token || availabilityRequestInFlight.current) return;
    availabilityRequestInFlight.current = true;
    setAvailabilityLoading(true);
    try {
      const response = await fetch('/api/orders/driver/availability', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (handleAuthFailure(response)) return;
      const data = await readJsonResponse(response);
      if (!response.ok) throw new Error(data.error || 'Could not load availability.');
      if (typeof data.available !== 'boolean') throw new Error('Availability response was invalid.');
      setDriverAvailability(data.available);
      setAvailabilityError('');
    } catch (error) {
      setAvailabilityError(error.message || 'Could not load availability.');
    } finally {
      availabilityRequestInFlight.current = false;
      setAvailabilityLoading(false);
    }
  }, [token]);
  const saveDriverAvailability = async (event) => {
    const available = event.currentTarget.checked;
    if (!token || availabilityRequestInFlight.current) return;
    availabilityRequestInFlight.current = true;
    setAvailabilitySaving(true);
    setAvailabilityError('');
    try {
      const response = await fetch('/api/orders/driver/availability', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ available }),
      });
      if (handleAuthFailure(response)) return;
      const data = await readJsonResponse(response);
      if (!response.ok) throw new Error(data.error || 'Could not update availability.');
      if (typeof data.available !== 'boolean') throw new Error('Availability response was invalid.');
      setDriverAvailability(data.available);
    } catch (error) {
      setAvailabilityError(error.message || 'Could not update availability.');
    } finally {
      availabilityRequestInFlight.current = false;
      setAvailabilitySaving(false);
    }
  };
  const load = async () => {
    try {
      const response = await fetch('/api/orders/driver/assigned', { headers: { Authorization: `Bearer ${token}` } });
      if (handleAuthFailure(response)) return;
      const data = await readJsonResponse(response);
      if (response.ok) {
        const nextOrders = Array.isArray(data) ? data : [];
        const previousStatuses = observedKitchenStatuses.current;
        if (previousStatuses) {
          const newlyReady = nextOrders.filter((order) => (
            order.kitchen_status === 'ready'
            && ['assigned', 'accepted'].includes(order.delivery_status)
            && (!previousStatuses.has(order.order_id) || previousStatuses.get(order.order_id) !== 'ready')
          ));
          if (newlyReady.length) {
            const detectedAt = Date.now();
            setReadyNotifications((current) => [
              ...current,
              ...newlyReady.map((order, index) => ({
                id: `${order.order_id}-${detectedAt}-${index}`,
                orderId: order.order_id,
                customerName: order.customer_name || 'Guest',
              })),
            ]);
          }
        }
        observedKitchenStatuses.current = new Map(nextOrders.map((order) => [order.order_id, order.kitchen_status]));
        setOrders(nextOrders);
      } else setMessage(data.error || 'Could not refresh assigned deliveries.');
    } catch { setMessage('Could not refresh assigned deliveries.'); }
  };
  const loadHistory = useCallback(async (page = historyPage) => {
    const requestVersion = ++historyRequestVersion.current;
    setHistoryLoading(true);
    setHistoryError('');
    try {
      const params = new URLSearchParams({ page: String(page), limit: '5' });
      if (historyStartDate) params.set('start_date', historyStartDate);
      if (historyEndDate) params.set('end_date', historyEndDate);
      const response = await fetch(`/api/orders/driver/history?${params}`, { headers: { Authorization: `Bearer ${token}` } });
      if (handleAuthFailure(response)) return;
      const data = await readJsonResponse(response);
      if (!response.ok) throw new Error(data.error || 'Could not load delivery history.');
      if (requestVersion !== historyRequestVersion.current) return;
      setHistoryPageData({
        deliveries: Array.isArray(data.deliveries) ? data.deliveries : [],
        pagination: data.pagination || createEmptyHistoryPage().pagination,
        summary: data.summary || createEmptyHistoryPage().summary,
      });
      const returnedPage = Number(data.pagination?.page) || page;
      setHistoryPage(returnedPage);
      setHistoryPageInput(String(returnedPage));
    } catch (error) {
      if (requestVersion !== historyRequestVersion.current) return;
      setHistoryError(error.message || 'Could not load delivery history.');
    } finally {
      if (requestVersion === historyRequestVersion.current) setHistoryLoading(false);
    }
  }, [historyEndDate, historyPage, historyStartDate, token]);
  useEffect(() => {
    observedKitchenStatuses.current = null;
    setReadyNotifications([]);
    load();
    const timer = setInterval(load, 5000);
    return () => clearInterval(timer);
  }, [token]);
  useEffect(() => {
    loadDriverAvailability();
    window.addEventListener('focus', loadDriverAvailability);
    return () => window.removeEventListener('focus', loadDriverAvailability);
  }, [loadDriverAvailability]);
  useEffect(() => {
    if (!token || activeView !== 'deliveries') return undefined;
    if (dateRangeError) {
      historyRequestVersion.current += 1;
      setHistoryLoading(false);
      return undefined;
    }
    historyRequestVersion.current += 1;
    setHistoryError('');
    loadHistory(historyPage);
    const timer = setInterval(() => loadHistory(historyPage), 30000);
    return () => {
      historyRequestVersion.current += 1;
      clearInterval(timer);
    };
  }, [activeView, dateRangeError, historyPage, loadHistory, token]);
  useEffect(() => {
    if (activeView !== 'analytics') return;
    let cancelled = false;
    setAnalyticsLoading(true); setAnalyticsError('');
    fetch('/api/orders/driver/analytics', { headers: { Authorization: `Bearer ${token}` } })
      .then(async response => {
        if (handleAuthFailure(response)) return;
        const data = await readJsonResponse(response);
        if (!response.ok) throw new Error(data.error || 'Could not load earnings analytics.');
        if (!cancelled) setAnalytics(data);
      })
      .catch(error => { if (!cancelled) setAnalyticsError(error.message); })
      .finally(() => { if (!cancelled) setAnalyticsLoading(false); });
    return () => { cancelled = true; };
  }, [activeView, token]);
  const update = async (orderId, status) => {
    setMessage('');
    try {
      const response = await fetch(`/api/orders/driver/${encodeURIComponent(orderId)}/status`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ status, reason: reasons[orderId] || '', details: failureDetails[orderId] || '' }),
      });
      if (handleAuthFailure(response)) return;
      const data = await readJsonResponse(response);
      if (!response.ok) throw new Error(data.error || 'Could not update delivery.');
      setMessage(data.message);
      if (status === 'failed') setDeliveryOtps(current => { const next = { ...current }; delete next[orderId]; return next; });
      await load();
      await loadHistory();
    } catch (error) { setMessage(error.message); }
  };
  const generateDeliveryOtp = async (orderId) => {
    setMessage('');
    try {
      const response = await fetch(`/api/orders/driver/${encodeURIComponent(orderId)}/delivery-otp`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}` },
      });
      if (handleAuthFailure(response)) return;
      const data = await readJsonResponse(response);
      if (!response.ok) throw new Error(data.error || 'Could not generate the delivery code.');
      setOtpExpiries(current => ({ ...current, [orderId]: data.expires_at }));
      setMessage(data.message || 'A 4-digit OTP was emailed to the customer.');
      await load();
      await loadHistory();
    } catch (error) { setMessage(error.message); }
  };
  const verifyDeliveryOtpAsDriver = async (orderId) => {
    const otp = String(driverOtpInputs[orderId] || '');
    if (!/^\d{4}$/.test(otp)) {
      setMessage('Enter the four-digit OTP provided by the customer.');
      return;
    }
    try {
      const response = await fetch(`/api/orders/driver/${encodeURIComponent(orderId)}/verify-delivery-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ otp }),
      });
      if (handleAuthFailure(response)) return;
      const data = await readJsonResponse(response);
      if (!response.ok) throw new Error(data.error || 'Could not verify the delivery OTP.');
      setMessage(data.message || 'Delivery confirmed.');
      setDriverOtpInputs((current) => ({ ...current, [orderId]: '' }));
      await load();
      await loadHistory();
    } catch (error) {
      setMessage(error.message || 'Could not verify the delivery OTP.');
    }
  };
  const chartRows = useMemo(() => buildChartRows(analytics, chartRange), [analytics, chartRange]);
  return <main className="driver-dashboard">
    <section className="driver-dashboard-heading">
      <div><p className="driver-dashboard-eyebrow">FreshBite delivery team</p><h1>Welcome, {user?.name}</h1>
        <p>Manage your assigned deliveries and keep customers updated.</p></div>
      <span className="driver-active-count">{orders.length} active {orders.length === 1 ? 'delivery' : 'deliveries'}</span>
    </section>
    <section className="driver-availability" aria-labelledby="driver-availability-title">
      <div className="driver-availability-copy">
        <p className="driver-dashboard-eyebrow">Delivery availability</p>
        <h2 id="driver-availability-title">
          {driverAvailability === null
            ? availabilityLoading ? 'Checking availability…' : 'Availability unavailable'
            : driverAvailability ? 'Available / Online' : 'Unavailable / Offline'}
        </h2>
        <p>{driverAvailability === null
          ? 'Refresh to check whether you can receive new delivery assignments.'
          : driverAvailability
            ? 'You can receive new delivery assignments.'
            : 'You will not receive new assignments while unavailable.'}</p>
      </div>
      <div className="driver-availability-actions">
        <label className="driver-availability-switch">
          <span>Unavailable</span>
          <input
            type="checkbox"
            role="switch"
            aria-label="Available for new delivery assignments"
            checked={driverAvailability === true}
            onChange={saveDriverAvailability}
            disabled={availabilityLoading || availabilitySaving || driverAvailability === null}
          />
          <span className="driver-switch-track" aria-hidden="true" />
          <span>Available / Online</span>
        </label>
        <button
          type="button"
          className="driver-availability-refresh"
          onClick={loadDriverAvailability}
          disabled={availabilityLoading || availabilitySaving}
        >
          {availabilityLoading ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>
      {availabilityError && <p className="driver-availability-error" role="alert">
        {availabilityError}
      </p>}
    </section>
    <nav className="driver-dashboard-tabs" aria-label="Driver dashboard sections">
      <button className={activeView === 'deliveries' ? 'active' : ''} onClick={() => setActiveView('deliveries')}>Deliveries</button>
      <button className={activeView === 'analytics' ? 'active' : ''} onClick={() => setActiveView('analytics')}>Analytics &amp; Earnings</button>
    </nav>
    {readyNotifications.length > 0 && <aside className="driver-ready-notifications" aria-live="polite" aria-label="Kitchen readiness notifications">
      {readyNotifications.map((notification) => <div className="driver-ready-notification" key={notification.id}>
        <span className="driver-ready-notification-icon" aria-hidden="true">✓</span>
        <p><strong>Order #{notification.orderId} is ready in the kitchen.</strong><br />{notification.customerName}’s delivery is ready for pickup confirmation.</p>
        <button type="button" className="driver-ready-focus" onClick={() => {
          setActiveView('deliveries');
          window.setTimeout(() => document.getElementById(`driver-order-${encodeURIComponent(notification.orderId)}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 80);
        }}>View order</button>
        <button type="button" className="driver-ready-dismiss" aria-label={`Dismiss kitchen ready notification for order ${notification.orderId}`} onClick={() => setReadyNotifications((current) => current.filter((item) => item.id !== notification.id))}>Dismiss</button>
      </div>)}
    </aside>}
    {message && activeView === 'deliveries' && <p className="driver-dashboard-message" role="status">{message}</p>}
    {activeView === 'analytics' ? <section className="driver-analytics">
      <div className="driver-section-heading"><div><h2>Analytics &amp; Earnings</h2><p>Your earnings include delivery fees and 100% of customer tips.</p></div></div>
      {analyticsLoading && !analytics ? <p role="status">Loading your earnings…</p> : analyticsError ? <p className="driver-dashboard-message" role="alert">{analyticsError}</p> : analytics && <>
        <div className="driver-kpi-grid">
          <article className="driver-kpi-card"><div className="driver-kpi-label"><span>Total earnings</span><span className="driver-kpi-icon" aria-hidden="true"><KpiBadgeIcon type="wallet" /></span></div><strong>{formatCurrency(analytics.total_earnings)}</strong><small>{formatCurrency(analytics.total_delivery_fees)} fees + {formatCurrency(analytics.total_tips)} tips</small></article>
          <article className="driver-kpi-card"><div className="driver-kpi-label"><span>Completed deliveries</span><span className="driver-kpi-icon" aria-hidden="true"><KpiBadgeIcon type="deliveries" /></span></div><strong>{Number(analytics.total_completed_deliveries) || 0}</strong><small>Successfully delivered</small></article>
          <article className="driver-kpi-card"><div className="driver-kpi-label"><span>Average tip</span><span className="driver-kpi-icon" aria-hidden="true"><KpiBadgeIcon type="tip" /></span></div><strong>{formatCurrency(analytics.average_tip)}</strong><small>Per completed delivery</small></article>
        </div>
        <section className="driver-earnings-chart">
          <header><div><h3>Earnings over time</h3><p>Completed deliveries and their driver earnings</p></div>
            <div className="driver-chart-switch" role="group" aria-label="Earnings time period">
              <button className={chartRange === 'daily' ? 'active' : ''} onClick={() => setChartRange('daily')}>Daily</button>
              <button className={chartRange === 'weekly' ? 'active' : ''} onClick={() => setChartRange('weekly')}>Weekly</button>
            </div>
          </header>
          <EarningsAreaChart rows={chartRows} range={chartRange} />
        </section>
      </>}
    </section> : <>
    <div className="driver-section-heading"><div><h2>Your deliveries</h2><p>New assignments appear here automatically.</p></div></div>
    {!orders.length ? <section className="driver-empty-state"><span aria-hidden="true">🛵</span><h3>You’re all caught up</h3><p>No deliveries are assigned right now. Keep this page open for new orders.</p></section> : <div className="driver-order-list">{orders.map(order => <article className="driver-order-card" id={`driver-order-${encodeURIComponent(order.order_id)}`} key={order.order_id}>
      <header className="driver-order-card-heading"><div><span className="driver-order-label">DELIVERY ORDER</span><h3>#{order.order_id}</h3></div>
        <span className={`driver-status-pill driver-status-pill--${order.delivery_status}`}>{order.delivery_status === 'assigned' ? 'Awaiting acceptance' : order.delivery_status === 'accepted' ? 'Awaiting pickup confirmation' : order.delivery_status === 'awaiting_otp' ? 'Awaiting customer code' : 'Picked up · en route'}</span>
      </header>
      <div className="driver-order-facts">
        <div><span>Customer</span><strong>{order.customer_name || 'Guest'}</strong></div>
        <div><span>Delivery address</span><strong>{order.address || 'Address unavailable'}</strong></div>
        <div className={`driver-kitchen-status driver-kitchen-status--${order.kitchen_status || 'pending'}`}><span>Kitchen status</span><strong>{order.kitchen_status === 'ready' ? 'Kitchen Ready' : order.kitchen_status === 'preparing' ? 'In preparation' : 'In kitchen queue'}</strong></div>
        {order.payment_method === 'cod' && <div><span>Cash on Delivery</span><strong>₹{Number(order.cod_collected_amount ?? (
          (order.items || []).reduce((sum, item) => sum + Number(item.price || 0) * Number(item.quantity || 0), 0)
          + Number(order.delivery_fee || 0)
          + Number(order.tip_amount || 0)
        )).toFixed(2)} payable</strong></div>}
      </div>
      <section className="driver-route-section" aria-label={`Delivery route for order ${order.order_id}`}>
        <h4>Delivery route</h4>
        <DriverDeliveryRoute coordinates={order.coordinates} address={order.address} />
      </section>
      <div className="driver-order-items"><h4>Order items</h4><ul>{order.items.map((item, index) => <li key={`${item.title}-${index}`}><span>{item.title}</span><strong>&times; {item.quantity}</strong>{item.notes && <small>{item.notes}</small>}</li>)}</ul></div>
      {order.delivery_status === 'assigned' ? <div className="driver-order-actions"><p>Accept this delivery assignment.</p><button onClick={() => update(order.order_id, 'accepted')}>Accept delivery</button></div> : order.delivery_status === 'accepted' ? <p className="driver-tracking-note">Delivery accepted · waiting for admin pickup confirmation.</p> : <>
        <p className="driver-tracking-note"><span aria-hidden="true">●</span> Pickup confirmed · customer tracking is active</p>
        <div className="driver-order-actions">{order.delivery_status === 'picked_up' ? <button onClick={() => generateDeliveryOtp(order.order_id)}>Mark as Delivered</button> : <div className="driver-delivery-otp">
          <p>OTP sent to the customer's email. Enter the four-digit code given by the customer.</p>
          {(otpExpiries[order.order_id] || order.delivery_otp_expires_at) && <small>Expires at {new Date(otpExpiries[order.order_id] || order.delivery_otp_expires_at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}.</small>}
          <input
            aria-label={`Delivery OTP for ${order.order_id}`}
            autoComplete="one-time-code"
            inputMode="numeric"
            pattern="[0-9]{4}"
            maxLength={4}
            value={driverOtpInputs[order.order_id] || ''}
            onChange={(event) => setDriverOtpInputs((current) => ({
              ...current,
              [order.order_id]: event.target.value.replace(/\D/g, '').slice(0, 4),
            }))}
          />
          <button type="button" onClick={() => verifyDeliveryOtpAsDriver(order.order_id)} disabled={String(driverOtpInputs[order.order_id] || '').length !== 4}>Verify OTP</button>
          <button type="button" className="driver-otp-regenerate" onClick={() => generateDeliveryOtp(order.order_id)}>Regenerate OTP</button>
        </div>}
          <div className="driver-failure-action"><label htmlFor={`reason-${order.order_id}`}>If delivery fails, select a reason</label>
            <select id={`reason-${order.order_id}`} value={reasons[order.order_id] || ''} onChange={e => setReasons({ ...reasons, [order.order_id]: e.target.value })}>
              <option value="">Choose a reason</option>
              {FAILURE_REASONS.map(reason => <option key={reason} value={reason}>{reason}</option>)}
            </select>
            <label htmlFor={`details-${order.order_id}`}>Additional failure details (optional)</label>
            <textarea id={`details-${order.order_id}`} rows="3" maxLength="2000" placeholder="Add specific details to help the team resolve this issue." value={failureDetails[order.order_id] || ''} onChange={e => setFailureDetails({ ...failureDetails, [order.order_id]: e.target.value })} />
            <button className="driver-failed-button" disabled={!reasons[order.order_id]} onClick={() => update(order.order_id, 'failed')}>Report failed delivery</button></div>
        </div>
      </>}
    </article>)}</div>}
    <section className="driver-history-section" aria-labelledby="driver-history-title">
      <div className="driver-section-heading driver-history-heading">
        <div><h2 id="driver-history-title">Deliveries History</h2><p>Completed, active, and failed deliveries assigned to you.</p></div>
        <button type="button" className="driver-history-refresh" onClick={() => loadHistory()} disabled={historyLoading || Boolean(dateRangeError)}>Refresh</button>
      </div>
      <div className="driver-date-history-filter" aria-label="Filter deliveries by date range">
        <label htmlFor="driver-history-start-date">From</label>
        <input id="driver-history-start-date" type="date" value={historyStartDate} onChange={(event) => {
          const nextDate = event.target.value;
          setHistoryStartDate(nextDate);
          setHistoryPage(1);
          setHistoryPageInput('1');
          setDateRangeError(nextDate && historyEndDate && nextDate > historyEndDate ? 'Start date must be on or before end date.' : '');
        }} />
        <label htmlFor="driver-history-end-date">To</label>
        <input id="driver-history-end-date" type="date" value={historyEndDate} onChange={(event) => {
          const nextDate = event.target.value;
          setHistoryEndDate(nextDate);
          setHistoryPage(1);
          setHistoryPageInput('1');
          setDateRangeError(historyStartDate && nextDate && historyStartDate > nextDate ? 'Start date must be on or before end date.' : '');
        }} />
        {(historyStartDate || historyEndDate) && <button type="button" onClick={() => {
          setHistoryStartDate('');
          setHistoryEndDate('');
          setHistoryPage(1);
          setHistoryPageInput('1');
          setDateRangeError('');
        }}>Clear</button>}
      </div>
      {dateRangeError && <p className="driver-history-error" role="alert">{dateRangeError}</p>}
      {historyLoading ? <p className="driver-history-state" role="status">Loading delivery history…</p>
        : historyError ? <p className="driver-history-error" role="alert">{historyError}</p>
          : historyPageData.deliveries.length ? <DeliveryHistoryCards deliveries={historyPageData.deliveries} />
            : <p className="driver-history-state">No deliveries have been assigned to you yet.</p>}
      <DeliveryHistoryPagination
        idPrefix="all-deliveries"
        pagination={historyPageData.pagination}
        value={historyPageInput}
        onValueChange={setHistoryPageInput}
        onPageChange={setHistoryPage}
        disabled={historyLoading || Boolean(historyError) || Boolean(dateRangeError)}
      />
    </section>

    </>}
  </main>;
}
